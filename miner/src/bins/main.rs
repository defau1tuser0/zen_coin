/// offline miner
use std::env;
use std::process::exit;
use zen_coin_lib::types::Block;
use zen_coin_lib::util::Saveable;

fn main() {
    // parse block path and steps count from the
    // first and second argument respectively
    let (path, steps) = if let (Some(arg), Some(arg2)) = (env::args().nth(1), env::args().nth(2)) {
        (arg, arg2)
    } else {
        eprintln!("Usage: miner <block_file> <steps>");
        exit(1);
    };

    // parse steps count
    let steps: usize = if let Ok(s @ 1..=usize::MAX) = steps.parse() {
        s
    } else {
        eprintln!("<steps> should be a positive integer");
        exit(1);
    };

    // load block from file
    let og_block = Block::load_from_file(path).expect("Failed to load block");
    let mut block = og_block.clone();

    while !block.header.mine(steps) {
        println!("mining...");
    }

    // print original block and its hash
    println!("original: {:#?}", og_block);
    println!("hash: {}", og_block.header.hash());
    // print mined block and its hash
    println!("final: {:#?}", block);
    println!("hash: {}", block.header.hash());
}
