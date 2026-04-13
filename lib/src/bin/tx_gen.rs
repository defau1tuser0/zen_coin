use std::env;
use uuid::Uuid;
use zen_coin_lib::crypto::{mnemonic_to_seed, PrivateKey, Signature};
use zen_coin_lib::sha256::Hash;
use zen_coin_lib::types::{Transaction, TransactionInput, TransactionOutput};
use zen_coin_lib::util::Saveable;

const DEV_MNEMONIC: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

fn main() {
    let name = env::args().nth(1).expect("Please provide a name (alice, bob, charlie)");
    let recipient_hex = env::args().nth(2).expect("Please provide a recipient address (hex)");
    let amount = env::args().nth(3).expect("Please provide an amount").parse::<u64>().unwrap();

    let seed = mnemonic_to_seed(DEV_MNEMONIC, "").expect("failed to derive seed");
    let index = match name.to_lowercase().as_str() {
        "alice" => 0,
        "bob" => 1,
        "charlie" => 2,
        _ => name.chars().map(|c| c as u32).sum(),
    };
    
    let path = format!("m/44'/42'/0'/0/{}", index);
    let private_key = PrivateKey::derive_from_seed(&seed, &path).expect("failed to derive key");
    let public_key = private_key.public_key();

    let recipient_hash = Hash::from_hex(&recipient_hex).expect("invalid recipient hex");

    // Constructing a sample transaction
    // Note: tx_gen is a helper to create structured tx files for testing.
    // Real UTXOs should be used in production flows.
    let dummy_prev_hash = Hash::hash_bytes(b"sample_utxo_input");

    let input = TransactionInput {
        prev_transaction_output_hash: dummy_prev_hash.clone(),
        public_key,
        signature: Signature::sign_output(&dummy_prev_hash, &private_key),
    };

    let output = TransactionOutput {
        value: amount,
        unique_id: Uuid::new_v4(),
        pubkey_hash: recipient_hash,
    };

    let tx = Transaction::new(vec![input], vec![output]);
    tx.save_to_file("tx.cbor").expect("failed to save tx");
    
    println!("Transaction saved to tx.cbor");
    println!("Sender: {} | Path: {} | Derived address: {}", name, path, private_key.public_key().to_address());
}
