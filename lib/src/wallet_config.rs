use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use directories::ProjectDirs;
use crate::sha256::Hash;
use crate::crypto::generate_mnemonic;
use std::io;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Recipient {
    pub name: String,
    pub address: String,
}

impl Recipient {
    pub fn load_hash(&self) -> Result<Hash, String> {
        Hash::from_hex(&self.address)
            .map_err(|e| format!("Invalid address for recipient {}: {}", self.name, e))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum FeeType {
    Fixed,
    Percent,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FeeConfig {
    pub fee_type: FeeType,
    pub value: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WalletConfig {
    pub mnemonic: Option<String>,
    #[serde(default)]
    pub receive_index: u32,
    #[serde(default)]
    pub change_index: u32,
    #[serde(default)]
    pub contacts: Vec<Recipient>,
    pub default_node: String,
    pub fee_config: FeeConfig,
}

impl Default for WalletConfig {
    fn default() -> Self {
        Self {
            mnemonic: Some(generate_mnemonic()),
            receive_index: 0,
            change_index: 0,
            contacts: vec![],
            default_node: "127.0.0.1:9000".to_string(),
            fee_config: FeeConfig {
                fee_type: FeeType::Fixed,
                value: 0.0,
            },
        }
    }
}

impl WalletConfig {
    pub fn get_path_for_profile(profile: &str) -> io::Result<PathBuf> {
        ProjectDirs::from("com", "defau1tuser0", "zen-coin")
            .map(|proj_dirs| proj_dirs.config_dir().join("wallets").join(format!("{}.toml", profile)))
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Could not determine config directory"))
    }

    pub fn list_profiles() -> io::Result<Vec<String>> {
        let wallets_dir = ProjectDirs::from("com", "defau1tuser0", "zen-coin")
            .map(|proj_dirs| proj_dirs.config_dir().join("wallets"))
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Could not determine config directory"))?;

        if !wallets_dir.exists() {
            return Ok(vec![]);
        }

        let mut profiles = Vec::new();
        for entry in fs::read_dir(wallets_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().map_or(false, |ext| ext == "toml") {
                if let Some(name) = path.file_stem().and_then(|s| s.to_str()) {
                    profiles.push(name.to_string());
                }
            }
        }
        Ok(profiles)
    }

    pub(crate) fn load(path: &Path) -> anyhow::Result<Self> {
        let content = fs::read_to_string(path)?;
        let config: Self = toml::from_str(&content)?;
        Ok(config)
    }

    pub(crate) fn save(&self, path: &Path) -> anyhow::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let content = toml::to_string_pretty(self)?;
        fs::write(path, content)?;
        Ok(())
    }
}
