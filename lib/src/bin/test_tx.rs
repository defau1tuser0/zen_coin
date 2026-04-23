use zen_coin_lib::wallet::Wallet;
use zen_coin_lib::sha256::Hash;
use tokio::net::TcpStream;
use zen_coin_lib::network::Message;

#[tokio::main]
async fn main() {
    // 1. Load Alice profile
    let alice_w = Wallet::load_or_create_profile("alice", None, None).await.unwrap();
    alice_w.fetch_utxos().await.unwrap();

    let balance_z = alice_w.get_balance().await;
    let balance_zen = balance_z as f64 / 100_000_000.0;
    println!("Alice initial balance: {} Zen ({} Z)", balance_zen, balance_z);

    if balance_z == 0 {
        println!("Alice has no balance yet, waiting for blocks...");
        return;
    }

    // 2. Load Bob's address from contacts
    let bob_addr = {
        let config = alice_w.config.read().await;
        config.contacts.iter().find(|c| c.name == "bob").unwrap().address.clone()
    };
    let bob_hash = Hash::from_hex(&bob_addr).unwrap();

    // 3. Create transaction (10 Zen)
    let amount_zen = 10.0;
    let amount_z = (amount_zen * 100_000_000.0) as u64;
    
    println!("Creating transaction of {} Zen to Bob...", amount_zen);
    let tx = alice_w.create_transaction(bob_hash, amount_z).await.unwrap();
    
    // 4. Submit to node
    let mut stream = TcpStream::connect("127.0.0.1:9000").await.unwrap();
    Message::SubmitTransaction(tx).send_async(&mut stream).await.unwrap();
    
    println!("Transaction submitted!");
}
