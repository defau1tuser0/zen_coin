use zen_coin_lib::wallet::Wallet;

#[tokio::main]
async fn main() {
    let alice_w = Wallet::load_or_create_profile("alice", None, None).await.unwrap();
    alice_w.fetch_utxos().await.unwrap();
    
    let address = alice_w.get_current_address().await.unwrap();
    println!("ALICE_ADDRESS: {}", address);
    
    let state = alice_w.state.read().await;
    for (addr, utxos) in state.utxos.iter() {
        println!("Address {}: {} UTXOs", addr, utxos.len());
        for utxo in utxos {
             println!("  - Value: {} Z, PubkeyHash: {}", utxo.value, utxo.pubkey_hash);
        }
    }
}
