use bip32::{DerivationPath, XPrv};
use bip39::{Language, Mnemonic};
use ecdsa::{
    signature::{Signer, Verifier},
    Signature as ECDSASignature, SigningKey, VerifyingKey,
};
use k256::elliptic_curve::sec1::ToEncodedPoint;
use k256::Secp256k1;
use serde::{Deserialize, Serialize};

use std::io::{Error as IoError, ErrorKind as IoErrorKind, Read, Result as IoResult, Write};

use crate::sha256::Hash;
use crate::util::Saveable;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Signature(ECDSASignature<Secp256k1>);

impl Signature {
    pub fn sign_output(output_hash: &Hash, private_key: &PrivateKey) -> Self {
        let signing_key = &private_key.0;
        let signature = signing_key.sign(&output_hash.as_bytes());
        Signature(signature)
    }

    pub fn verify(&self, output_hash: &Hash, public_key: &PublicKey) -> bool {
        public_key.0.verify(&output_hash.as_bytes(), &self.0).is_ok()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct PublicKey(VerifyingKey<Secp256k1>);

impl Serialize for PublicKey {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let encoded = self.0.to_encoded_point(true);
        serializer.serialize_bytes(encoded.as_bytes())
    }
}

impl<'de> Deserialize<'de> for PublicKey {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let bytes: Vec<u8> = serde::Deserialize::deserialize(deserializer)?;
        let verifying_key = VerifyingKey::from_sec1_bytes(&bytes)
            .map_err(|e| serde::de::Error::custom(format!("Invalid SEC1 PublicKey: {}", e)))?;
        Ok(PublicKey(verifying_key))
    }
}

impl PublicKey {
    pub fn hash(&self) -> Hash {
        // Address = hash(compressed_public_key_bytes)
        // Single source of truth for address derivation
        let encoded = self.0.to_encoded_point(true); // compressed pubkey
        Hash::hash_bytes(encoded.as_bytes())
    }

    pub fn to_address(&self) -> String {
        self.hash().to_string()
    }

    pub fn to_compressed_hex(&self) -> String {
        let encoded = self.0.to_encoded_point(true);
        hex::encode(encoded.as_bytes())
    }
}

#[derive(Debug, Clone)]
pub struct PrivateKey(pub SigningKey<Secp256k1>);

impl PrivateKey {
    pub fn from_bytes(bytes: &[u8]) -> IoResult<Self> {
        let key = SigningKey::from_slice(bytes)
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Invalid private key bytes"))?;
        Ok(PrivateKey(key))
    }

    pub fn public_key(&self) -> PublicKey {
        PublicKey(self.0.verifying_key().clone())
    }

    /// Derive a private key from a seed and BIP32 path.
    pub fn derive_from_seed(seed: &[u8; 64], path: &str) -> IoResult<Self> {
        let mut xprv = XPrv::new(seed)
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Failed to create XPrv from seed"))?;

        let derivation_path: DerivationPath = path
            .parse()
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Invalid derivation path"))?;

        for child in derivation_path {
            xprv = xprv.derive_child(child).map_err(|e| {
                IoError::new(
                    IoErrorKind::InvalidData,
                    format!("Failed to derive child key: {}", e),
                )
            })?;
        }

        Self::from_bytes(&xprv.private_key().to_bytes())
    }
}

/// Generate a new 12-word English mnemonic.
pub fn generate_mnemonic() -> String {
    let mut rng = rand::thread_rng();
    let mnemonic = Mnemonic::generate_in_with(&mut rng, Language::English, 12)
        .expect("failed to generate mnemonic");
    mnemonic.to_string()
}

/// Convert mnemonic phrase and optional passphrase to 64-byte seed.
pub fn mnemonic_to_seed(phrase: &str, passphrase: &str) -> IoResult<[u8; 64]> {
    let mnemonic = Mnemonic::parse_in(Language::English, phrase)
        .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Invalid mnemonic phrase"))?;
    let seed = mnemonic.to_seed(passphrase);
    let mut bytes = [0u8; 64];
    bytes.copy_from_slice(seed.as_ref());
    Ok(bytes)
}

// PublicKey still needs to be saveable for network/contacts.
// It uses compressed bytes (hex encoded).
impl Saveable for PublicKey {
    fn load<I: Read>(mut reader: I) -> IoResult<Self> {
        let mut buf = String::new();
        reader.read_to_string(&mut buf)?;
        let bytes = hex::decode(buf.trim())
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Failed to decode hex PublicKey"))?;
        let verifying_key = VerifyingKey::from_sec1_bytes(&bytes)
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Failed to parse SEC1 PublicKey"))?;
        Ok(PublicKey(verifying_key))
    }

    fn save<O: Write>(&self, mut writer: O) -> IoResult<()> {
        let encoded = self.0.to_encoded_point(true);
        let s = hex::encode(encoded.as_bytes());
        writer.write_all(s.as_bytes())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_deterministic_wallet() {
        let mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
        let seed = mnemonic_to_seed(mnemonic, "").unwrap();
        
        // Path: m/44'/42'/0'/0/0
        let path = "m/44'/42'/0'/0/0";
        let priv_key = PrivateKey::derive_from_seed(&seed, path).unwrap();
        let pub_key = priv_key.public_key();
        
        // First run
        let address1 = pub_key.to_address();
        
        // Second run (re-derive)
        let priv_key2 = PrivateKey::derive_from_seed(&seed, path).unwrap();
        let pub_key2 = priv_key2.public_key();
        let address2 = pub_key2.to_address();

        println!("DERIVED_ADDRESS: {}", address1);
        
        // Addresses must match exactly
        assert_eq!(address1, address2);
        
        // Verify it doesn't match the old broken PEM-based address
        let old_broken_address = "b62924273c8d658a626eda838bf04c583a9ea3285a0e46280b732f066841acc7";
        assert_ne!(address1, old_broken_address);
    }
}
