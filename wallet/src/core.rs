use anyhow::Result;
use kanal::Sender;
use tokio::net::TcpStream;
use tokio::sync::Mutex;

use std::sync::Arc;

use zen_coin_lib::network::Message;
use zen_coin_lib::wallet::Wallet;

pub struct Core {
    pub wallet: Arc<Wallet>,
    pub runtime: tokio::runtime::Handle,
    pub tx_sender: Sender<(String, u64)>,
    pub stream: Mutex<Option<TcpStream>>,
}

impl Core {
    pub async fn load(profile: &str) -> Result<Self> {
        let wallet = Wallet::load_or_create_profile(profile, None, None).await?;
        let (tx_sender, _) = kanal::bounded(10);

        Ok(Core {
            wallet: Arc::new(wallet),
            runtime: tokio::runtime::Handle::current(),
            tx_sender,
            stream: Mutex::new(None),
        })
    }

    pub async fn save(&self) -> Result<()> {
        self.wallet.save().await
    }

    pub async fn fetch_utxos(&self) -> Result<()> {
        self.wallet.fetch_utxos().await
    }

    pub async fn send_transaction_async(&self, recipient: &str, amount: u64) -> Result<()> {
        let recipient_hash = if let Ok(hash) = zen_coin_lib::sha256::Hash::from_hex(recipient) {
            hash
        } else {
            let config = self.wallet.config.read().await;
            config.contacts.iter()
                .find(|r| r.name == recipient)
                .ok_or_else(|| anyhow::anyhow!("Recipient not found: {}", recipient))?
                .load_hash()
                .map_err(|e| anyhow::anyhow!(e))?
        };

        let transaction = self.wallet.create_transaction(recipient_hash, amount).await?;
        
        let node_addr = {
            let config = self.wallet.config.read().await;
            config.default_node.clone()
        };

        let mut stream = TcpStream::connect(&node_addr).await?;
        let message = Message::SubmitTransaction(transaction);
        message.send_async(&mut stream).await?;
        
        Ok(())
    }

    pub async fn get_balance_async(&self) -> u64 {
        self.wallet.get_balance().await
    }

    pub fn get_balance_blocking(&self) -> u64 {
        self.wallet.get_balance_blocking()
    }

    pub async fn get_address_async(&self) -> String {
        self.wallet.get_current_address().await.unwrap_or_else(|_| "Unknown".to_string())
    }

    pub fn get_address_blocking(&self) -> String {
        self.wallet.get_current_address_blocking().unwrap_or_else(|_| "Unknown".to_string())
    }
}
