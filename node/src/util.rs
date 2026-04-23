use anyhow::{Context, Result};
use tokio::net::TcpStream;
use tokio::time;

use zen_coin_lib::network::Message;
use zen_coin_lib::types::Blockchain;
use zen_coin_lib::util::Saveable;

pub async fn load_blockchain(blockchain_file: &str) -> Result<()> {
    println!("blockchain file exists, loading...");
    let new_blockchain = Blockchain::load_from_file(blockchain_file)?;
    println!("blockchain loaded");

    let mut blockchain = crate::BLOCKCHAIN.write().await;
    *blockchain = new_blockchain;

    println!("rebuilding utxos...");
    blockchain.rebuild_utxos();
    println!("utxos rebuilt");

    println!("checking if target needs to be adjusted...");
    println!("current target: {}", blockchain.target());
    blockchain.try_adjust_target();
    println!("new target: {}", blockchain.target());

    println!("initialization complete");
    Ok(())
}

pub async fn populate_connections(nodes: &[String]) -> Result<()> {
    println!("trying to connect to other nodes...");

    for node in nodes {
        println!("connecting to {}", node);

        let mut stream = match TcpStream::connect(&node).await {
            Ok(s) => s,
            Err(e) => {
                println!("failed to connect to node {}: {}", node, e);
                continue;
            }
        };

        let message = Message::DiscoverNodes;
        if message.send_async(&mut stream).await.is_err() { continue; }

        let message = match Message::receive_async(&mut stream).await {
            Ok(m) => m,
            Err(_) => continue,
        };

        match message {
            Message::NodeList(child_nodes) => {
                for child_node in child_nodes {
                    if let Ok(new_stream) = TcpStream::connect(&child_node).await {
                        crate::NODES.insert(child_node, new_stream);
                    }
                }
            }
            _ => ()
        }

        crate::NODES.insert(node.clone(), stream);
    }

    Ok(())
}

pub async fn find_longest_chain_node() -> Result<(String, u32)> {
    println!("finding nodes with the highest blockchain length...");
    let mut longest_name = String::new();
    let mut longest_count = 0;

    let all_nodes = crate::NODES
        .iter()
        .map(|x| x.key().clone())
        .collect::<Vec<_>>();

    for node in all_nodes {
        let mut stream = match crate::NODES.get_mut(&node) {
            Some(s) => s,
            None => continue,
        };

        let message = Message::AskDifference(0);
        if message.send_async(&mut *stream).await.is_err() { continue; }

        let message = match Message::receive_async(&mut *stream).await {
            Ok(m) => m,
            Err(_) => continue,
        };

        match message {
            Message::Difference(count) => {
                if count > longest_count {
                    longest_count = count;
                    longest_name = node;
                }
            }
            _ => ()
        }
    }

    Ok((longest_name, longest_count as u32))
}

pub async fn download_blockchain(node: &str, count: u32) -> Result<()> {
    let mut stream = crate::NODES.get_mut(node).unwrap();
    for i in 0..count as usize {
        let message = Message::FetchBlock(i);
        message.send_async(&mut *stream).await?;

        let message = Message::receive_async(&mut *stream).await?;
        match message {
            Message::NewBlock(block) => {
                let mut blockchain = crate::BLOCKCHAIN.write().await;
                blockchain.add_block(block)?;
            }
            _ => {
                println!("unexpected message from {}", node);
            }
        }
    }

    Ok(())
}

pub async fn cleanup() {
    // Increased to 10 minutes to reduce lock contention
    let mut interval = time::interval(time::Duration::from_secs(600));

    loop {
        interval.tick().await;

        println!("SYSTEM: Periodic mempool cleanup...");
        let mut blockchain = crate::BLOCKCHAIN.write().await;
        blockchain.cleanup_mempool();
    }
}

pub async fn save(name: String) {
    // Increased to 5 minutes to reduce Disk I/O blocking
    let mut interval = time::interval(time::Duration::from_secs(300));

    loop {
        interval.tick().await;

        println!("SYSTEM: Periodic blockchain save to drive...");
        let blockchain = crate::BLOCKCHAIN.read().await;
        if let Err(e) = blockchain.save_to_file(name.clone()) {
            eprintln!("SYSTEM ERROR: Failed to save blockchain: {}", e);
        }
    }
}

pub async fn save_now(name: &str) -> Result<()> {
    println!("SYSTEM: Saving blockchain to drive now...");
    let blockchain = crate::BLOCKCHAIN.read().await;
    blockchain.save_to_file(name)?;
    Ok(())
}
