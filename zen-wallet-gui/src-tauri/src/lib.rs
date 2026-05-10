mod wallet_service;

use wallet_service::{TransactionHistoryEntry, WalletService, WalletStatus};

use tauri_plugin_notification::NotificationExt;
use std::sync::Arc;
use tauri::Manager;

#[derive(serde::Deserialize, serde::Serialize, Clone, Debug)]
pub struct Contact {
    name: String,
    address: String,
}

// ---------------- STATE ----------------
struct AppState {
    wallet: Arc<WalletService>,
    contacts: Arc<tokio::sync::Mutex<Vec<Contact>>>,
}

// ---------------- COMMANDS ----------------
#[tauri::command]
async fn update_contacts(contacts: Vec<Contact>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut lock = state.contacts.lock().await;
    *lock = contacts;
    Ok(())
}

#[tauri::command]
async fn get_wallet_status(state: tauri::State<'_, AppState>) -> Result<WalletStatus, String> {
    Ok(state.wallet.get_status().await)
}

#[tauri::command]
async fn generate_mnemonic(state: tauri::State<'_, AppState>) -> Result<String, String> {
    Ok(state.wallet.generate_new_mnemonic().await)
}

#[tauri::command]
async fn import_wallet(
    mnemonic: String,
    display_name: String,
    wallet_pin: String,
    mnemonic_pin: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    state.wallet.init_wallet(mnemonic, display_name, wallet_pin, mnemonic_pin).await
}

#[tauri::command]
async fn unlock_wallet(pin: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.wallet.unlock(pin).await
}

#[tauri::command]
async fn change_pin(
    current_pin: String,
    new_pin: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    state.wallet.change_pin(current_pin, new_pin).await
}

#[tauri::command]
async fn get_address(state: tauri::State<'_, AppState>) -> Result<String, String> {
    Ok(state.wallet.get_address().await)
}

#[tauri::command]
async fn get_display_name(state: tauri::State<'_, AppState>) -> Result<String, String> {
    Ok(state.wallet.get_display_name().await)
}

#[tauri::command]
async fn get_mnemonic(pin: String, state: tauri::State<'_, AppState>) -> Result<String, String> {
    state.wallet.get_mnemonic(pin).await
}

#[tauri::command]
async fn get_balance(state: tauri::State<'_, AppState>) -> Result<u64, String> {
    Ok(state.wallet.get_balance().await)
}

#[tauri::command]
async fn refresh_balance(state: tauri::State<'_, AppState>) -> Result<u64, String> {
    state.wallet.fetch_utxos().await?;
    Ok(state.wallet.get_balance().await)
}

#[tauri::command]
async fn send_tx(
    recipient: String,
    amount: u64,
    wallet_pin: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    state.wallet.send_transaction(recipient, amount, wallet_pin).await
}

#[tauri::command]
async fn add_contact(address: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.wallet.add_contact(address).await
}

#[tauri::command]
async fn set_window_protection(protected: bool, window: tauri::Window) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        window.set_content_protected(protected).map_err(|e| e.to_string())
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = protected;
        let _ = window;
        Ok(())
    }
}

#[tauri::command]
async fn get_transaction_history(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<TransactionHistoryEntry>, String> {
    state.wallet.get_transaction_history().await
}

#[tauri::command]
async fn update_node_address(address: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.wallet.update_node_address(address).await
}

#[tauri::command]
async fn get_node_address(state: tauri::State<'_, AppState>) -> Result<String, String> {
    Ok(state.wallet.get_node_address().await)
}

#[tauri::command]
async fn logout_wallet(pin: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.wallet.logout(pin).await
}

// ---------------- RUN ----------------
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let base_path = app.path().app_data_dir().ok();
            let wallet = Arc::new(WalletService::new(base_path));
            let contacts = Arc::new(tokio::sync::Mutex::new(Vec::<Contact>::new()));
            
            let app_handle = app.handle().clone();
            let wallet_clone = wallet.clone();
            let contacts_clone = contacts.clone();

            tauri::async_runtime::spawn(async move {
                let mut known_txs: std::collections::HashSet<String> = std::collections::HashSet::new();
                
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    
                    let status = wallet_clone.get_status().await;
                    if status != WalletStatus::Ready {
                        if !known_txs.is_empty() {
                            known_txs.clear();
                        }
                        continue;
                    }

                    // Poll UTXOs to ensure history sync finds new entries
                    let _ = wallet_clone.fetch_utxos().await;

                    let history = match wallet_clone.get_transaction_history().await {
                        Ok(h) => h,
                        Err(_) => continue,
                    };

                    if known_txs.is_empty() && !history.is_empty() {
                        for entry in &history {
                            known_txs.insert(entry.tx_id.clone());
                        }
                        continue;
                    }

                    for entry in &history {
                        if !known_txs.contains(&entry.tx_id) {
                            known_txs.insert(entry.tx_id.clone());
                            
                            let contacts_lock = contacts_clone.lock().await;
                            let contact_name = contacts_lock.iter().find(|c| c.address == entry.related_address).map(|c| c.name.clone());
                            
                            let display_name = contact_name.unwrap_or_else(|| {
                                if entry.related_address.len() > 16 {
                                    format!("{}...{}", &entry.related_address[0..8], &entry.related_address[entry.related_address.len()-8..])
                                } else {
                                    entry.related_address.clone()
                                }
                            });

                            let amount = entry.amount as f64 / 100_000_000.0;
                            let body = if entry.direction == "in" {
                                format!("Received {} Zen from {}", amount, display_name)
                            } else {
                                format!("Sent {} Zen to {}", amount, display_name)
                            };

                            let _ = app_handle.notification()
                                .builder()
                                .title(if entry.direction == "in" { "Zen Received" } else { "Zen Sent" })
                                .body(body)
                                .show();
                        }
                    }
                }
            });

            app.manage(AppState {
                wallet,
                contacts,
            });
            
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update_contacts,
            get_wallet_status,
            generate_mnemonic,
            import_wallet,
            unlock_wallet,
            change_pin,
            get_address,
            get_display_name,
            get_mnemonic,
            get_balance,
            refresh_balance,
            send_tx,
            add_contact,
            set_window_protection,
            get_transaction_history,
            update_node_address,
            get_node_address,
            logout_wallet
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
