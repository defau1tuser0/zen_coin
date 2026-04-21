use super::{Transaction, TransactionOutput};
use crate::U256;
use crate::error::{Result, ZenError};
use crate::sha256::Hash;
use crate::util::MerkleRoot;
use crate::util::Saveable;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Error as IoError, ErrorKind as IoErrorKind, Read, Result as IoResult, Write};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Block {
    pub header: BlockHeader,
    pub transactions: Vec<Transaction>,
}

impl Block {
    pub fn new(header: BlockHeader, transactions: Vec<Transaction>) -> Self {
        Block {
            header: header,
            transactions: transactions,
        }
    }

    pub fn hash(&self) -> Hash {
        Hash::hash(self)
    }

    // Verify coinbase transaction
    pub fn verify_coinbase_transaction(
        &self,
        predicted_block_height: u64,
        utxos: &HashMap<Hash, (bool, TransactionOutput)>,
    ) -> Result<()> {
        // coinbase tx is the first transaction in the block
        let coinbase_transaction = &self.transactions[0];
        if coinbase_transaction.inputs.len() != 0 {
            println!("Coinbase error: inputs.len() is {}, expected 0", coinbase_transaction.inputs.len());
            return Err(ZenError::InvalidTransaction);
        }
        if coinbase_transaction.outputs.len() == 0 {
            println!("Coinbase error: outputs.len() is 0, expected > 0");
            return Err(ZenError::InvalidTransaction);
        }
        let miner_fees = self.calculate_miner_fees(utxos)?;
        let halvings = predicted_block_height / crate::HALVING_INTERVAL;
        let block_reward = if halvings >= 64 {
            0
        } else {
            (crate::INITIAL_REWARD * 10u64.pow(8)) >> halvings
        };
        let total_coinbase_outputs: u64 = coinbase_transaction
            .outputs
            .iter()
            .map(|output| output.value)
            .sum();
        if total_coinbase_outputs != block_reward + miner_fees {
            println!("Coinbase error: total_outputs ({}) != reward ({}) + fees ({})", total_coinbase_outputs, block_reward, miner_fees);
            return Err(ZenError::InvalidTransaction);
        }
        Ok(())
    }

    pub fn verify_transactions(
        &self,
        predicted_block_height: u64,
        utxos: &HashMap<Hash, (bool, TransactionOutput)>,
    ) -> Result<()> {
        let mut inputs: HashMap<Hash, TransactionOutput> = HashMap::new();
        // reject completely empty blocks
        if self.transactions.is_empty() {
            println!("Block error: transactions list is empty");
            return Err(ZenError::InvalidTransaction);
        }
        // verify coinbase transaction
        self.verify_coinbase_transaction(predicted_block_height, utxos)?;
        // Delete the ampersand before &self.transactions
        for (i, transaction) in self.transactions.iter().enumerate().skip(1) {
            let mut input_value = 0;
            let mut output_value = 0;
            for input in &transaction.inputs {
                let prev_output = utxos
                    .get(&input.prev_transaction_output_hash)
                    .map(|(_, output)| output);
                if prev_output.is_none() {
                    println!("Tx {} error: input {} not found in UTXO set", i, input.prev_transaction_output_hash);
                    return Err(ZenError::InvalidTransaction);
                }
                let prev_output = prev_output.unwrap();
                // prevent same-block double-spending
                if inputs.contains_key(&input.prev_transaction_output_hash) {
                    println!("Tx {} error: double-spend detected for input {}", i, input.prev_transaction_output_hash);
                    return Err(ZenError::InvalidTransaction);
                }
                if input.public_key.hash() != prev_output.pubkey_hash {
                    println!("Tx {} error: pubkey hash mismatch for input {}", i, input.prev_transaction_output_hash);
                    println!("  Input Pubkey (compressed): {}", input.public_key.to_compressed_hex());
                    println!("  Computed Hash: {}", input.public_key.hash());
                    println!("  Expected Hash (UTXO): {}", prev_output.pubkey_hash);
                    return Err(ZenError::InvalidTransaction);
                }
                if !input
                    .signature
                    .verify(&input.prev_transaction_output_hash, &input.public_key)
                {
                    println!("Tx {} error: signature verification failed for input {}", i, input.prev_transaction_output_hash);
                    return Err(ZenError::InvalidSignature);
                }
                input_value += prev_output.value;
                inputs.insert(input.prev_transaction_output_hash, prev_output.clone());
            }
            for output in &transaction.outputs {
                output_value += output.value;
            }
            // It is fine for output value to be less than input value
            // as the difference is the fee for the miner
            if input_value < output_value {
                println!("Tx {} error: input_value ({}) < output_value ({})", i, input_value, output_value);
                return Err(ZenError::InvalidTransaction);
            }
        }
        Ok(())
    }

    pub fn calculate_miner_fees(
        &self,
        utxos: &HashMap<Hash, (bool, TransactionOutput)>,
    ) -> Result<u64> {
        let mut inputs: HashMap<Hash, TransactionOutput> = HashMap::new();
        let mut outputs: HashMap<Hash, TransactionOutput> = HashMap::new();
        // Check every transaction after coinbase
        for transaction in self.transactions.iter().skip(1) {
            for input in &transaction.inputs {
                // inputs do not contain
                // the values of the outputs
                // so we need to match inputs
                // to outputs
                let prev_output = utxos
                    .get(&input.prev_transaction_output_hash)
                    .map(|(_, output)| output);
                if prev_output.is_none() {
                    return Err(ZenError::InvalidTransaction);
                }
                let prev_output = prev_output.unwrap();
                if inputs.contains_key(&input.prev_transaction_output_hash) {
                    return Err(ZenError::InvalidTransaction);
                }
                inputs.insert(input.prev_transaction_output_hash, prev_output.clone());
            }
            for output in &transaction.outputs {
                if outputs.contains_key(&output.hash()) {
                    return Err(ZenError::InvalidTransaction);
                }
                outputs.insert(output.hash(), output.clone());
            }
        }
        let input_value: u64 = inputs.values().map(|output| output.value).sum();
        let output_value: u64 = outputs.values().map(|output| output.value).sum();
        Ok(input_value - output_value)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BlockHeader {
    pub timestamp: DateTime<Utc>,
    pub nonce: u64,
    pub prev_block_hash: Hash,
    pub merkle_root: MerkleRoot,
    pub target: U256,
}

impl BlockHeader {
    pub fn new(
        timestamp: DateTime<Utc>,
        nonce: u64,
        prev_block_hash: Hash,
        merkle_root: MerkleRoot,
        target: U256,
    ) -> Self {
        BlockHeader {
            timestamp,
            nonce,
            prev_block_hash,
            merkle_root,
            target,
        }
    }

    pub fn hash(&self) -> Hash {
        Hash::hash(self)
    }

    pub fn mine(&mut self, steps: usize) -> bool {
        // if the block already matches target, return early
        if self.hash().matches_target(self.target) {
            return true;
        }
        for _ in 0..steps {
            if let Some(new_nonce) = self.nonce.checked_add(1) {
                self.nonce = new_nonce;
            } else {
                self.nonce = 0;
                self.timestamp = Utc::now()
            }
            if self.hash().matches_target(self.target) {
                return true;
            }
        }
        false
    }
}

// save and load expecting CBOR from ciborium as format
impl Saveable for Block {
    fn load<I: Read>(reader: I) -> IoResult<Self> {
        ciborium::de::from_reader(reader)
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Failed to deserialize Block"))
    }
    fn save<O: Write>(&self, writer: O) -> IoResult<()> {
        ciborium::ser::into_writer(self, writer)
            .map_err(|_| IoError::new(IoErrorKind::InvalidData, "Failed to serialize Block"))
    }
}
