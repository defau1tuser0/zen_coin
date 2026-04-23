use anyhow::{Result, anyhow};
use clap::Parser;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;
use tokio::net::TcpStream;
use tokio::signal;
use tokio::sync::Mutex;
use tokio::time::{Duration, interval};
use zen_coin_lib::sha256::Hash;
use zen_coin_lib::network::Message;
use zen_coin_lib::types::Block;
use zen_coin_lib::wallet::Wallet;

#[derive(Parser)]
#[command(author, version, about, long_about = None)]
struct Cli {
    #[arg(short, long, default_value = "127.0.0.1:9000")]
    address: String,
    #[arg(short, long, default_value = "default")]
    profile: String,
}

struct Miner {
    node_address: String,
    reward_hash: Hash,
    stream: Mutex<Option<TcpStream>>,
    current_template: Arc<std::sync::Mutex<Option<Block>>>,
    mining: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    mined_block_sender: flume::Sender<Block>,
    mined_block_receiver: flume::Receiver<Block>,
}

impl Miner {
    fn new(node_address: String, reward_hash: Hash) -> Self {
        let (mined_block_sender, mined_block_receiver) = flume::unbounded();
        Self {
            node_address,
            reward_hash,
            stream: Mutex::new(None),
            current_template: Arc::new(std::sync::Mutex::new(None)),
            mining: Arc::new(AtomicBool::new(false)),
            running: Arc::new(AtomicBool::new(true)),
            mined_block_sender,
            mined_block_receiver,
        }
    }

    async fn get_stream(&self) -> Result<tokio::sync::MutexGuard<'_, Option<TcpStream>>> {
        let mut stream_lock = self.stream.lock().await;
        if stream_lock.is_none() {
            println!("Connecting to node at {}...", self.node_address);
            match TcpStream::connect(&self.node_address).await {
                Ok(stream) => {
                    *stream_lock = Some(stream);
                }
                Err(e) => {
                    return Err(anyhow!("Failed to connect to node: {}", e));
                }
            }
        }
        Ok(stream_lock)
    }

    async fn run(&self) -> Result<()> {
        let mining_thread = self.spawn_mining_thread();

        let mut template_interval = interval(Duration::from_secs(5));

        loop {
            let receiver_clone = self.mined_block_receiver.clone();

            tokio::select! {
                _ = template_interval.tick() => {
                    if let Err(e) = self.fetch_and_validate_template().await {
                        eprintln!("Template update failed: {}. Will retry...", e);
                        *self.stream.lock().await = None;
                    }
                }
                Ok(mined_block) = receiver_clone.recv_async() => {
                    if let Err(e) = self.submit_block(mined_block).await {
                        eprintln!("Block submission failed: {}. Will retry...", e);
                        *self.stream.lock().await = None;
                    }
                }
                ctrl_c_result = signal::ctrl_c() => {
                    ctrl_c_result?;
                    println!("shutdown signal received");
                    self.running.store(false, Ordering::Relaxed);
                    self.mining.store(false, Ordering::Relaxed);
                    break;
                }
            }
        }

        mining_thread
            .join()
            .map_err(|_| anyhow!("mining thread panicked"))?;

        println!("miner shutdown complete");
        Ok(())
    }

    fn spawn_mining_thread(&self) -> thread::JoinHandle<()> {
        let template = self.current_template.clone();
        let mining = self.mining.clone();
        let running = self.running.clone();
        let sender = self.mined_block_sender.clone();

        thread::spawn(move || {
            while running.load(Ordering::Relaxed) {
                if mining.load(Ordering::Relaxed) {
                    let maybe_block = {
                        let lock = template.lock().unwrap();
                        lock.clone()
                    };
                    
                    if let Some(mut block) = maybe_block {
                        println!("Mining block with target: {}", block.header.target);
                        if block.header.mine(2_000_000) {
                            println!("Block mined: {}", block.hash());
                            if let Err(e) = sender.send(block) {
                                eprintln!("Failed to send mined block: {}", e);
                            }
                            mining.store(false, Ordering::Relaxed);
                        }
                    } else {
                        thread::sleep(Duration::from_millis(100));
                    }
                } else {
                    thread::sleep(Duration::from_millis(100));
                }
                thread::yield_now();
            }
        })
    }

    async fn fetch_and_validate_template(&self) -> Result<()> {
        if !self.mining.load(Ordering::Relaxed) {
            self.fetch_template().await?;
        } else {
            self.validate_template().await?;
        }
        Ok(())
    }

    async fn fetch_template(&self) -> Result<()> {
        println!("Fetching new template for reward address: {}", self.reward_hash);
        let message = Message::FetchTemplateByHash(self.reward_hash.clone());

        {
            let mut stream_lock = self.get_stream().await?;
            let stream = stream_lock.as_mut().ok_or_else(|| anyhow!("No connection"))?;
            message.send_async(stream).await?;
        }

        let mut stream_lock = self.stream.lock().await;
        let stream = stream_lock.as_mut().ok_or_else(|| anyhow!("No connection"))?;
        match Message::receive_async(stream).await? {
            Message::Template(template) => {
                println!(
                    "Received new template with target: {}",
                    template.header.target
                );
                *self.current_template.lock().unwrap() = Some(template);
                self.mining.store(true, Ordering::Relaxed);
                Ok(())
            }
            _ => Err(anyhow!(
                "Unexpected message received when fetching template"
            )),
        }
    }

    async fn validate_template(&self) -> Result<()> {
        let template = {
            let lock = self.current_template.lock().unwrap();
            lock.clone()
        };

        if let Some(template) = template {
            let message = Message::ValidateTemplate(template);
            {
                let mut stream_lock = self.get_stream().await?;
                let stream = stream_lock.as_mut().ok_or_else(|| anyhow!("No connection"))?;
                message.send_async(stream).await?;
            }

            let mut stream_lock = self.stream.lock().await;
            let stream = stream_lock.as_mut().ok_or_else(|| anyhow!("No connection"))?;
            match Message::receive_async(stream).await? {
                Message::TemplateValidity(valid) => {
                    if !valid {
                        println!("Current template is no longer valid");
                        self.mining.store(false, Ordering::Relaxed);
                    }
                    Ok(())
                }
                _ => Err(anyhow!(
                    "Unexpected message received when validating template"
                )),
            }
        } else {
            Ok(())
        }
    }

    async fn submit_block(&self, block: Block) -> Result<()> {
        println!("Submitting mined block");
        let message = Message::SubmitTemplate(block);
        
        let mut stream_lock = self.get_stream().await?;
        let stream = stream_lock.as_mut().ok_or_else(|| anyhow!("No connection"))?;
        message.send_async(stream).await?;
        
        self.mining.store(false, Ordering::Relaxed);
        Ok(())
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    println!("Loading reward address from profile: {}", cli.profile);
    let wallet = Wallet::load_or_create_profile(&cli.profile, None, None).await
        .map_err(|e| anyhow!("Failed to load profile '{}': {}", cli.profile, e))?;
    
    let address_str = wallet.get_current_address().await?;
    let reward_hash = Hash::from_hex(&address_str)
        .map_err(|e| anyhow!("Invalid reward address from wallet: {}", e))?;

    println!("Mining to address: {}", address_str);

    let miner = Miner::new(cli.address, reward_hash);
    miner.run().await
}
