use anyhow::Result;
use crossbeam_skiplist::SkipMap;
use kanal::Sender;
use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tracing::{debug, error, info};

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use zen_coin_lib::crypto::{mnemonic_to_seed, PrivateKey, PublicKey};
use zen_coin_lib::network::Message;
use zen_coin_lib::types::{Transaction, TransactionInput, TransactionOutput};

#[derive(Serialize, Deserialize, Clone)]
pub struct Recipient {
    pub name: String,
    pub address: String,
}

impl Recipient {
    pub fn load(&self) -> Result<zen_coin_lib::sha256::Hash> {
        let hash = zen_coin_lib::sha256::Hash::from_hex(&self.address)
            .map_err(|e| anyhow::anyhow!("Invalid address for recipient {}: {}", self.name, e))?;
        Ok(hash)
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub enum FeeType {
    Fixed,
    Percent,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct FeeConfig {
    pub fee_type: FeeType,
    pub value: f64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Config {
    pub mnemonic: Option<String>,
    #[serde(default)]
    pub receive_index: u32,
    #[serde(default)]
    pub change_index: u32,
    pub contacts: Vec<Recipient>,
    pub default_node: String,
    pub fee_config: FeeConfig,
}

struct UtxoStore {
    utxos: Arc<SkipMap<String, Vec<TransactionOutput>>>,
}

pub struct Core {
    pub config_path: PathBuf,
    pub config: Arc<Mutex<Config>>,
    pub runtime: tokio::runtime::Handle,
    pub address: Arc<Mutex<String>>,
    utxos: UtxoStore,
    pub tx_sender: Sender<(String, u64)>,
    pub stream: Mutex<Option<TcpStream>>,
}

impl Core {
    pub async fn load(config_path: PathBuf) -> Result<Self> {
        info!("Loading core from config: {:?}", config_path);
        
        let config: Config = if config_path.exists() {
            let s = fs::read_to_string(&config_path)?;
            toml::from_str(&s)?
        } else {
            Config {
                mnemonic: None,
                receive_index: 0,
                change_index: 0,
                contacts: vec![],
                default_node: "127.0.0.1:9000".to_string(),
                fee_config: FeeConfig { fee_type: FeeType::Fixed, value: 0.0 },
            }
        };

        let utxos = UtxoStore { utxos: Arc::new(SkipMap::new()) };
        let (tx_sender, _) = kanal::bounded(10);

        let core = Core {
            config_path,
            config: Arc::new(Mutex::new(config)),
            runtime: tokio::runtime::Handle::current(),
            address: Arc::new(Mutex::new("Unknown".to_string())),
            utxos,
            tx_sender,
            stream: Mutex::new(None),
        };

        core.update_address_cache().await?;
        Ok(core)
    }

    pub async fn update_address_cache(&self) -> Result<()> {
        let config = self.config.lock().await;
        if let Some(mnemonic) = &config.mnemonic {
            let seed = mnemonic_to_seed(mnemonic, "")?;
            let path = format!("m/44'/42'/0'/0/{}", config.receive_index);
            let priv_key = PrivateKey::derive_from_seed(&seed, &path)?;
            let mut addr = self.address.lock().await;
            *addr = priv_key.public_key().to_address();
        }
        Ok(())
    }

    pub async fn save(&self) -> Result<()> {
        let config = self.config.lock().await;
        let toml = toml::to_string_pretty(&*config)?;
        fs::write(&self.config_path, toml)?;
        Ok(())
    }

    pub async fn fetch_utxos(&self) -> Result<()> {
        let (pubkey_hash, address, node_addr) = {
            let config = self.config.lock().await;
            let mnemonic = config.mnemonic.as_ref().ok_or_else(|| anyhow::anyhow!("No mnemonic"))?;
            let seed = mnemonic_to_seed(mnemonic, "")?;
            let path = format!("m/44'/42'/0'/0/{}", config.receive_index);
            let priv_key = PrivateKey::derive_from_seed(&seed, &path)?;
            let pubkey = priv_key.public_key();
            (pubkey.hash(), pubkey.to_address(), config.default_node.clone())
        };

        let mut stream = TcpStream::connect(&node_addr).await?;
        let message = Message::FetchUTXOsByHash(pubkey_hash);
        message.send_async(&mut stream).await?;

        if let Message::UTXOs(utxos) = Message::receive_async(&mut stream).await? {
            let filtered: Vec<_> = utxos.into_iter()
                .filter(|(o, _)| o.pubkey_hash == pubkey_hash)
                .map(|(o, _)| o)
                .collect();
            self.utxos.utxos.insert(address, filtered);
        }
        Ok(())
    }

    pub async fn send_transaction_async(&self, recipient: &str, amount: u64) -> Result<()> {
        let recipient_hash = if let Ok(hash) = zen_coin_lib::sha256::Hash::from_hex(recipient) {
            hash
        } else {
            let config = self.config.lock().await;
            config.contacts.iter()
                .find(|r| r.name == recipient)
                .ok_or_else(|| anyhow::anyhow!("Recipient not found"))?
                .load()?
        };

        let transaction = self.create_transaction(&recipient_hash, amount).await?;
        
        let node_addr = self.config.lock().await.default_node.clone();
        let mut stream = TcpStream::connect(&node_addr).await?;
        let message = Message::SubmitTransaction(transaction);
        message.send_async(&mut stream).await?;
        
        Ok(())
    }

    pub fn get_balance(&self) -> u64 {
        self.utxos.utxos.iter().map(|e| e.value().iter().map(|u| u.value).sum::<u64>()).sum()
    }

    pub async fn create_transaction(&self, recipient_hash: &zen_coin_lib::sha256::Hash, amount: u64) -> Result<Transaction> {
        let mut config = self.config.lock().await;
        let mnemonic = config.mnemonic.as_ref().ok_or_else(|| anyhow::anyhow!("No mnemonic"))?;
        
        let fee = match config.fee_config.fee_type {
            FeeType::Fixed => config.fee_config.value as u64,
            FeeType::Percent => (amount as f64 * config.fee_config.value / 100.0) as u64,
        };
        let total_needed = amount + fee;

        let seed = mnemonic_to_seed(mnemonic, "")?;
        let receive_path = format!("m/44'/42'/0'/0/{}", config.receive_index);
        let receive_key = PrivateKey::derive_from_seed(&seed, &receive_path)?;
        let receive_pub = receive_key.public_key();

        let mut inputs = Vec::new();
        let mut input_sum = 0;

        for entry in self.utxos.utxos.iter() {
            for utxo in entry.value() {
                if input_sum >= total_needed { break; }
                inputs.push(TransactionInput {
                    prev_transaction_output_hash: utxo.hash(),
                    public_key: receive_pub.clone(),
                    signature: zen_coin_lib::crypto::Signature::sign_output(&utxo.hash(), &receive_key),
                });
                input_sum += utxo.value;
            }
            if input_sum >= total_needed { break; }
        }

        if input_sum < total_needed {
            return Err(anyhow::anyhow!("Insufficient funds"));
        }

        let mut outputs = vec![TransactionOutput {
            value: amount,
            unique_id: uuid::Uuid::new_v4(),
            pubkey_hash: recipient_hash.clone(),
        }];

        if input_sum > total_needed {
            let change_path = format!("m/44'/42'/0'/1/{}", config.change_index);
            let change_key = PrivateKey::derive_from_seed(&seed, &change_path)?;
            outputs.push(TransactionOutput {
                value: input_sum - total_needed,
                unique_id: uuid::Uuid::new_v4(),
                pubkey_hash: change_key.public_key().hash(),
            });
            config.change_index += 1;
        }

        Ok(Transaction::new(inputs, outputs))
    }
}
