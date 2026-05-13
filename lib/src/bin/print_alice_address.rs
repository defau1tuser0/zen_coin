
use zen_coin_lib::wallet::Wallet;

#[tokio::main]
async fn main() {
    // Load or create the 'alice' profile
    let wallet = Wallet::load_or_create_profile("alice", None, None).await.unwrap();
    let address = wallet.get_current_address().await.unwrap();
    println!("ALICE_ADDRESS: {}", address);
}
