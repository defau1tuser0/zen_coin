use zen_coin_lib::wallet::Wallet;
use zen_coin_lib::wallet_config::Recipient;

#[tokio::main]
async fn main() {
    // 1. Load or create profiles
    let alice_w = Wallet::load_or_create_profile("alice", None, None).await.unwrap();
    let bob_w = Wallet::load_or_create_profile("bob", None, None).await.unwrap();

    let alice_addr = alice_w.get_current_address().await.unwrap();
    let bob_addr = bob_w.get_current_address().await.unwrap();

    println!("ALICE_ADDRESS: {}", alice_addr);
    println!("BOB_ADDRESS: {}", bob_addr);

    // 2. Safely add Bob to Alice's contacts
    {
        let mut config = alice_w.config.write().await;
        if !config.contacts.iter().any(|c| c.name == "bob") {
            println!("Adding Bob to Alice's contacts...");
            config.contacts.push(Recipient {
                name: "bob".to_string(),
                address: bob_addr.clone(),
            });
            // Also ensure fee config is set for testing
            config.fee_config.fee_type = zen_coin_lib::wallet_config::FeeType::Percent;
            config.fee_config.value = 0.01;
            drop(config);
            alice_w.save().await.unwrap();
        }
    }

    // 3. Safely add Alice to Bob's contacts
    {
        let mut config = bob_w.config.write().await;
        if !config.contacts.iter().any(|c| c.name == "alice") {
            println!("Adding Alice to Bob's contacts...");
            config.contacts.push(Recipient {
                name: "alice".to_string(),
                address: alice_addr.clone(),
            });
            // Also ensure fee config is set for testing
            config.fee_config.fee_type = zen_coin_lib::wallet_config::FeeType::Percent;
            config.fee_config.value = 0.01;
            drop(config);
            bob_w.save().await.unwrap();
        }
    }
    
    println!("Wallet setup complete.");
}
