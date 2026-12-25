// The claim link carries the terms, because nothing else stores them before the first claim.
// They sit after "#", so a web server never receives them.
import { fromBase64Url, fromHex, toBase64Url, toHex, utf8 } from './bytes.ts';
import type { Deployment } from './deployment.ts';
import { UserError } from './errors.ts';
import { checkLogin } from './github.ts';
import { type CheckedSignature, type ClaimText, checkSignature } from './sshsig.ts';
import { type Terms, checkAddress, checkTerms, envelopeAddress } from './terms.ts';

export interface Claim {
  /** GitHub name, for display only. It proves nothing. Empty for a pasted test key. */
  login: string;
  terms: Terms;
  /** Always recomputed from the terms and this copy's own factory. */
  envelope: string;
}

const PREFIX = 'claim=';
const MAX_LENGTH = 8192;

export function encodeClaim(claim: Claim, d: Deployment): string {
  const json = {
    v: 1,
    n: d.network,
    u: claim.login,
    k: claim.terms.keys.map((k) => toBase64Url(fromHex(k))),
    r: claim.terms.refund,
    d: claim.terms.deadline,
    t: d.token,
    e: claim.envelope,
  };
  return PREFIX + toBase64Url(utf8(JSON.stringify(json)));
}

export const claimLink = (claim: Claim, d: Deployment): string =>
  `${d.site ?? ''}#${encodeClaim(claim, d)}`;

const damaged = () => new UserError('This claim link is damaged or incomplete. Ask the sender for it again and copy all of it.');

/** Accepts a full link, "#claim=..." or "claim=...". */
export function decodeClaim(input: string, d: Deployment): Claim {
  const text = input.trim();
  const at = text.lastIndexOf(PREFIX);
  if (at < 0 || text.length > MAX_LENGTH) throw damaged();
  const bytes = fromBase64Url(text.slice(at + PREFIX.length));
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes ?? undefined));
  } catch {
    throw damaged();
  }
  if (typeof json !== 'object' || json === null) throw damaged();
  if (json['v'] !== 1) throw new UserError('This claim link was made by a newer version. Update this copy.');
  if (json['n'] !== d.network) throw new UserError(`This claim link is for the network "${String(json['n']).slice(0, 20)}", not ${d.network}.`);
  if (json['t'] !== d.token) throw new UserError('This claim link is for a token that is not supported.');
  const { u: login, k: keys, r: refund, d: deadline, e: expected } = json;
  if (typeof login !== 'string' || typeof refund !== 'string' || typeof deadline !== 'number') throw damaged();
  if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) throw damaged();
  if (login !== '') checkLogin(login);
  const terms = checkTerms({
    keys: keys.map((k) => toHex(fromBase64Url(k) ?? new Uint8Array())),
    refund,
    deadline,
  });
  const envelope = envelopeAddress(terms, d.factory, d.networkPassphrase);
  // `e` is a checksum, never a source: a changed link must not show somebody else's envelope.
  if (envelope !== expected) {
    throw new UserError('This claim link is damaged, or it was made for another deployment. Ask the sender for it again.');
  }
  return { login, terms, envelope };
}

/** Everything needed to submit a claim, as one text that can be pasted into a comment. */
export function encodeReply(claim: Claim, to: string, armored: string, d: Deployment): string {
  return `${encodeClaim(claim, d)}\nto: ${to}\n${armored.trim()}\n`;
}

export interface SignedClaim {
  claim: Claim;
  text: ClaimText;
  to: string;
  signature: CheckedSignature;
}

export async function decodeReply(reply: string, d: Deployment): Promise<SignedClaim> {
  const link = /claim=[A-Za-z0-9_-]+/.exec(reply)?.[0];
  const to = /^\W*to:\s*([A-Z0-9]{56})\b/m.exec(reply)?.[1];
  if (!link || !to) throw new UserError('This is not a signed claim. It has a "claim=" line, a "to:" line and an SSH signature.');
  // Quoted comments ("> ...") are fine.
  return signedClaim(decodeClaim(link, d), to, reply.replace(/^> ?/gm, ''), d);
}

export async function signedClaim(claim: Claim, to: string, armored: string, d: Deployment): Promise<SignedClaim> {
  const text = claimTextFor(claim, to, d);
  return { claim, to, text, signature: await checkSignature(armored, text, claim.terms.keys) };
}

export function claimTextFor(claim: Claim, to: string, d: Deployment): ClaimText {
  checkAddress(to, 'Destination');
  if (to === claim.envelope) throw new UserError('The destination cannot be the envelope itself.');
  return { networkPassphrase: d.networkPassphrase, envelope: claim.envelope, token: d.token, to };
}
