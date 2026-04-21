use crate::U256;
use serde::{Deserialize, Serialize};
use sha256::digest;
use std::fmt;

#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq, Hash)]
pub struct Hash(U256);

#[allow(unused)]
impl Hash {
    // hash anything that can be serde Serialized via ciborium
    pub fn hash<T: serde::Serialize>(data: &T) -> Self {
        let mut serialized: Vec<u8> = vec![];
        if let Err(e) = ciborium::into_writer(data, &mut serialized) {
            panic!(
                "Failed to serialize data: {:?}. \
                This should not happen",
                e
            );
        }
        Self::hash_bytes(&serialized)
    }

    pub fn hash_bytes(data: &[u8]) -> Self {
        let hash = digest(data);
        let hash_bytes = hex::decode(hash).expect("Failed to decode hex hash");
        let mut buf = [0u8; 32];
        buf.copy_from_slice(&hash_bytes);

        Hash(U256::from_big_endian(&buf))
    }

    pub fn from_hex(hex_str: &str) -> core::result::Result<Self, String> {
        let bytes = hex::decode(hex_str.trim()).map_err(|e| e.to_string())?;
        if bytes.len() != 32 {
            return Err("Invalid hash length".to_string());
        }
        let mut buf = [0u8; 32];
        buf.copy_from_slice(&bytes);
        Ok(Hash(U256::from_big_endian(&buf)))
    }
    // check if a hash matches a target
    pub fn matches_target(&self, target: U256) -> bool {
        self.0 <= target
    }
    // zero hash
    pub fn zero() -> Self {
        Hash(U256::zero())
    }

    pub fn as_bytes(&self) -> [u8; 32] {
        let mut buf = [0u8; 32];
        self.0.to_big_endian(&mut buf);
        buf
    }
}

impl fmt::Display for Hash {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        // Use 64 characters with zero padding to ensure consistent hex representation
        let mut buf = [0u8; 32];
        self.0.to_big_endian(&mut buf);
        write!(f, "{}", hex::encode(buf))
    }
}
