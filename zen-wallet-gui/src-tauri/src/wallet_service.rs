use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH, Duration};
use tokio::net::TcpStream;
use tokio::sync::{Mutex, MutexGuard};
use tokio::time::timeout;

use zen_coin_lib::crypto::generate_mnemonic;
use zen_coin_lib::network::Message;
use zen_coin_lib::sha256::Hash;
use zen_coin_lib::wallet::Wallet;
use zen_coin_lib::wallet_config::{ReceivedHistoryRecord, SentHistoryRecord, WalletConfig};

const DEFAULT_NODE_ADDRESS: &str = "100.73.83.9:9000";

#[derive(serde::Serialize)]
pub enum WalletStatus {
    Uninitialized,
    Locked,
    Ready,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionHistoryEntry {
    pub tx_id: String,
    pub amount: i64,
    pub direction: String,
    pub timestamp: Option<i64>,
    pub related_address: String,
}

pub struct WalletService {
    profile: String,
    base_path: Option<PathBuf>,
    wallet: Arc<Mutex<Option<Wallet>>>,
    stream: Arc<Mutex<Option<TcpStream>>>,
}

impl WalletService {
    pub fn new(base_path: Option<PathBuf>) -> Self {
        Self {
            profile: "default".to_string(),
            base_path,
            wallet: Arc::new(Mutex::new(None)),
            stream: Arc::new(Mutex::new(None)),
        }
    }

    fn get_profile_path(&self) -> PathBuf {
        WalletConfig::get_path_for_profile(&self.profile, self.base_path.clone())
            .expect("failed to get profile path")
    }

    pub async fn get_status(&self) -> WalletStatus {
        let wallet = self.wallet.lock().await;
        if wallet.is_some() {
            WalletStatus::Ready
        } else if self.get_profile_path().exists() {
            WalletStatus::Locked
        } else {
            WalletStatus::Uninitialized
        }
    }

    pub async fn unlock(&self, pin: String) -> Result<(), String> {
        let profile_path = self.get_profile_path();
        let config = WalletConfig::load(&profile_path).map_err(|e| e.to_string())?;
        if !config.wallet_pin_hash.is_empty() && config.wallet_pin_hash != hash_pin(&pin) {
            return Err("Invalid PIN".to_string());
        }

        let wallet = Wallet::load_or_create_profile(&self.profile, None, self.base_path.clone())
            .await
            .map_err(|e| e.to_string())?;

        let mut wallet_lock = self.wallet.lock().await;
        *wallet_lock = Some(wallet);

        Ok(())
    }

    pub async fn init_wallet(
        &self,
        mnemonic: String,
        display_name: String,
        wallet_pin: String,
        mnemonic_pin: String,
    ) -> Result<(), String> {
        let normalized_name = display_name.trim();
        if normalized_name.is_empty() {
            return Err("Display name is required".to_string());
        }
        if normalized_name.chars().count() > 20 {
            return Err("Display name must be 20 characters or less".to_string());
        }
        validate_pin(&wallet_pin)?;
        validate_pin(&mnemonic_pin)?;
        if wallet_pin == mnemonic_pin {
            return Err("Mnemonic PIN must be different from wallet PIN".to_string());
        }

        let m_opt = if mnemonic.is_empty() {
            None
        } else {
            Some(mnemonic)
        };
        let wallet = Wallet::load_or_create_profile(&self.profile, m_opt, self.base_path.clone())
            .await
            .map_err(|e| e.to_string())?;

        {
            let mut config = wallet.config.write().await;
            config.display_name = normalized_name.to_string();
            config.wallet_pin_hash = hash_pin(&wallet_pin);
            config.mnemonic_pin_hash = hash_pin(&mnemonic_pin);
            config
                .save(&wallet.config_path)
                .map_err(|e| e.to_string())?;
        }

        let mut wallet_lock = self.wallet.lock().await;
        *wallet_lock = Some(wallet);

        Ok(())
    }

    pub async fn change_pin(&self, current_pin: String, new_pin: String) -> Result<(), String> {
        validate_pin(&new_pin)?;

        let wallet_lock = self.wallet.lock().await;
        let wallet = wallet_lock.as_ref().ok_or("Wallet locked")?;
        let mut config = wallet.config.write().await;

        if !config.wallet_pin_hash.is_empty() && config.wallet_pin_hash != hash_pin(&current_pin) {
            return Err("Invalid current PIN".to_string());
        }

        config.wallet_pin_hash = hash_pin(&new_pin);
        config.save(&wallet.config_path).map_err(|e| e.to_string())
    }

    pub async fn generate_new_mnemonic(&self) -> String {
        generate_mnemonic()
    }

    pub async fn update_node_address(&self, address: String) -> Result<(), String> {
        let wallet_lock = self.wallet.lock().await;
        let wallet = wallet_lock.as_ref().ok_or("Wallet locked")?;
        let mut config = wallet.config.write().await;

        let new_addr = if address.trim().is_empty() {
            DEFAULT_NODE_ADDRESS.to_string()
        } else {
            if !address.contains(':') {
                return Err(format!("Address must include a port (e.g. {}).", DEFAULT_NODE_ADDRESS));
            }
            address.trim().to_string()
        };

        // Increase timeout to 5s for mobile/tailscale stability
        match timeout(Duration::from_secs(5), TcpStream::connect(&new_addr)).await {
            Ok(Ok(_)) => {
                config.default_node = new_addr;
                config.save(&wallet.config_path).map_err(|e| e.to_string())?;

                let mut stream = self.stream.lock().await;
                *stream = None;
                Ok(())
            }
            _ => {
                Err(format!("Could not connect to node at {}. Please check if the node is running.", new_addr))
            }
        }
    }

    pub async fn get_node_address(&self) -> String {
        let wallet_lock = self.wallet.lock().await;
        if let Some(wallet) = &*wallet_lock {
            let config = wallet.config.read().await;
            config.default_node.clone()
        } else {
            DEFAULT_NODE_ADDRESS.to_string()
        }
    }

    async fn get_stream(&self, config_node: Option<String>) -> Result<MutexGuard<'_, Option<TcpStream>>, String> {
        let mut stream = self.stream.lock().await;

        if stream.is_none() {
            let mut addrs_to_try = Vec::new();

            if let Some(node) = config_node {
                addrs_to_try.push(node);
            }

            let default_addr = DEFAULT_NODE_ADDRESS.to_string();
            if !addrs_to_try.contains(&default_addr) {
                addrs_to_try.push(default_addr);
            }

            let mut last_error = String::new();
            for addr in addrs_to_try {
                // Increased timeout to 5s for stability
                match timeout(Duration::from_secs(5), TcpStream::connect(&addr)).await {
                    Ok(Ok(connected)) => {
                        *stream = Some(connected);
                        return Ok(stream);
                    }
                    Ok(Err(e)) => {
                        last_error = format!("Failed to connect to {}: {}", addr, e);
                    }
                    Err(_) => {
                        last_error = format!("Connection to {} timed out", addr);
                    }
                }
            }

            return Err(format!("Could not connect to any node. {}", last_error));
        }

        Ok(stream)
    }

    pub async fn get_address(&self) -> String {
        let wallet_lock = self.wallet.lock().await;
        if let Some(wallet) = &*wallet_lock {
            wallet
                .get_current_address()
                .await
                .unwrap_or_else(|_| "Unknown".to_string())
        } else {
            "Locked".to_string()
        }
    }

    pub async fn get_display_name(&self) -> String {
        let wallet_lock = self.wallet.lock().await;
        if let Some(wallet) = &*wallet_lock {
            let config = wallet.config.read().await;
            config.display_name.clone()
        } else {
            "Unknown".to_string()
        }
    }

    pub async fn get_mnemonic(&self, pin: String) -> Result<String, String> {
        let wallet_lock = self.wallet.lock().await;
        let wallet = wallet_lock.as_ref().ok_or("Wallet locked")?;
        let config = wallet.config.read().await;

        if !config.mnemonic_pin_hash.is_empty() && config.mnemonic_pin_hash != hash_pin(&pin) {
            return Err("Invalid PIN".to_string());
        }

        config
            .mnemonic
            .clone()
            .ok_or_else(|| "No mnemonic found".to_string())
    }

    pub async fn get_balance(&self) -> u64 {
        let wallet_lock = self.wallet.lock().await;
        if let Some(wallet) = &*wallet_lock {
            wallet.get_balance().await
        } else {
            0
        }
    }

    pub async fn fetch_utxos(&self) -> Result<(), String> {
        let wallet_lock = self.wallet.lock().await;
        let wallet = wallet_lock.as_ref().ok_or("Wallet locked")?;
        wallet.fetch_utxos().await.map_err(|e| e.to_string())?;
        self.sync_received_history(wallet).await
    }

    pub async fn send_transaction(&self, recipient_str: String, amount: u64, wallet_pin: String) -> Result<(), String> {
        let (tx, tx_id, config_node) = {
            let wallet_lock = self.wallet.lock().await;
            let wallet = wallet_lock.as_ref().ok_or("Wallet locked")?;

            {
                let config = wallet.config.read().await;
                if !config.wallet_pin_hash.is_empty() && config.wallet_pin_hash != hash_pin(&wallet_pin) {
                    return Err("Invalid wallet PIN".to_string());
                }
            }

            let recipient_hash = if let Ok(hash) = Hash::from_hex(&recipient_str) {
                hash
            } else {
                let config = wallet.config.read().await;
                config
                    .contacts
                    .iter()
                    .find(|r| r.name == recipient_str)
                    .ok_or_else(|| format!("Recipient not found: {}", recipient_str))?
                    .load_hash()
                    .map_err(|e| e.to_string())?
            };

            let tx = wallet
                .create_transaction(recipient_hash, amount)
                .await
                .map_err(|e| e.to_string())?;

            let tx_id = tx.hash().to_string();
            let config_node = Some(wallet.config.read().await.default_node.clone());

            (tx, tx_id, config_node)
        };

        let mut stream_lock = self.get_stream(config_node).await?;
        let stream = stream_lock.as_mut().ok_or("Failed to connect to node")?;

        let message = Message::SubmitTransaction(tx.clone());

        match timeout(Duration::from_secs(10), message.send_async(stream)).await {
            Ok(Ok(_)) => (),
            Ok(Err(e)) => {
                *stream_lock = None;
                return Err(format!("Network error: {}", e));
            }
            Err(_) => {
                *stream_lock = None;
                return Err("Submission timed out. The node is not responding.".to_string());
            }
        }

        let wallet_lock = self.wallet.lock().await;
        if let Some(wallet) = &*wallet_lock {
            let owned_output_hashes = self
                .collect_owned_output_hashes(wallet, &tx)
                .await
                .map_err(|e| e.to_string())?;

            self.record_sent_transaction(
                wallet,
                SentHistoryRecord {
                    tx_id: tx_id.clone(),
                    amount,
                    related_address: recipient_str,
                    timestamp: Some(current_unix_timestamp()),
                    owned_output_hashes,
                },
            )
            .await?;
        }

        Ok(())
    }

    pub async fn add_contact(&self, address: String) -> Result<(), String> {
        let _ = zen_coin_lib::sha256::Hash::from_hex(&address)
            .map_err(|e| format!("Invalid address: {}", e))?;
        Ok(())
    }

    pub async fn logout(&self, pin: String) -> Result<(), String> {
        let profile_path = self.get_profile_path();

        {
            let wallet_lock = self.wallet.lock().await;
            let wallet = wallet_lock.as_ref().ok_or("Wallet locked")?;
            let config = wallet.config.read().await;

            if !config.wallet_pin_hash.is_empty() && config.wallet_pin_hash != hash_pin(&pin) {
                return Err("Invalid wallet PIN".to_string());
            }
        }

        {
            let mut wallet_lock = self.wallet.lock().await;
            *wallet_lock = None;
        }

        {
            let mut stream_lock = self.stream.lock().await;
            *stream_lock = None;
        }

        if profile_path.exists() {
            fs::remove_file(profile_path).map_err(|e| e.to_string())?;
        }

        Ok(())
    }

    pub async fn get_transaction_history(&self) -> Result<Vec<TransactionHistoryEntry>, String> {
        let wallet_lock = self.wallet.lock().await;
        let wallet = wallet_lock.as_ref().ok_or("Wallet locked")?;

        let _ = wallet.fetch_utxos().await;
        let _ = self.sync_received_history(wallet).await;

        let config = wallet.config.read().await;
        let mut history =
            Vec::with_capacity(config.sent_history.len() + config.received_history.len());

        history.extend(
            config
                .sent_history
                .iter()
                .map(|record| TransactionHistoryEntry {
                    tx_id: record.tx_id.clone(),
                    amount: -(record.amount as i64),
                    direction: "out".to_string(),
                    timestamp: record.timestamp,
                    related_address: record.related_address.clone(),
                }),
        );

        history.extend(
            config
                .received_history
                .iter()
                .map(|record| TransactionHistoryEntry {
                    tx_id: record.tx_id.clone(),
                    amount: record.amount as i64,
                    direction: "in".to_string(),
                    timestamp: record.timestamp,
                    related_address: record.related_address.clone(),
                }),
        );

        history.sort_by(|left, right| {
            right
                .timestamp
                .unwrap_or(i64::MIN)
                .cmp(&left.timestamp.unwrap_or(i64::MIN))
                .then_with(|| right.tx_id.cmp(&left.tx_id))
        });

        Ok(history)
    }

    async fn resolve_sender(&self, node_addr: &str, output_hash: &str) -> Result<String, String> {
        let mut stream = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            tokio::net::TcpStream::connect(node_addr)
        )
        .await
        .map_err(|_| format!("Connection timed out to {}", node_addr))?
        .map_err(|e| e.to_string())?;

        let msg = zen_coin_lib::network::Message::AskDifference(0);
        msg.send_async(&mut stream).await.map_err(|e| e.to_string())?;

        let response = zen_coin_lib::network::Message::receive_async(&mut stream).await.map_err(|e| e.to_string())?;
        let height = match response {
            zen_coin_lib::network::Message::Difference(count) => count as usize,
            _ => return Err("Unexpected response for AskDifference".to_string()),
        };

        for i in (0..=height).rev() {
            let req = zen_coin_lib::network::Message::FetchBlock(i);
            req.send_async(&mut stream).await.map_err(|e| e.to_string())?;

            let res = zen_coin_lib::network::Message::receive_async(&mut stream).await.map_err(|e| e.to_string())?;
            match res {
                zen_coin_lib::network::Message::NewBlock(block) => {
                    for tx in block.transactions {
                        if tx.outputs.iter().any(|o| o.hash().to_string() == output_hash) {
                            if tx.inputs.is_empty() {
                                return Ok("Coinbase Reward".to_string());
                            } else {
                                return Ok(tx.inputs[0].public_key.to_address());
                            }
                        }
                    }
                },
                _ => break,
            }
        }
        
        Err("Sender not found in blockchain".to_string())
    }

    async fn sync_received_history(&self, wallet: &Wallet) -> Result<(), String> {
        let current_utxos = {
            let state = wallet.state.read().await;
            state
                .utxos
                .iter()
                .flat_map(|(address, utxos)| {
                    utxos
                        .iter()
                        .cloned()
                        .map(|utxo| (address.clone(), utxo))
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>()
        };

        let mut config = wallet.config.write().await;
        let excluded_output_hashes = config
            .sent_history
            .iter()
            .flat_map(|record| record.owned_output_hashes.iter().cloned())
            .collect::<std::collections::HashSet<_>>();

        let mut changed = false;
        for (address, utxo) in current_utxos {
            let output_hash = utxo.hash().to_string();
            if excluded_output_hashes.contains(&output_hash) {
                continue;
            }

            if config
                .received_history
                .iter()
                .any(|record| record.tx_id == output_hash)
            {
                continue;
            }

            let sender_address = self.resolve_sender(&config.default_node, &output_hash).await.unwrap_or(address);

            config.received_history.push(ReceivedHistoryRecord {
                tx_id: output_hash,
                amount: utxo.value,
                related_address: sender_address,
                timestamp: Some(current_unix_timestamp()),
            });
            changed = true;
        }

        if changed {
            config
                .save(&wallet.config_path)
                .map_err(|e| e.to_string())?;
        }

        Ok(())
    }

    async fn sync_received_history_with_config(
        &self,
        wallet: &Wallet,
        config: &mut WalletConfig,
    ) -> Result<(), String> {
        let current_utxos = {
            let state = wallet.state.read().await;
            state
                .utxos
                .iter()
                .flat_map(|(address, utxos)| {
                    utxos
                        .iter()
                        .cloned()
                        .map(|utxo| (address.clone(), utxo))
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>()
        };

        let excluded_output_hashes = config
            .sent_history
            .iter()
            .flat_map(|record| record.owned_output_hashes.iter().cloned())
            .collect::<std::collections::HashSet<_>>();

        let mut changed = false;
        for (address, utxo) in current_utxos {
            let output_hash = utxo.hash().to_string();
            if excluded_output_hashes.contains(&output_hash) {
                continue;
            }

            if config
                .received_history
                .iter()
                .any(|record| record.tx_id == output_hash)
            {
                continue;
            }

            let sender_address = self.resolve_sender(&config.default_node, &output_hash).await.unwrap_or(address);

            config.received_history.push(ReceivedHistoryRecord {
                tx_id: output_hash,
                amount: utxo.value,
                related_address: sender_address,
                timestamp: Some(current_unix_timestamp()),
            });
            changed = true;
        }

        if changed {
            config
                .save(&wallet.config_path)
                .map_err(|e| e.to_string())?;
        }

        Ok(())
    }

    async fn collect_owned_output_hashes(
        &self,
        wallet: &Wallet,
        transaction: &zen_coin_lib::types::Transaction,
    ) -> Result<Vec<String>, String> {
        let owned_hashes = {
            let state = wallet.state.read().await;
            state
                .path_cache
                .keys()
                .map(|address| Hash::from_hex(address))
                .collect::<Result<std::collections::HashSet<_>, _>>()?
        };

        Ok(transaction
            .outputs
            .iter()
            .filter(|output| owned_hashes.contains(&output.pubkey_hash))
            .map(|output| output.hash().to_string())
            .collect())
    }

    async fn record_sent_transaction(
        &self,
        wallet: &Wallet,
        record: SentHistoryRecord,
    ) -> Result<(), String> {
        let mut config = wallet.config.write().await;
        if config
            .sent_history
            .iter()
            .any(|existing| existing.tx_id == record.tx_id)
        {
            return Ok(());
        }

        config.sent_history.push(record);
        config.save(&wallet.config_path).map_err(|e| e.to_string())
    }
}

fn current_unix_timestamp() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

fn validate_pin(pin: &str) -> Result<(), String> {
    if pin.len() != 6 || !pin.chars().all(|char| char.is_ascii_digit()) {
        return Err("PIN must be exactly 6 digits".to_string());
    }

    Ok(())
}

fn hash_pin(pin: &str) -> String {
    Hash::hash_bytes(pin.as_bytes()).to_string()
}
