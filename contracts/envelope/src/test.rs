extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha512};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, InvokeError, Vec,
};
use std::{format, string::String};

use crate::{Envelope, EnvelopeClient, Error};

const NAME: &str = include_str!("../../../brand/name.txt");
const DEADLINE: u64 = 1_800_000_000;
const AMOUNT: i128 = 50_000_000;

fn key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

/// What the recipient signs. Tests change one field at a time.
struct Text {
    name: String,
    namespace: String,
    network: [u8; 32],
    envelope: Address,
    token: Address,
    to: Address,
}

impl Text {
    /// Written independently of `message.rs`, the way ssh-keygen would sign it.
    fn sign(&self, env: &Env, key: &SigningKey) -> BytesN<64> {
        let network: String = self.network.iter().map(|b| format!("{b:02x}")).collect();
        let strkey = |a: &Address| -> String {
            let mut out = [0u8; 56];
            a.to_string().copy_into_slice(&mut out);
            String::from_utf8(out.into()).unwrap()
        };
        let text = format!(
            "{}-v1\nnetwork:{network}\nenvelope:{}\ntoken:{}\nto:{}\n",
            self.name,
            strkey(&self.envelope),
            strkey(&self.token),
            strkey(&self.to),
        );
        let mut blob = std::vec::Vec::from(*b"SSHSIG");
        let digest = Sha512::digest(text.as_bytes());
        for part in [self.namespace.as_bytes(), b"", b"sha512", &digest] {
            blob.extend((part.len() as u32).to_be_bytes());
            blob.extend(part);
        }
        BytesN::from_array(env, &key.sign(&blob).to_bytes())
    }
}

struct Setup {
    env: Env,
    envelope: EnvelopeClient<'static>,
    token: TokenClient<'static>,
    mint: StellarAssetClient<'static>,
    refund: Address,
}

impl Setup {
    fn new(keys: &[&SigningKey]) -> Self {
        Self::with_deadline(keys, DEADLINE)
    }

    fn with_deadline(keys: &[&SigningKey], deadline: u64) -> Self {
        let env = Env::default();
        env.ledger().with_mut(|l| {
            l.network_id = [7; 32];
            l.timestamp = DEADLINE - 1000;
        });
        let mut list: Vec<BytesN<32>> = vec![&env];
        for k in keys {
            list.push_back(BytesN::from_array(&env, k.verifying_key().as_bytes()));
        }
        let refund = Address::generate(&env);
        let id = env.register(Envelope, (list, refund.clone(), deadline));
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let s = Setup {
            envelope: EnvelopeClient::new(&env, &id),
            token: TokenClient::new(&env, &sac.address()),
            mint: StellarAssetClient::new(&env, &sac.address()),
            refund,
            env,
        };
        s.pay(AMOUNT);
        s
    }

    fn pay(&self, amount: i128) {
        self.mint
            .mock_all_auths()
            .mint(&self.envelope.address, &amount);
    }

    fn text(&self, to: &Address) -> Text {
        Text {
            name: NAME.into(),
            namespace: NAME.into(),
            network: [7; 32],
            envelope: self.envelope.address.clone(),
            token: self.token.address.clone(),
            to: to.clone(),
        }
    }

    fn at(&self, timestamp: u64) {
        self.env.ledger().with_mut(|l| l.timestamp = timestamp);
    }

    fn claim(&self, to: &Address, key: u32, sig: &BytesN<64>) -> Result<i128, Failure> {
        flatten(self.envelope.try_claim(&self.token.address, to, &key, sig))
    }

    fn try_refund(&self) -> Result<i128, Failure> {
        flatten(self.envelope.try_refund(&self.token.address))
    }

    fn balance(&self) -> i128 {
        self.token.balance(&self.envelope.address)
    }
}

#[derive(Debug, PartialEq)]
enum Failure {
    Contract(Error),
    /// Host failure, which is what a bad signature causes.
    Host,
}

fn flatten<C: std::fmt::Debug>(
    r: Result<Result<i128, C>, Result<soroban_sdk::Error, InvokeError>>,
) -> Result<i128, Failure> {
    match r {
        Ok(amount) => Ok(amount.unwrap()),
        Err(Ok(e)) => Err(Error::try_from(e).map_or(Failure::Host, Failure::Contract)),
        Err(Err(_)) => Err(Failure::Host),
    }
}

#[test]
fn name_is_usable_as_namespace() {
    let b = NAME.as_bytes();
    assert!((2..=36).contains(&b.len()));
    assert!(b[0].is_ascii_lowercase());
    assert!(b
        .iter()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-'));
}

#[test]
fn valid_signature_sends_whole_balance() {
    let k = key(1);
    let s = Setup::new(&[&k]);
    let to = Address::generate(&s.env);
    let sig = s.text(&to).sign(&s.env, &k);
    assert_eq!(s.claim(&to, 0, &sig), Ok(AMOUNT));
    assert_eq!(s.token.balance(&to), AMOUNT);
    assert_eq!(s.balance(), 0);
}

#[test]
fn replay_finds_empty_envelope_and_later_money_only_follows_the_signed_destination() {
    let k = key(1);
    let s = Setup::new(&[&k]);
    let (to, thief) = (Address::generate(&s.env), Address::generate(&s.env));
    let sig = s.text(&to).sign(&s.env, &k);
    s.claim(&to, 0, &sig).unwrap();
    assert_eq!(s.claim(&to, 0, &sig), Err(Failure::Contract(Error::Empty)));

    s.pay(7);
    assert_eq!(s.claim(&thief, 0, &sig), Err(Failure::Host));
    assert_eq!(s.claim(&to, 0, &sig), Ok(7));
    assert_eq!(s.token.balance(&to), AMOUNT + 7);
}

/// Signs a text with one field changed and expects the claim to fail with nothing moved.
fn rejects(change: impl Fn(&Env, &mut Text)) {
    let k = key(1);
    let s = Setup::new(&[&k]);
    let to = Address::generate(&s.env);
    let mut text = s.text(&to);
    change(&s.env, &mut text);
    let sig = text.sign(&s.env, &k);
    assert_eq!(s.claim(&to, 0, &sig), Err(Failure::Host));
    assert_eq!(s.balance(), AMOUNT);
    assert_eq!(s.token.balance(&to), 0);
}

#[test]
fn rejects_signature_for_another_envelope() {
    rejects(|env, t| t.envelope = Address::generate(env));
}

#[test]
fn rejects_signature_for_another_network() {
    rejects(|_, t| t.network = [8; 32]);
}

#[test]
fn rejects_signature_for_another_token() {
    rejects(|env, t| t.token = Address::generate(env));
}

#[test]
fn rejects_signature_for_another_destination() {
    rejects(|env, t| t.to = Address::generate(env));
}

#[test]
fn rejects_signature_made_in_another_namespace() {
    rejects(|_, t| t.namespace = "git".into());
    rejects(|_, t| t.namespace = "file".into());
}

#[test]
fn rejects_signature_over_another_product_name() {
    rejects(|_, t| t.name = "other".into());
}

#[test]
fn rejects_wrong_key_bad_index_and_broken_signature() {
    let (k, stranger) = (key(1), key(9));
    let s = Setup::new(&[&k]);
    let to = Address::generate(&s.env);
    let good = s.text(&to).sign(&s.env, &k);

    let wrong = s.text(&to).sign(&s.env, &stranger);
    assert_eq!(s.claim(&to, 0, &wrong), Err(Failure::Host));

    for index in [1, u32::MAX] {
        assert_eq!(
            s.claim(&to, index, &good),
            Err(Failure::Contract(Error::UnknownKey))
        );
    }

    let mut broken = good.to_array();
    broken[10] ^= 1;
    let broken = BytesN::from_array(&s.env, &broken);
    assert_eq!(s.claim(&to, 0, &broken), Err(Failure::Host));
    assert_eq!(s.balance(), AMOUNT);
}

#[test]
fn every_key_opens_at_its_own_index_only() {
    let keys = [key(1), key(2), key(3)];
    let s = Setup::new(&[&keys[0], &keys[1], &keys[2]]);
    for (i, k) in keys.iter().enumerate() {
        let to = Address::generate(&s.env);
        let sig = s.text(&to).sign(&s.env, k);
        let other = (i as u32 + 1) % 3;
        assert_eq!(s.claim(&to, other, &sig), Err(Failure::Host));
        assert_eq!(s.claim(&to, i as u32, &sig), Ok(AMOUNT));
        s.pay(AMOUNT);
    }
}

#[test]
fn empty_key_list_cannot_be_claimed_but_can_be_refunded() {
    let s = Setup::new(&[]);
    let to = Address::generate(&s.env);
    let sig = s.text(&to).sign(&s.env, &key(1));
    assert_eq!(
        s.claim(&to, 0, &sig),
        Err(Failure::Contract(Error::UnknownKey))
    );
    s.at(DEADLINE);
    assert_eq!(s.try_refund(), Ok(AMOUNT));
    assert_eq!(s.token.balance(&s.refund), AMOUNT);
}

#[test]
fn deadline_in_the_past_is_accepted_and_refundable() {
    let s = Setup::with_deadline(&[&key(1)], 0);
    assert_eq!(s.try_refund(), Ok(AMOUNT));
}

#[test]
fn deadline_boundary() {
    let k = key(1);
    for (now, claimable) in [
        (DEADLINE - 1, true),
        (DEADLINE, false),
        (DEADLINE + 1, false),
    ] {
        let s = Setup::new(&[&k]);
        let to = Address::generate(&s.env);
        let sig = s.text(&to).sign(&s.env, &k);
        s.at(now);
        if claimable {
            assert_eq!(s.try_refund(), Err(Failure::Contract(Error::NotExpired)));
            assert_eq!(s.claim(&to, 0, &sig), Ok(AMOUNT));
        } else {
            assert_eq!(
                s.claim(&to, 0, &sig),
                Err(Failure::Contract(Error::Expired))
            );
            assert_eq!(s.try_refund(), Ok(AMOUNT));
            assert_eq!(s.token.balance(&s.refund), AMOUNT);
        }
    }
}

#[test]
fn money_arriving_after_the_deadline_only_goes_to_the_refund_address() {
    let s = Setup::new(&[&key(1)]);
    s.at(DEADLINE);
    s.try_refund().unwrap();
    assert_eq!(s.try_refund(), Err(Failure::Contract(Error::Empty)));
    s.pay(9);
    assert_eq!(s.try_refund(), Ok(9));
    assert_eq!(s.token.balance(&s.refund), AMOUNT + 9);
}
