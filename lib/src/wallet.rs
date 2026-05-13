use anyhow::{Result, anyhow};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::sync::RwLock;
use tokio::time::timeout;
use tracing::{debug, info};

use crate::crypto::{PrivateKey, mnemonic_to_seed};
use crate::network::Message;
use crate::types::{Transaction, TransactionInput, TransactionOutput};
use crate::util::format_z;
use crate::wallet_config::WalletConfig;

const GAP_LIMIT: u32 = 20;

#[derive(Default)]
pub struct WalletState {
    pub utxos: HashMap<String, Vec<TransactionOutput>>,
    pub path_cache: HashMap<String, String>,
}

#[derive(Clone)]
pub struct Wallet {
    pub config_path: PathBuf,
    pub config: Arc<RwLock<WalletConfig>>,
    pub state: Arc<RwLock<WalletState>>,
}

impl Wallet {
    pub async fn load_or_create_profile(
        profile: &str,
        mnemonic: Option<String>,
        base_path: Option<PathBuf>,
    ) -> Result<Self> {
        let actual_path =
            crate::wallet_config::WalletConfig::get_path_for_profile(profile, base_path)?;

        let config = if actual_path.exists() {
            debug!(
                "Loading existing profile '{}' from {:?}",
                profile, actual_path
            );
            WalletConfig::load(&actual_path).map_err(|e| {
                anyhow!(
                    "Failed to load existing profile '{}' at {:?}: {}",
                    profile,
                    actual_path,
                    e
                )
            })?
        } else {
            info!(
                "No profile found for '{}'. Creating new one at {:?}.",
                profile, actual_path
            );
            let mut default = WalletConfig::default();
            if let Some(m) = mnemonic {
                default.mnemonic = Some(m);
            }
            default.save(&actual_path)?;
            default
        };

        Ok(Self {
            config_path: actual_path,
            config: Arc::new(RwLock::new(config)),
            state: Arc::new(RwLock::new(WalletState::default())),
        })
    }

    pub async fn save(&self) -> Result<()> {
        let config = self.config.read().await;
        config.save(&self.config_path)?;
        Ok(())
    }

    pub async fn fetch_utxos(&self) -> Result<()> {
        let (seed, mut node_addr, receive_index, change_index) = {
            let config = self.config.read().await;
            let mnemonic = config
                .mnemonic
                .as_ref()
                .ok_or_else(|| anyhow!("No mnemonic"))?;
            let seed = mnemonic_to_seed(mnemonic, "")?;
            (
                seed,
                config.default_node.clone(),
                config.receive_index,
                config.change_index,
            )
        };

        #[cfg(target_os = "android")]
        if node_addr.starts_with("127.0.0.1") || node_addr.starts_with("localhost") {
            node_addr = node_addr
                .replace("127.0.0.1", "10.0.2.2")
                .replace("localhost", "10.0.2.2");
        }

        let mut addresses_to_query = Vec::new();
        let mut hash_to_address = HashMap::new();
        let mut local_path_cache = HashMap::new();

        for i in 0..=(receive_index + GAP_LIMIT) {
            let path = format!("m/44'/42'/0'/0/{}", i);
            let priv_key = PrivateKey::derive_from_seed(&seed, &path)?;
            let pubkey = priv_key.public_key();
            let address = pubkey.to_address();
            let hash = pubkey.hash();
            addresses_to_query.push(hash);
            hash_to_address.insert(hash, address.clone());
            local_path_cache.insert(address, path);
        }

        for i in 0..=(change_index + GAP_LIMIT) {
            let path = format!("m/44'/42'/0'/1/{}", i);
            let priv_key = PrivateKey::derive_from_seed(&seed, &path)?;
            let pubkey = priv_key.public_key();
            let address = pubkey.to_address();
            let hash = pubkey.hash();
            addresses_to_query.push(hash);
            hash_to_address.insert(hash, address.clone());
            local_path_cache.insert(address, path);
        }

        let mut stream = timeout(Duration::from_secs(5), TcpStream::connect(&node_addr))
            .await
            .map_err(|_| anyhow!("Connection timed out to {}", node_addr))??;

        let message = Message::FetchUTXOsBatch(addresses_to_query);
        message.send_async(&mut stream).await?;

        let response = Message::receive_async(&mut stream).await?;
        let batch_results = match response {
            Message::UTXOsBatch(results) => results,
            _ => return Err(anyhow!("Unexpected response from node: {:?}", response)),
        };

        let mut new_utxos = HashMap::new();
        let mut highest_receive = receive_index;
        let mut highest_change = change_index;

        for (hash, utxos) in batch_results {
            if utxos.is_empty() {
                continue;
            }

            // IMPROVEMENT: We no longer filter by !marked.
            // This allows the balance to stay consistent by including "Pending" change.
            let filtered: Vec<_> = utxos.into_iter().map(|(o, _)| o).collect();

            if filtered.is_empty() {
                continue;
            }

            if let Some(address) = hash_to_address.get(&hash) {
                let path = local_path_cache.get(address).unwrap();
                new_utxos.insert(address.clone(), filtered);

                let parts: Vec<&str> = path.split('/').collect();
                let chain: u32 = parts[4].parse()?;
                let index: u32 = parts[5].parse()?;

                if chain == 0 && index > highest_receive {
                    highest_receive = index;
                } else if chain == 1 && index > highest_change {
                    highest_change = index;
                }
            }
        }

        {
            let mut state = self.state.write().await;
            state.utxos = new_utxos;
            state.path_cache.extend(local_path_cache);
        }

        if highest_receive > receive_index || highest_change > change_index {
            let mut config = self.config.write().await;
            config.receive_index = highest_receive;
            config.change_index = highest_change;
            config.save(&self.config_path)?;
        }

        Ok(())
    }

    pub async fn create_transaction(
        &self,
        recipient_hash: crate::sha256::Hash,
        amount: u64,
    ) -> Result<Transaction> {
        let (seed, fee_config, change_index) = {
            let config = self.config.read().await;
            let mnemonic = config
                .mnemonic
                .as_ref()
                .ok_or_else(|| anyhow!("No mnemonic"))?;
            let seed = mnemonic_to_seed(mnemonic, "")?;
            (seed, config.fee_config.clone(), config.change_index)
        };

        let fee = match fee_config.fee_type {
            crate::wallet_config::FeeType::Fixed => fee_config.value as u64,
            crate::wallet_config::FeeType::Percent => {
                (amount as f64 * fee_config.value / 100.0) as u64
            }
        };
        let total_needed = amount + fee;

        let mut inputs = Vec::new();
        let mut input_sum = 0;

        {
            let state = self.state.read().await;
            for (address, utxos) in state.utxos.iter() {
                let path = state
                    .path_cache
                    .get(address)
                    .ok_or_else(|| anyhow!("Path cache miss for address {}", address))?;

                let priv_key = PrivateKey::derive_from_seed(&seed, path)?;

                for utxo in utxos {
                    if input_sum >= total_needed {
                        break;
                    }
                    inputs.push(TransactionInput {
                        prev_transaction_output_hash: utxo.hash(),
                        public_key: priv_key.public_key(),
                        signature: crate::crypto::Signature::sign_output(&utxo.hash(), &priv_key),
                    });
                    input_sum += utxo.value;
                }
                if input_sum >= total_needed {
                    break;
                }
            }
        }

        if input_sum < total_needed {
            return Err(anyhow!(
                "Insufficient balance, have {} require {} more.",
                format_z(input_sum),
                format_z(total_needed - input_sum)
            ));
        }

        let mut outputs = vec![TransactionOutput {
            value: amount,
            unique_id: uuid::Uuid::new_v4(),
            pubkey_hash: recipient_hash,
        }];

        if input_sum > total_needed {
            let change_path = format!("m/44'/42'/0'/1/{}", change_index);
            let change_key = PrivateKey::derive_from_seed(&seed, &change_path)?;
            let change_address = change_key.public_key().to_address();

            outputs.push(TransactionOutput {
                value: input_sum - total_needed,
                unique_id: uuid::Uuid::new_v4(),
                pubkey_hash: change_key.public_key().hash(),
            });

            {
                let mut state = self.state.write().await;
                state.path_cache.insert(change_address, change_path);
            }

            let mut config = self.config.write().await;
            config.change_index += 1;
            config.save(&self.config_path)?;
        }

        Ok(Transaction::new(inputs, outputs))
    }

    pub async fn get_balance(&self) -> u64 {
        let state = self.state.read().await;
        state
            .utxos
            .values()
            .map(|v| v.iter().map(|u| u.value).sum::<u64>())
            .sum()
    }

    pub fn get_balance_blocking(&self) -> u64 {
        let state = self.state.blocking_read();
        state
            .utxos
            .values()
            .map(|v| v.iter().map(|u| u.value).sum::<u64>())
            .sum()
    }

    pub async fn get_current_address(&self) -> Result<String> {
        let config = self.config.read().await;
        let mnemonic = config
            .mnemonic
            .as_ref()
            .ok_or_else(|| anyhow!("No mnemonic"))?;
        let seed = mnemonic_to_seed(mnemonic, "")?;
        let path = format!("m/44'/42'/0'/0/{}", config.receive_index);
        let priv_key = PrivateKey::derive_from_seed(&seed, &path)?;
        Ok(priv_key.public_key().to_address())
    }

    pub fn get_current_address_blocking(&self) -> Result<String> {
        let config = self.config.blocking_read();
        let mnemonic = config
            .mnemonic
            .as_ref()
            .ok_or_else(|| anyhow!("No mnemonic"))?;
        let seed = mnemonic_to_seed(mnemonic, "")?;
        let path = format!("m/44'/42'/0'/0/{}", config.receive_index);
        let priv_key = PrivateKey::derive_from_seed(&seed, &path)?;
        Ok(priv_key.public_key().to_address())
    }
}
