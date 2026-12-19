//! These tests run the compiled envelope: run `stellar contract build` first.
extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256, Sha512};
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, String, Vec,
};
use std::{format, fs, path::PathBuf, println, string::String as StdString};

use crate::{EnvelopeClient, Factory, FactoryClient};

const NAME: &str = include_str!("../../../brand/name.txt");
const ENVELOPE_WASM: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/envelope.wasm");
const DEADLINE: u64 = 1_800_000_000;
const AMOUNT: i128 = 50_000_000;

fn text(address: &Address) -> StdString {
    let mut out = [0u8; 56];
    address.to_string().copy_into_slice(&mut out);
    StdString::from_utf8(out.into()).unwrap()
}

struct Setup {
    env: Env,
    factory: FactoryClient<'static>,
    token: TokenClient<'static>,
    mint: StellarAssetClient<'static>,
    signers: std::vec::Vec<SigningKey>,
    keys: Vec<BytesN<32>>,
    refund: Address,
    envelope: Address,
}

impl Setup {
    /// A paid envelope that is not deployed yet.
    fn new(key_count: usize) -> Self {
        let env = Env::default();
        env.ledger().with_mut(|l| {
            l.network_id = [7; 32];
            l.timestamp = DEADLINE - 1000;
        });
        let wasm = env.deployer().upload_contract_wasm(ENVELOPE_WASM);
        let factory = FactoryClient::new(&env, &env.register(Factory, (wasm,)));
        let mut signers: std::vec::Vec<_> = (0..key_count)
            .map(|i| SigningKey::from_bytes(&[i as u8 + 1; 32]))
            .collect();
        signers.sort_by_key(|k| k.verifying_key().to_bytes());
        let mut keys = Vec::new(&env);
        for k in &signers {
            keys.push_back(BytesN::from_array(&env, k.verifying_key().as_bytes()));
        }
        let refund = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let envelope = factory.address(&keys, &refund, &DEADLINE);
        let s = Setup {
            token: TokenClient::new(&env, &sac.address()),
            mint: StellarAssetClient::new(&env, &sac.address()),
            factory,
            signers,
            keys,
            refund,
            envelope,
            env,
        };
        s.pay();
        s
    }

    fn pay(&self) {
        self.mint.mock_all_auths().mint(&self.envelope, &AMOUNT);
    }

    fn sign(&self, index: usize, token: &Address, to: &Address) -> BytesN<64> {
        let body = format!(
            "{NAME}-v1\nnetwork:{}\nenvelope:{}\ntoken:{}\nto:{}\n",
            "07".repeat(32),
            text(&self.envelope),
            text(token),
            text(to)
        );
        let digest = Sha512::digest(body.as_bytes());
        let mut blob = std::vec::Vec::from(*b"SSHSIG");
        for part in [NAME.as_bytes(), b"", b"sha512", &digest] {
            blob.extend((part.len() as u32).to_be_bytes());
            blob.extend(part);
        }
        BytesN::from_array(&self.env, &self.signers[index].sign(&blob).to_bytes())
    }

    fn claim(&self, index: usize, token: &Address, to: &Address) -> bool {
        let sig = self.sign(index, token, to);
        self.factory
            .try_claim(
                &self.keys,
                &self.refund,
                &DEADLINE,
                token,
                to,
                &(index as u32),
                &sig,
            )
            .is_ok()
    }

    fn refund(&self, token: &Address) -> bool {
        self.factory
            .try_refund(&self.keys, &self.refund, &DEADLINE, token)
            .is_ok()
    }

    fn at(&self, timestamp: u64) {
        self.env.ledger().with_mut(|l| l.timestamp = timestamp);
    }

    fn deployed(&self) -> bool {
        self.envelope.executable().is_some()
    }
}

#[test]
fn pay_first_then_deploy_and_claim_in_one_call() {
    let s = Setup::new(2);
    let to = Address::generate(&s.env);
    assert!(!s.deployed());
    assert!(s.claim(1, &s.token.address, &to));
    assert!(s.deployed());
    assert_eq!(s.token.balance(&to), AMOUNT);
}

#[test]
fn pay_first_then_deploy_and_refund_in_one_call() {
    let s = Setup::new(1);
    assert!(!s.refund(&s.token.address));
    assert!(!s.deployed());
    s.at(DEADLINE);
    assert!(s.refund(&s.token.address));
    assert_eq!(s.token.balance(&s.refund), AMOUNT);
}

#[test]
fn every_term_changes_the_address() {
    let s = Setup::new(2);
    let mut swapped = Vec::new(&s.env);
    swapped.push_back(s.keys.get(1).unwrap());
    swapped.push_back(s.keys.get(0).unwrap());
    let other = Address::generate(&s.env);
    let all = [
        s.envelope.clone(),
        s.factory.address(&swapped, &s.refund, &DEADLINE),
        s.factory.address(&s.keys, &other, &DEADLINE),
        s.factory.address(&s.keys, &s.refund, &(DEADLINE + 1)),
        s.factory.address(&s.keys.slice(0..1), &s.refund, &DEADLINE),
    ];
    for (i, a) in all.iter().enumerate() {
        assert!(all[i + 1..].iter().all(|b| a != b));
    }
}

#[test]
fn changed_terms_cannot_reach_the_money() {
    let s = Setup::new(1);
    let thief = Address::generate(&s.env);
    s.at(DEADLINE);
    assert!(s
        .factory
        .try_refund(&s.keys, &thief, &DEADLINE, &s.token.address)
        .is_err());
    assert_eq!(s.token.balance(&s.envelope), AMOUNT);
}

#[test]
fn early_deployment_by_someone_else_changes_nothing() {
    // After the deadline anyone can deploy the envelope by refunding a worthless token.
    let s = Setup::new(1);
    let junk = s.env.register(JunkToken, ());
    s.at(DEADLINE);
    assert!(s.refund(&junk));
    assert!(s.deployed());
    assert_eq!(s.token.balance(&s.envelope), AMOUNT);
    assert_eq!(s.factory.address(&s.keys, &s.refund, &DEADLINE), s.envelope);
    assert!(s.refund(&s.token.address));
    assert_eq!(s.token.balance(&s.refund), AMOUNT);
}

#[test]
fn envelope_keeps_working_after_the_first_claim() {
    let s = Setup::new(1);
    let to = Address::generate(&s.env);
    assert!(s.claim(0, &s.token.address, &to));
    s.pay();
    assert!(s.claim(0, &s.token.address, &to));
    s.pay();
    s.at(DEADLINE);
    assert!(s.refund(&s.token.address));
    assert_eq!(s.token.balance(&to), 2 * AMOUNT);
    assert_eq!(s.token.balance(&s.refund), AMOUNT);
}

#[test]
fn hostile_token_cannot_touch_the_real_balance() {
    let s = Setup::new(1);
    let to = Address::generate(&s.env);
    let hostile = s.env.register(ReentrantToken, ());
    s.env.as_contract(&hostile, || {
        s.env.storage().instance().set(&0u32, &s.token.address);
    });
    // Opening the hostile token makes it call back for the real one.
    assert!(!s.claim(0, &hostile, &to));
    s.at(DEADLINE);
    assert!(!s.refund(&hostile));
    assert_eq!(s.token.balance(&s.envelope), AMOUNT);
    assert_eq!(s.token.balance(&to), 0);
    assert!(s.refund(&s.token.address));
}

#[test]
fn archived_entries_are_restored() {
    // The SDK emulates the automatic restoration that the network does since protocol 23.
    for claimed_before in [false, true] {
        let s = Setup::new(1);
        let to = Address::generate(&s.env);
        if claimed_before {
            assert!(s.claim(0, &s.token.address, &to));
            s.pay();
        }
        s.env
            .ledger()
            .with_mut(|l| l.sequence_number += l.max_entry_ttl + 1);
        s.at(DEADLINE);
        assert!(s.refund(&s.token.address));
        assert_eq!(s.token.balance(&s.refund), AMOUNT);
    }
}

#[test]
fn fifty_keys_fit_network_limits() {
    for count in [1, 10, 50] {
        let s = Setup::new(count);
        let to = Address::generate(&s.env);
        assert!(s.claim(count - 1, &s.token.address, &to));
        let r = s.env.cost_estimate().resources();
        println!(
            "{count} keys: {} instructions, {} bytes written",
            r.instructions, r.write_bytes
        );
        assert!(r.instructions < 100_000_000);
        assert_eq!(s.token.balance(&to), AMOUNT);
    }
}

/// Real `ssh-keygen` signatures. The recorded ones live in `testdata/sshsig`; CI adds
/// fresh ones from Linux, macOS and Windows through `SSHSIG_FIXTURES`.
#[test]
fn real_ssh_keygen_signatures_open_the_envelope() {
    let recorded = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/sshsig");
    let fresh = std::env::var_os("SSHSIG_FIXTURES").map(PathBuf::from);
    for dir in [Some(recorded), fresh].into_iter().flatten() {
        let mut checked = 0;
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|e| e == "json") {
                check_fixture(&fs::read_to_string(&path).unwrap());
                println!("ok: {}", path.file_name().unwrap().to_string_lossy());
                checked += 1;
            }
        }
        assert!(checked > 0, "no signatures in {}", dir.display());
    }
}

fn check_fixture(json: &str) {
    let f: serde_json::Value = serde_json::from_str(json).unwrap();
    let field = |name: &str| f[name].as_str().unwrap();
    let env = Env::default();
    let network: [u8; 32] = Sha256::digest(field("networkPassphrase")).into();
    env.ledger().with_mut(|l| {
        l.network_id = network;
        l.timestamp = DEADLINE - 1000;
    });
    let address = |name: &str| Address::from_string(&String::from_str(&env, field(name)));
    let (token, to, refund) = (address("token"), address("to"), address("refund"));
    let deadline: u64 = field("deadline").parse().unwrap();
    let mut keys: Vec<BytesN<32>> = Vec::new(&env);
    for k in f["keys"].as_array().unwrap() {
        let raw: [u8; 32] = hex::decode(k.as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap();
        keys.push_back(BytesN::from_array(&env, &raw));
    }
    let raw: [u8; 64] = hex::decode(field("signature")).unwrap().try_into().unwrap();
    let signature = BytesN::from_array(&env, &raw);

    let wasm = env.deployer().upload_contract_wasm(ENVELOPE_WASM);
    let factory = env.register_at(&address("factory"), Factory, (wasm,));
    let factory = FactoryClient::new(&env, &factory);
    env.register_at(&token, JunkToken, ());

    // Same address and same text as the JavaScript side computed.
    let envelope = factory.address(&keys, &refund, &deadline);
    assert_eq!(text(&envelope), field("envelope"));

    let key = f["keyIndex"].as_u64().unwrap() as u32;
    let claim =
        |to: &Address| factory.try_claim(&keys, &refund, &deadline, &token, to, &key, &signature);
    assert!(claim(&refund).is_err(), "changed destination was accepted");
    assert_eq!(claim(&to), Ok(Ok(1)));
}

/// Says every account holds 1 and moves nothing.
#[contract]
struct JunkToken;

#[contractimpl]
impl JunkToken {
    pub fn balance(_env: Env, _id: Address) -> i128 {
        1
    }
    pub fn transfer(_env: Env, _from: Address, _to: Address, _amount: i128) {}
}

/// Calls the envelope back during `transfer`, asking for the token stored at key 0.
#[contract]
struct ReentrantToken;

#[contractimpl]
impl ReentrantToken {
    pub fn balance(_env: Env, _id: Address) -> i128 {
        1
    }
    pub fn transfer(env: Env, from: Address, _to: Address, _amount: i128) {
        let real: Address = env.storage().instance().get(&0u32).unwrap();
        EnvelopeClient::new(&env, &from).refund(&real);
    }
}
