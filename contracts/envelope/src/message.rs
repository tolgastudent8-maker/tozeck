//! The exact bytes an SSH key signs to open an envelope.
//!
//! `ssh-keygen -Y sign` does not sign the text itself. It signs an "SSHSIG" blob that
//! wraps the SHA-512 of the text (see OpenSSH's PROTOCOL.sshsig). The contract builds
//! both layers from its own state, so a caller can never supply a text of their own.

use sha2::{Digest, Sha512};
use soroban_sdk::{Address, Bytes, Env};

/// SSHSIG namespace and the first word of the signed text. Changing it invalidates
/// every signature, so it must be final before the contracts are deployed.
const NAME: &str = include_str!("../../../brand/name.txt");

const MAGIC: &[u8] = b"SSHSIG";
const HASH_ALGORITHM: &[u8] = b"sha512";
const SHA512_LEN: usize = 64;

/// Magic, then four length-prefixed strings: namespace, reserved (empty), hash name, hash.
const SIGNED_LEN: usize =
    MAGIC.len() + (4 + NAME.len()) + 4 + (4 + HASH_ALGORITHM.len()) + (4 + SHA512_LEN);

pub fn signed_bytes(env: &Env, token: &Address, to: &Address) -> Bytes {
    let digest = text_digest(env, token, to);
    let mut out = Writer {
        buf: [0; SIGNED_LEN],
        len: 0,
    };
    out.raw(MAGIC);
    out.string(NAME.as_bytes());
    out.string(b"");
    out.string(HASH_ALGORITHM);
    out.string(&digest);
    Bytes::from_slice(env, &out.buf)
}

/// SHA-512 of the text. Every line, including the last one, ends with a single LF.
fn text_digest(env: &Env, token: &Address, to: &Address) -> [u8; SHA512_LEN] {
    let mut h = Sha512::new();
    h.update(NAME);
    h.update(b"-v1\nnetwork:");
    for byte in env.ledger().network_id().to_array() {
        h.update([hex_digit(byte >> 4), hex_digit(byte & 15)]);
    }
    h.update(b"\n");
    address_line(&mut h, b"envelope:", &env.current_contract_address());
    address_line(&mut h, b"token:", token);
    address_line(&mut h, b"to:", to);
    h.finalize().into()
}

fn address_line(h: &mut Sha512, label: &[u8], address: &Address) {
    let mut strkey = [0u8; 56];
    address.to_string().copy_into_slice(&mut strkey);
    h.update(label);
    h.update(strkey);
    h.update(b"\n");
}

fn hex_digit(nibble: u8) -> u8 {
    b"0123456789abcdef"[nibble as usize]
}

struct Writer {
    buf: [u8; SIGNED_LEN],
    len: usize,
}

impl Writer {
    fn raw(&mut self, bytes: &[u8]) {
        self.buf[self.len..self.len + bytes.len()].copy_from_slice(bytes);
        self.len += bytes.len();
    }

    /// SSH wire format: big-endian u32 length, then the bytes.
    fn string(&mut self, bytes: &[u8]) {
        self.raw(&(bytes.len() as u32).to_be_bytes());
        self.raw(bytes);
    }
}
