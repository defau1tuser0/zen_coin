use std::env;
use std::fs;
use std::path::Path;
use zen_coin_lib::crypto::{mnemonic_to_seed, PrivateKey};
use zen_coin_lib::util::Saveable;

const DEV_MNEMONIC: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

fn name_to_index(name: &str) -> u32 {
    match name.to_lowercase().as_str() {
        "alice" => 0,
        "bob" => 1,
        "charlie" => 2,
        _ => {
            // fallback: use sum of chars as index
            name.chars().map(|c| c as u32).sum()
        }
    }
}

fn main() {
    let name = env::args().nth(1).expect("Please provide a name (alice, bob, charlie)");

    let seed = mnemonic_to_seed(DEV_MNEMONIC, "").expect("failed to derive seed");
    let index = name_to_index(&name);
    let path = format!("m/44'/42'/0'/0/{}", index);
    
    let private_key = PrivateKey::derive_from_seed(&seed, &path).expect("failed to derive key");
    let public_key = private_key.public_key();

    let public_key_file = format!("{}.pub.pem", name);

    let path = Path::new(&public_key_file);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }

    public_key.save_to_file(&public_key_file).unwrap();
    println!("Name: {} | Index: {} | Path: {}", name, index, path.display());
    println!("Public key saved to {}.", public_key_file);
    println!("Private key stays in mnemonic.");
}
