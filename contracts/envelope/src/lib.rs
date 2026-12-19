#![no_std]
//! Atilacak deneme: SSH anahtarina yazilmis zarf.
use sha2::{Digest, Sha512};
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, panic_with_error, token, Address, Bytes, BytesN, Env, Vec};

#[contracttype]
pub enum K { Keys, Refund, Deadline }

#[contracterror]
#[derive(Copy, Clone)]
pub enum E { Expired = 1, NotExpired = 2, BadKey = 3, Empty = 4 }

#[contract]
pub struct Envelope;

fn put(b: &mut [u8], n: &mut usize, s: &[u8]) {
    b[*n..*n + 4].copy_from_slice(&(s.len() as u32).to_be_bytes());
    *n += 4;
    b[*n..*n + s.len()].copy_from_slice(s);
    *n += s.len();
}
fn addr(h: &mut Sha512, label: &[u8], a: &Address) {
    let mut t = [0u8; 56];
    a.to_string().copy_into_slice(&mut t);
    h.update(label);
    h.update(t);
    h.update(b"\n");
}

#[contractimpl]
impl Envelope {
    pub fn __constructor(env: Env, keys: Vec<BytesN<32>>, refund: Address, deadline: u64) {
        let s = env.storage().instance();
        s.set(&K::Keys, &keys);
        s.set(&K::Refund, &refund);
        s.set(&K::Deadline, &deadline);
    }
    pub fn claim(env: Env, token: Address, to: Address, key: u32, sig: BytesN<64>) -> i128 {
        let s = env.storage().instance();
        if env.ledger().timestamp() >= s.get::<_, u64>(&K::Deadline).unwrap() {
            panic_with_error!(&env, E::Expired);
        }
        let keys: Vec<BytesN<32>> = s.get(&K::Keys).unwrap();
        let pk = match keys.get(key) { Some(k) => k, None => panic_with_error!(&env, E::BadKey) };
        let mut h = Sha512::new();
        h.update(b"dotssh-v1\nnetwork:");
        for b in env.ledger().network_id().to_array() {
            let x = b"0123456789abcdef";
            h.update([x[(b >> 4) as usize], x[(b & 15) as usize]]);
        }
        h.update(b"\n");
        addr(&mut h, b"envelope:", &env.current_contract_address());
        addr(&mut h, b"token:", &token);
        addr(&mut h, b"to:", &to);
        let d = h.finalize();
        let mut m = [0u8; 128];
        m[..6].copy_from_slice(b"SSHSIG");
        let mut n = 6;
        put(&mut m, &mut n, b"dotssh");
        put(&mut m, &mut n, b"");
        put(&mut m, &mut n, b"sha512");
        put(&mut m, &mut n, &d);
        env.crypto().ed25519_verify(&pk, &Bytes::from_slice(&env, &m[..n]), &sig);
        sweep(&env, &token, &to)
    }
    /// Herkes cagirabilir; para yalniz iade adresine gider.
    pub fn refund(env: Env, token: Address) -> i128 {
        let s = env.storage().instance();
        if env.ledger().timestamp() < s.get::<_, u64>(&K::Deadline).unwrap() {
            panic_with_error!(&env, E::NotExpired);
        }
        let to: Address = s.get(&K::Refund).unwrap();
        sweep(&env, &token, &to)
    }
}
fn sweep(env: &Env, token: &Address, to: &Address) -> i128 {
    let t = token::Client::new(env, token);
    let me = env.current_contract_address();
    let a = t.balance(&me);
    if a <= 0 { panic_with_error!(env, E::Empty); }
    t.transfer(&me, to, &a);
    a
}