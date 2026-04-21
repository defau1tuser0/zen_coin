// main.rs
use anyhow::Result;
use clap::Parser;
use cursive::views::TextContent;
use tracing::info;

use std::sync::Arc;

mod core;
mod tasks;
mod ui;
mod util;

use core::Core;
use tasks::{handle_transactions, ui_task, update_balance, update_utxos};
use util::{setup_panic_hook, setup_tracing};

#[derive(Parser)]
#[command(author, version, about, long_about = None)]
struct Cli {
    #[arg(short, long, default_value = "default")]
    profile: String,

    #[arg(short, long, value_name = "ADDRESS")]
    node: Option<String>,
}

#[tokio::main]
async fn main() -> Result<()> {
    setup_tracing()?;
    setup_panic_hook();

    info!("Starting wallet application");

    let cli = Cli::parse();

    info!("Loading profile: {}", cli.profile);
    let mut core = Core::load(&cli.profile).await?;

    if let Some(node) = cli.node {
        info!("Overriding default node with: {}", node);
        let mut config = core.wallet.config.write().await;
        config.default_node = node;
    }

    let (tx_sender, tx_receiver) = kanal::bounded(10);
    core.tx_sender = tx_sender;

    let core = Arc::new(core);

    info!("Starting background tasks");
    let balance_content = TextContent::new("Loading balance...");

    tokio::select! {
        _ = ui_task(core.clone(), balance_content.clone()).await => (),
        _ = update_utxos(core.clone()).await => (),
        _ = handle_transactions(tx_receiver.clone_async(), core.clone()).await  => (),
        _ = update_balance(core.clone(), balance_content).await => (),
    }

    info!("Application shutting down");
    Ok(())
}
