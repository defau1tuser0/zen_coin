use anyhow::Result;

use std::panic;
use std::path::PathBuf;

use tracing::*;
use tracing_appender::rolling::{RollingFileAppender, Rotation};
use tracing_subscriber::{EnvFilter, fmt, prelude::*};

use crate::core::Core;

/// Initialize tracing to save logs into the logs/ folder
pub fn setup_tracing() -> Result<()> {
    let file_appender = RollingFileAppender::new(Rotation::DAILY, "logs", "wallet.log");

    tracing_subscriber::registry()
        .with(fmt::layer().with_writer(file_appender))
        .with(EnvFilter::from_default_env().add_directive(tracing::Level::TRACE.into()))
        .init();

    Ok(())
}

/// Make sure tracing is able to log panics ocurring in the wallet
pub fn setup_panic_hook() {
    panic::set_hook(Box::new(|panic_info| {
        let backtrace = std::backtrace::Backtrace::force_capture();
        error!("Application panicked!");
        error!("Panic info: {:?}", panic_info);
        error!("Backtrace: {:?}", backtrace);
    }));
}

/// Convert satoshis to a zen string
pub fn z_to_zen(z: u64) -> String {
    let zen = z as f64 / 100_000_000.0;
    format!("{} Zen", zen)
}

/// Make it big lmao
pub fn big_mode_zen(core: &Core) -> String {
    text_to_ascii_art::to_art(z_to_zen(core.get_balance_blocking()), "standard", 0, 0, 0).unwrap()
}

/// Async version for background tasks
pub async fn big_mode_zen_async(core: &Core) -> String {
    text_to_ascii_art::to_art(z_to_zen(core.get_balance_async().await), "standard", 0, 0, 0).unwrap()
}
