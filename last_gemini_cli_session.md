# Gemini CLI Session Log - 20 April 2026

## Objective
Fix node stability, transaction rejections (pubkey hash mismatches), and miner crashes. Standardize wallet identity and configuration management.

## Technical Challenges Identified
1.  **Borrow Checker Error**: `Blockchain::add_transaction_to_mempool` (renamed/found as `process_transaction` logic) had a borrow conflict when sorting the mempool by fees.
2.  **UTXO Desynchronization**: The `add_block` function failed to update the UTXO set after adding a block, causing the node to reject subsequent valid transactions and blocks.
3.  **Unstable Wallet Identity**: Address derivation was non-deterministic due to inconsistent byte representations and PEM-based hashing.
4.  **Configuration Fragmentation**: Wallet configs were spread across arbitrary file paths, leading to state divergence between the TUI, GUI, and Node.
5.  **Serialization Mismatch**: `PublicKey` serialization was inconsistent with the compressed format used for hashing, causing "pubkey hash mismatch" errors at the node.

## Actions & Fixes

### 1. Core Logic Fixes
*   **Borrow Checker**: Refactored `calculate_tx_fee` to be a static method taking a UTXO map, resolving the immutable/mutable borrow conflict during mempool sorting.
*   **Incremental UTXOs**: Updated `add_block` to incrementally update the UTXO set (remove spent, add new), clean the mempool of now-invalid transactions, and re-mark UTXOs correctly.
*   **Safe Rewards**: Refactored block reward verification to use bitwise shifts (`>>`) instead of power functions, preventing potential overflows.

### 2. Architectural Refactor (Profiles & Identity)
*   **Standardized Derivation**: Implemented `PublicKey::hash()` using the hash of compressed SEC1 bytes. Removed all PEM string-based derivation.
*   **Canonical Serialization**: Implemented custom `Serialize`/`Deserialize` for `PublicKey` to enforce the compressed SEC1 format across the network and persistence layers.
*   **Profile-Based Config**:
    *   Replaced `--config <path>` with `--profile <name>`.
    *   Enforced storage in `AppData/zen-coin/wallets/{profile}.toml`.
    *   Unified all loading/saving logic in the `Wallet` library.
    *   Updated TUI, GUI, and Miner to use the new profile system.

### 3. State Reset & Clean Build
*   Deleted outdated `my_blockchain.cbor`.
*   Reset all wallet profiles to purge incompatible addresses.
*   Performed `cargo clean` and `cargo build` to ensure environment integrity.

## Verification Results
1.  **Mining Success**: Miner successfully derived Alice's address from her profile and mined multiple blocks accepted by the node.
2.  **Transaction Integrity**:
    *   **First Transaction**: 10 Zen transfer from Alice to Bob successful.
    *   **Second Transaction**: 10 Zen transfer from Alice to Bob successful.
3.  **Final Balances**:
    *   **Alice**: 6880 Zen (Rewards + Change)
    *   **Bob**: 20 Zen (Received)
4.  **Stability**: Zero "pubkey hash mismatch" errors or node closures observed after the final architectural fixes.

## Artifacts Preserved
*   `lib/src/bin/setup_test_wallets.rs`: Idempotent profile setup.
*   `lib/src/bin/test_tx.rs`: Zen-based transaction testing.
*   `lib/src/bin/verify_balances.rs`: Multi-profile balance verification.
*   `lib/src/bin/inspect_alice.rs`: UTXO and address inspection.
*   `lib/src/bin/reset_wallets.rs`: Clean profile reset utility.
*   `lib/src/bin/print_alice_address.rs`: Address derivation check.

**Session Status: RESOLVED**
