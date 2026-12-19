#![no_std]
//! Money addressed to a set of SSH ed25519 keys.
//!
//! Until the deadline, any of the keys can send the whole balance to an address of its
//! choice by signing a short text with `ssh-keygen -Y sign`. From the deadline on, anyone
//! can trigger the refund, and the money can only go to the refund address.
//!
//! There is no admin, no fee, no pause and no upgrade.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, Env, Vec,
};

mod message;
#[cfg(test)]
mod test;

#[contracttype]
#[derive(Clone)]
pub struct Terms {
    pub keys: Vec<BytesN<32>>,
    pub refund: Address,
    pub deadline: u64,
}

#[contracttype]
enum DataKey {
    Terms,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// Claiming stopped at the deadline.
    Expired = 1,
    /// Refunds start at the deadline.
    NotExpired = 2,
    /// There is no key at this index.
    UnknownKey = 3,
    /// The envelope holds none of this token.
    Empty = 4,
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub to: Address,
    pub token: Address,
    pub amount: i128,
    pub key: u32,
}

#[contractevent]
pub struct Refunded {
    #[topic]
    pub to: Address,
    pub token: Address,
    pub amount: i128,
}

#[contract]
pub struct Envelope;

#[contractimpl]
impl Envelope {
    /// Never rejects the terms. An envelope is deployed after it was paid, so refusing an
    /// empty key list or a past deadline here would lock the money for good. Senders are
    /// expected to validate the terms before they pay.
    pub fn __constructor(env: Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64) {
        let terms = Terms {
            keys,
            refund,
            deadline,
        };
        env.storage().instance().set(&DataKey::Terms, &terms);
    }

    pub fn terms(env: Env) -> Terms {
        terms(&env)
    }

    /// Sends the whole balance to `to`. `signature` must be made by `keys[key]` over the
    /// text that names this network, this envelope, `token` and `to`.
    ///
    /// A signature is bound to its destination, not used up: if more money arrives before
    /// the deadline, the same signature sends that money to the same `to`.
    pub fn claim(env: Env, token: Address, to: Address, key: u32, signature: BytesN<64>) -> i128 {
        let terms = terms(&env);
        if env.ledger().timestamp() >= terms.deadline {
            panic_with_error!(&env, Error::Expired);
        }
        let Some(public_key) = terms.keys.get(key) else {
            panic_with_error!(&env, Error::UnknownKey);
        };
        let signed = message::signed_bytes(&env, &token, &to);
        env.crypto()
            .ed25519_verify(&public_key, &signed, &signature);

        let amount = send_all(&env, &token, &to);
        Claimed {
            to,
            token,
            amount,
            key,
        }
        .publish(&env);
        amount
    }

    /// Sends the whole balance to the refund address. Anyone can call it.
    pub fn refund(env: Env, token: Address) -> i128 {
        let terms = terms(&env);
        if env.ledger().timestamp() < terms.deadline {
            panic_with_error!(&env, Error::NotExpired);
        }
        let amount = send_all(&env, &token, &terms.refund);
        Refunded {
            to: terms.refund,
            token,
            amount,
        }
        .publish(&env);
        amount
    }
}

fn terms(env: &Env) -> Terms {
    env.storage().instance().get(&DataKey::Terms).unwrap()
}

fn send_all(env: &Env, token: &Address, to: &Address) -> i128 {
    let token = token::Client::new(env, token);
    let envelope = env.current_contract_address();
    let amount = token.balance(&envelope);
    if amount <= 0 {
        panic_with_error!(env, Error::Empty);
    }
    token.transfer(&envelope, to, &amount);
    amount
}
