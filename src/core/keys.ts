// SSH public keys as GitHub publishes them.
import { SshReader, fromBase64, toBase64, toHex } from './bytes.ts';

const ED25519 = 'ssh-ed25519';

export interface PublishedKeys {
  /** Raw ed25519 keys as lowercase hex, sorted and without duplicates. */
  ed25519: string[];
  /** Types that cannot open an envelope (RSA, ECDSA, hardware keys). */
  unsupported: string[];
}

/** The one place that decides key order. The order is part of the envelope address. */
export const sortKeys = (keys: Iterable<string>): string[] => [...new Set(keys)].sort();

/** Reads the text of `github.com/<name>.keys`: one public key per line. */
export function parseKeys(text: string): PublishedKeys {
  const ed25519: string[] = [];
  const unsupported: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [type, blob] = line.trim().split(/\s+/);
    if (!type || !blob) continue;
    const key = type === ED25519 ? parsePublicKeyBlob(fromBase64(blob)) : null;
    if (key) ed25519.push(toHex(key));
    else unsupported.push(type);
  }
  return { ed25519: sortKeys(ed25519), unsupported };
}

/** The 32 key bytes inside an `ssh-ed25519` public key blob, or null. */
export function parsePublicKeyBlob(blob: Uint8Array | null): Uint8Array | null {
  if (!blob) return null;
  const r = new SshReader(blob);
  const type = r.string();
  const key = r.string();
  if (!type || !key || !r.done || key.length !== 32) return null;
  return new TextDecoder().decode(type) === ED25519 ? key : null;
}

/** The fingerprint `ssh-keygen -l` prints, so people can compare it with their own key. */
export async function fingerprint(blob: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', blob);
  return `SHA256:${toBase64(new Uint8Array(digest)).replace(/=+$/, '')}`;
}
