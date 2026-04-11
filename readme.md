Zen Coin is a Decentralized Peer-to-Peer Cryptocurrency. It's in a way a Basic demmy version of Bitcoin with less features. I'm making it as a Final year project.

\*\* Getting Started

\*\*\* Installing Rust

To run this project, you'll need to install Rust. We recommend using Rustup, the official Rust installer.

\*\*\*\* On Linux or macOS:

Open a terminal and run:

#+BEGIN_SRC sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
#+END_SRC

Follow the on-screen instructions to complete the installation.

\*\*\*\* On Windows:

1. Download the Rustup installer from [[https://rustup.rs/][rustup.rs]].
2. Run the installer and follow the on-screen instructions.

After installation, restart your terminal or command prompt.

\*\*\* Compiling and Running the Project

1. Clone this repository:
   #+BEGIN_SRC sh
   git clone https://github.com/defau1tuser0/zen_coin
   cd zen_coin
   #+END_SRC

2. Compile the project:
   #+BEGIN_SRC sh
   cargo build --release
   #+END_SRC

3. Run the node:
   #+BEGIN_SRC sh
   cargo run --release --bin node -- [OPTIONS] [INITIAL_NODES...]
   #+END_SRC

   Options:
   - =--port <PORT>=: Set the port number (default: 9000)
   - =--blockchain-file <FILE>=: Set the blockchain file location (default: "./blockchain.cbor")

   Example:
   #+BEGIN_SRC sh
   cargo run --release --bin node -- --port 9000 --blockchain-file ./my_blockchain.cbor 127.0.0.1:9001 127.0.0.1:9002
   #+END_SRC

4. Generate keys:
   #+BEGIN_SRC sh
   cargo run --bin key_gen <KEY_ADDRESS>
   #+END_SRC

   Example:
   #+BEGIN_SRC sh
   cargo run --bin key_gen keys/alice
   #+END_SRC

5. Run the miner:
   #+BEGIN_SRC sh
   cargo run --release --bin miner -- --address <NODE_ADDRESS> --public-key-file <PUBLIC_KEY_FILE>
   #+END_SRC

   Example:
   #+BEGIN_SRC sh
   cargo run --release --bin miner -- --address 127.0.0.1:9000 --public-key-file keys/alice.pub.pem
   #+END_SRC

6. Run the wallet:
   #+BEGIN_SRC sh
   cargo run --release --bin wallet -- [OPTIONS]
   #+END_SRC

   Options:
   - =-c, --config <FILE>=: Set the wallet config file (default: "wallet_config.toml")
   - =-n, --node <ADDRESS>=: Set the node address

   Example:
   #+BEGIN_SRC sh
   cargo run --release --bin wallet -- --config alice_wallet_config.toml --node 127.0.0.1:9000
   #+END_SRC
