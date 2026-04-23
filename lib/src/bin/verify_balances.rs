use zen_coin_lib::wallet::Wallet;

#[tokio::main]
async fn main() {
    let alice_w = Wallet::load_or_create_profile("alice", None, None).await.unwrap();
    alice_w.fetch_utxos().await.unwrap();
    let alice_bal = alice_w.get_balance().await as f64 / 100_000_000.0;

    let bob_w = Wallet::load_or_create_profile("bob", None, None).await.unwrap();
    bob_w.fetch_utxos().await.unwrap();
    let bob_bal = bob_w.get_balance().await as f64 / 100_000_000.0;

    println!("FINAL VERIFICATION:");
    println!("Alice Balance: {} Zen", alice_bal);
    println!("Bob Balance:   {} Zen", bob_bal);
}
