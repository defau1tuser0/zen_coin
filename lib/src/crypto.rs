use bip32::{DerivationPath, XPrv};
use bip39::{Language, Mnemonic};
use ecdsa::{
    signature::{Signer, Verifier},
    Signature as ECDSASignature, SigningKey, VerifyingKey,
};
use k256::Secp256k1;
use serde::{Deserialize, Serialize};
use spki::EncodePublicKey;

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

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct PublicKey(VerifyingKey<Secp256k1>);

impl PublicKey {
    pub fn to_pem_string(&self) -> String {
        self.0
            .to_public_key_pem(Default::default())
            .expect("failed to encode public key")
    }

    pub fn hash(&self) -> Hash {
        // Address = hash(public_key)
        // Single source of truth for address derivation
        Hash::hash_bytes(self.to_pem_string().as_bytes())
    }

    pub fn to_address(&self) -> String {
        self.hash().to_string()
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

// PublicKey still needs to be saveable for network/contacts, 
// but it uses PEM format (string).
impl Saveable for PublicKey {
    fn load<I: Read>(mut reader: I) -> IoResult<Self> {
        let mut buf = String::new();
        reader.read_to_string(&mut buf)?;
        let public_key = buf
            .parse()
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Failed to parse PublicKey"))?;
        Ok(PublicKey(public_key))
    }

    fn save<O: Write>(&self, mut writer: O) -> IoResult<()> {
        let s = self
            .0
            .to_public_key_pem(Default::default())
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Failed to serialize PublicKey"))?;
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
        let address = pub_key.to_address();

        println!("DERIVED_ADDRESS: {}", address);
        
        let expected_address = "b62924273c8d658a626eda838bf04c583a9ea3285a0e46280b732f066841acc7";
        assert_eq!(address, expected_address);
    }
}

