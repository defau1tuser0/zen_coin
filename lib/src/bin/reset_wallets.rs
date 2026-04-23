use zen_coin_lib::wallet_config::WalletConfig;
use std::fs;

fn main() {
    for profile in &["alice", "bob", "default"] {
        if let Ok(path) = WalletConfig::get_path_for_profile(profile, None) {
            println!("Deleting profile {}: {:?}", profile, path);
            let _ = fs::remove_file(path);
        }
    }
}
