use chrono::Utc;
use std::env;
use std::process::exit;
use uuid::Uuid;
use zen_coin_lib::crypto::PrivateKey;
use zen_coin_lib::sha256::Hash;
use zen_coin_lib::types::{Block, BlockHeader, Transaction, TransactionOutput};
use zen_coin_lib::util::{MerkleRoot, Saveable};

fn main() {
    let path = if let Some(arg) = env::args().nth(1) {
        arg
    } else {
        eprintln!("Usage: block_gen <block_file>");
        exit(1);
    };
    let private_key = PrivateKey::new_key();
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
}
