use chrono::Utc;
use std::env;
use std::process::exit;
use uuid::Uuid;
use zen_coin_lib::crypto::{mnemonic_to_seed, PrivateKey};
use zen_coin_lib::sha256::Hash;
use zen_coin_lib::types::{Block, BlockHeader, Transaction, TransactionOutput};
use zen_coin_lib::util::{MerkleRoot, Saveable};

const DEV_MNEMONIC: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

fn name_to_index(name: &str) -> u32 {
    match name.to_lowercase().as_str() {
        "alice" => 0,
        "bob" => 1,
        "charlie" => 2,
        _ => name.chars().map(|c| c as u32).sum(),
    }
}

fn main() {
    let path = if let Some(arg) = env::args().nth(1) {
        arg
    } else {
        eprintln!("Usage: block_gen <block_file> [miner_name]");
        exit(1);
    };

    let miner_name = env::args().nth(2).unwrap_or_else(|| "alice".to_string());
    let index = name_to_index(&miner_name);
    let derivation_path = format!("m/44'/42'/0'/0/{}", index);

    let seed = mnemonic_to_seed(DEV_MNEMONIC, "").expect("failed to derive seed");
    let private_key = PrivateKey::derive_from_seed(&seed, &derivation_path).expect("failed to derive key");

    let transactions = vec![Transaction::new(
        vec![],
        vec![TransactionOutput {
            unique_id: Uuid::new_v4(),
            value: zen_coin_lib::INITIAL_REWARD * 10u64.pow(8),
            pubkey_hash: private_key.public_key().hash(),
        }],
    )];
    let merkle_root = MerkleRoot::calculate(&transactions);
    let block = Block::new(
        BlockHeader::new(
            Utc::now(),
            0,
            Hash::zero(),
            merkle_root,
            zen_coin_lib::MIN_TARGET,
        ),
        transactions,
    );
    block.save_to_file(path).expect("Failed to save block");
    println!("Block generated. Miner: {} | Index: {} | Address: {}", miner_name, index, private_key.public_key().to_address());
}
