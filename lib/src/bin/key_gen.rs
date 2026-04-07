use std::env;
use std::fs;
use std::path::Path;
use zen_coin_lib::crypto::PrivateKey;
use zen_coin_lib::util::Saveable;

fn main() {
    let name = env::args().nth(1).expect("Please provide a name");

    let private_key = PrivateKey::new_key();
    let public_key = private_key.public_key();

    let public_key_file = name.clone() + ".pub.pem";
    let private_key_file = name + ".priv.cbor";

    //make dir if not
    for file in [&private_key_file, &public_key_file] {
        let path = Path::new(file);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
    }

    private_key.save_to_file(&private_key_file).unwrap();
    public_key.save_to_file(&public_key_file).unwrap();
}
