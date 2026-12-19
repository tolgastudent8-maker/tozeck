#![no_std]
//! Atilacak deneme: adresi hesaplayan ve ilk cekimde zarfi kuran fabrika.
use soroban_sdk::{contract, contractclient, contractimpl, symbol_short, xdr::ToXdr, Address, BytesN, Env, Vec};

#[contractclient(name = "EnvelopeClient")]
pub trait EnvelopeI {
    fn claim(env: Env, token: Address, to: Address, key: u32, sig: BytesN<64>) -> i128;
    fn refund(env: Env, token: Address) -> i128;
}
#[contract]
pub struct Factory;

fn salt(env: &Env, keys: &Vec<BytesN<32>>, refund: &Address, deadline: u64) -> BytesN<32> {
    env.crypto().sha256(&(keys.clone(), refund.clone(), deadline).to_xdr(env)).to_bytes()
}
fn open(env: &Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64) -> Address {
    let d = env.deployer().with_current_contract(salt(env, &keys, &refund, deadline));
    let a = d.deployed_address();
    if a.executable().is_none() {
        let h: BytesN<32> = env.storage().instance().get(&symbol_short!("wasm")).unwrap();
        d.deploy_v2(h, (keys, refund, deadline));
    }
    a
}
#[contractimpl]
impl Factory {
    pub fn __constructor(env: Env, wasm: BytesN<32>) {
        env.storage().instance().set(&symbol_short!("wasm"), &wasm);
    }
    pub fn address(env: Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64) -> Address {
        env.deployer().with_current_contract(salt(&env, &keys, &refund, deadline)).deployed_address()
    }
    pub fn claim(env: Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64, token: Address, to: Address, key: u32, sig: BytesN<64>) -> i128 {
        EnvelopeClient::new(&env, &open(&env, keys, refund, deadline)).claim(&token, &to, &key, &sig)
    }
    pub fn refund(env: Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64, token: Address) -> i128 {
        EnvelopeClient::new(&env, &open(&env, keys, refund, deadline)).refund(&token)
    }
}