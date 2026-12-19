#![no_std]
//! Computes envelope addresses and deploys an envelope the first time it is opened.
//!
//! The address is derived from this factory and all of the terms, so it can be paid
//! before anything is deployed there. The factory computes the salt itself: constructor
//! arguments are not part of a contract address, and a factory that accepted a salt would
//! let anyone deploy their own terms at an address that was already paid.

use soroban_sdk::{
    contract, contractclient, contractimpl, contracttype, xdr::ToXdr, Address, BytesN,
    ContractExecutable, Env, Vec,
};

#[cfg(test)]
mod test;

/// The envelope functions the factory forwards to.
#[contractclient(name = "EnvelopeClient")]
pub trait EnvelopeInterface {
    fn claim(env: Env, token: Address, to: Address, key: u32, signature: BytesN<64>) -> i128;
    fn refund(env: Env, token: Address) -> i128;
}

#[contracttype]
enum DataKey {
    EnvelopeWasm,
}

#[contract]
pub struct Factory;

#[contractimpl]
impl Factory {
    /// Fixes the envelope code for the lifetime of this factory.
    pub fn __constructor(env: Env, envelope_wasm: BytesN<32>) {
        env.storage()
            .instance()
            .set(&DataKey::EnvelopeWasm, &envelope_wasm);
    }

    pub fn envelope_wasm(env: Env) -> BytesN<32> {
        envelope_wasm(&env)
    }

    /// The address to pay. `keys` must be sorted: a different order is a different address.
    pub fn address(env: Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64) -> Address {
        env.deployer()
            .with_current_contract(salt(&env, &keys, &refund, deadline))
            .deployed_address()
    }

    /// Deploys the envelope if needed and claims it in the same transaction.
    #[allow(clippy::too_many_arguments)]
    pub fn claim(
        env: Env,
        keys: Vec<BytesN<32>>,
        refund: Address,
        deadline: u64,
        token: Address,
        to: Address,
        key: u32,
        signature: BytesN<64>,
    ) -> i128 {
        open(&env, keys, refund, deadline).claim(&token, &to, &key, &signature)
    }

    /// Deploys the envelope if needed and refunds it in the same transaction.
    pub fn refund(
        env: Env,
        keys: Vec<BytesN<32>>,
        refund: Address,
        deadline: u64,
        token: Address,
    ) -> i128 {
        open(&env, keys, refund, deadline).refund(&token)
    }
}

fn open(env: &Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64) -> EnvelopeClient<'_> {
    let deployer = env
        .deployer()
        .with_current_contract(salt(env, &keys, &refund, deadline));
    let address = deployer.deployed_address();
    if address.executable().is_none() {
        let code = ContractExecutable::Wasm(envelope_wasm(env));
        deployer.deploy_contract(code, (keys, refund, deadline));
    }
    EnvelopeClient::new(env, &address)
}

fn salt(env: &Env, keys: &Vec<BytesN<32>>, refund: &Address, deadline: u64) -> BytesN<32> {
    let terms = (keys.clone(), refund.clone(), deadline);
    env.crypto().sha256(&terms.to_xdr(env)).to_bytes()
}

fn envelope_wasm(env: &Env) -> BytesN<32> {
    env.storage()
        .instance()
        .get(&DataKey::EnvelopeWasm)
        .unwrap()
}
