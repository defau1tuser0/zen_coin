use argh::FromArgs;
use dashmap::DashMap;
use static_init::dynamic;

use anyhow::Result;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::RwLock;
use tokio::signal;

use zen_coin_lib::types::Blockchain;

use std::path::Path;

mod handler;
mod util;

#[dynamic]
pub static BLOCKCHAIN: RwLock<Blockchain> = RwLock::new(Blockchain::new());

// Node pool
#[dynamic]
pub static NODES: DashMap<String, TcpStream> = DashMap::new();

#[derive(FromArgs)]
/// A toy blockchain node
struct Args {
    #[argh(option, default = "9000")]
    /// port number
    port: u16,

    #[argh(option, default = "String::from(\"./blockchain.cbor\")")]
    /// blockchain file location
    blockchain_file: String,

    #[argh(positional)]
    /// addresses of initial nodes
    nodes: Vec<String>,
}

#[tokio::main]
async fn main() -> Result<()> {
    // Parse command line arguments
    let args: Args = argh::from_env();

    // Access the parsed arguments
    let port = args.port;
    let blockchain_file = args.blockchain_file;
    let nodes = args.nodes;

    util::populate_connections(&nodes).await?;
    println!("total amount of known nodes: {}", NODES.len());
    // Check if the blockchain_file exists
    if Path::new(&blockchain_file).exists() {
        util::load_blockchain(&blockchain_file).await?;
    } else {
        println!("blockchain file does not exist!");

        if nodes.is_empty() {
            println!("no initial nodes provided, starting as a seed node");
        } else {
            let (longest_name, longest_count) = util::find_longest_chain_node().await?;

            // request the blockchain from the node with the longest blockchain
            util::download_blockchain(&longest_name, longest_count).await?;

            println!("blockchain downloaded from {}", longest_name);

            // recalculate utxos
            {
                let mut blockchain = BLOCKCHAIN.write().await;
                blockchain.rebuild_utxos();
            }

            // try to adjust difficulty
            {
                let mut blockchain = BLOCKCHAIN.write().await;
                blockchain.try_adjust_target();
            }
        }
    }

    // Start the TCP listener on 0.0.0.0:port
    let addr = format!("0.0.0.0:{}", port);
    let listener = TcpListener::bind(&addr).await?;
    println!("Listening on {}", addr);

    // start a task to periodically cleanup the mempool
    // normally, you would want to keep and join the handle
    let cleanup_task = tokio::spawn(util::cleanup());

    // and a task to periodically save the blockchain
    let save_task = tokio::spawn(util::save(blockchain_file.clone()));

    loop {
        tokio::select! {
            accept_result = listener.accept() => {
                let (socket, _) = accept_result?;
                tokio::spawn(handler::handle_connection(socket));
            }
            ctrl_c_result = signal::ctrl_c() => {
                ctrl_c_result?;
                println!("shutdown signal received");
                cleanup_task.abort();
                save_task.abort();
                util::save_now(&blockchain_file).await?;
                println!("node shutdown complete");
                break;
            }
        }
    }

    Ok(())
}
