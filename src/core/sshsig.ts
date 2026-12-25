// The text a recipient signs, and local verification of what ssh-keygen returns.
// Format: https://github.com/openssh/openssh-portable/blob/master/PROTOCOL.sshsig
import { Keypair, StrKey, hash } from '@stellar/stellar-sdk';
import { NAME } from './brand.ts';
import { SshReader, concat, fromBase64, fromHex, sshString, toHex, utf8 } from './bytes.ts';
import { UserError } from './errors.ts';
import { parsePublicKeyBlob } from './keys.ts';

export interface ClaimText {
  networkPassphrase: string;
  envelope: string;
  token: string;
  to: string;
}

/** Must match `contracts/envelope/src/message.rs` byte for byte. Every line ends with LF. */
export function claimText({ networkPassphrase, envelope, token, to }: ClaimText): string {
  const network = toHex(hash(utf8(networkPassphrase)));
  return `${NAME}-v1\nnetwork:${network}\nenvelope:${envelope}\ntoken:${token}\nto:${to}\n`;
}

export interface SshSignature {
  publicKey: Uint8Array;
  namespace: string;
  hashAlgorithm: string;
  signature: Uint8Array;
}

const MAGIC = utf8('SSHSIG');
const ARMOR = /-----BEGIN SSH SIGNATURE-----\s+([A-Za-z0-9+/=\s]+?)\s+-----END SSH SIGNATURE-----/;

const broken = () => new UserError('This is not a complete SSH signature. Copy everything from BEGIN to END.');

export function parseSignature(armored: string): SshSignature {
  const body = ARMOR.exec(armored)?.[1];
  const blob = body && fromBase64(body.replace(/\s+/g, ''));
  if (!blob) throw broken();
  const r = new SshReader(blob);
  const magic = r.raw(MAGIC.length);
  const version = r.u32();
  const publicBlob = r.string();
  const namespace = r.string();
  const reserved = r.string();
  const hashAlgorithm = r.string();
  const signatureBlob = r.string();
  if (!magic || toHex(magic) !== toHex(MAGIC) || version !== 1) throw broken();
  if (!publicBlob || !namespace || !reserved || !hashAlgorithm || !signatureBlob || !r.done) throw broken();

  const publicKey = parsePublicKeyBlob(publicBlob);
  const s = new SshReader(signatureBlob);
  const algorithm = s.string();
  const signature = s.string();
  if (!publicKey || !algorithm || new TextDecoder().decode(algorithm) !== 'ssh-ed25519') {
    throw new UserError('This signature was made with a key that is not ssh-ed25519. Use your ed25519 key.');
  }
  if (!signature || signature.length !== 64) throw broken();
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  return { publicKey, namespace: text(namespace), hashAlgorithm: text(hashAlgorithm), signature };
}

/** What an SSH key really signs: not the text itself, but this wrapper around its hash. */
export async function signedBytes(text: string, namespace: string = NAME, hashAlgorithm = 'sha512'): Promise<Uint8Array> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', utf8(text)));
  return concat(MAGIC, sshString(utf8(namespace)), sshString(new Uint8Array()), sshString(utf8(hashAlgorithm)), sshString(digest));
}

async function verifies(sig: SshSignature, text: string): Promise<boolean> {
  const signed = await signedBytes(text, sig.namespace, sig.hashAlgorithm);
  return Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(sig.publicKey)).verify(signed, sig.signature);
}

export interface CheckedSignature {
  /** Position of the signing key in the envelope's key list. */
  keyIndex: number;
  signature: Uint8Array;
}

/**
 * Verifies a signature before anything is sent. The contract would reject the same
 * signatures, but only with `Error(Crypto, InvalidInput)`.
 */
export async function checkSignature(armored: string, claim: ClaimText, keys: string[]): Promise<CheckedSignature> {
  const sig = parseSignature(armored);
  const keyIndex = keys.indexOf(toHex(sig.publicKey));
  if (keyIndex < 0) {
    throw new UserError('Signed with a key that cannot open this envelope. Use an SSH key that was on your GitHub profile when the money was sent.');
  }
  if (sig.namespace !== NAME) {
    throw new UserError(`Signed for "${sig.namespace}" instead of "${NAME}". Run the command exactly as shown, including "-n ${NAME}".`);
  }
  if (sig.hashAlgorithm !== 'sha512') {
    throw new UserError(`Signed with ${sig.hashAlgorithm}. Remove the hashalg option so that ssh-keygen uses sha512.`);
  }
  const text = claimText(claim);
  if (await verifies(sig, text)) return { keyIndex, signature: sig.signature };
  if (await verifies(sig, text.replaceAll('\n', '\r\n'))) {
    throw new UserError('The signed file has Windows line endings (CRLF). Download the text file instead of pasting it, then sign again.');
  }
  if (await verifies(sig, text.slice(0, -1))) {
    throw new UserError('The last line break is missing from the signed file. Download the text file instead of pasting it, then sign again.');
  }
  throw new UserError('The signature is for a different text. Check the destination address and sign the text shown for this envelope.');
}

export const keyBytes = (hex: string): Uint8Array<ArrayBuffer> =>
  concat(sshString(utf8('ssh-ed25519')), sshString(fromHex(hex)));
