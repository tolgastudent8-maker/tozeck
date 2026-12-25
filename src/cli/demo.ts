// The whole life of two envelopes on testnet: one is claimed, one is refunded.
import { Keypair } from '@stellar/stellar-sdk';
import { XLM, formatXlm } from '../core/amount.ts';
import { type Chain, contractUrl, sleep, txUrl } from '../core/chain.ts';
import { UserError } from '../core/errors.ts';
import { LOOKUP_TEXT, lookup } from '../core/github.ts';
import { parseKeys } from '../core/keys.ts';
import { type Claim, type SignedClaim, claimTextFor, signedClaim } from '../core/link.ts';
import { claimText, parseSignature } from '../core/sshsig.ts';
import { envelopeAddress } from '../core/terms.ts';
import { type TemporaryKey, requireSshKeygen, signCommand, signText, temporaryKey } from './ssh.ts';
import { print } from './terminal.ts';

const AMOUNT = 5n * XLM;
/** Long enough for the other steps to finish first, short enough to watch. */
const REFUND_AFTER_SECONDS = 35;

export interface DemoOptions {
  /** Use the keys of this GitHub user instead of a temporary key. */
  me?: string | undefined;
  key?: string | undefined;
}

export async function demo({ me, key }: DemoOptions, chain: Chain): Promise<void> {
  const started = Date.now();
  const step = (text: string) => print(`\n[${String(Math.round((Date.now() - started) / 1000)).padStart(3)} s] ${text}`);
  if (key && !me) throw new UserError('--key is only used together with --me <your GitHub name>.');
  requireSshKeygen();

  const temporary: TemporaryKey[] = [];
  const newKey = () => {
    const created = temporaryKey();
    temporary.push(created);
    return created;
  };
  // Also clean up when the demo is interrupted.
  const cleanUp = () => temporary.forEach((k) => k.remove());
  process.once('exit', cleanUp);
  process.once('SIGINT', () => process.exit(130));

  print('Stellar TESTNET demo. No real money, not audited.');
  print(`Factory contract: ${contractUrl(chain.deployment.factory)}`);

  step('A recipient with an SSH key and no Stellar account');
  let login = 'demo-recipient';
  let signingKey: string;
  let keys: string[];
  if (me) {
    const person = await lookup(me);
    if (person.status !== 'payable') throw new UserError(`${me} ${LOOKUP_TEXT[person.status]}.`);
    ({ login, keys: { ed25519: keys } } = person);
    print(`  github.com/${login} has ${keys.length} usable key(s)`);
    if (!key) return explainOwnKey(person.login, keys, chain);
    signingKey = key;
  } else {
    const own = newKey();
    keys = parseKeys(own.publicKey).ed25519;
    signingKey = own.path;
    print('  made a temporary SSH key; your ~/.ssh folder is not touched');
  }
  const recipient = Keypair.random().publicKey();
  const [sender, anyone] = await Promise.all([chain.temporaryAccount(), chain.temporaryAccount()]);
  print(`  recipient ${recipient} (does not exist yet)`);

  const now = await chain.now();
  const makeClaim = (seconds: number): Claim => {
    const terms = { keys, refund: sender.publicKey(), deadline: now + seconds };
    return { login, terms, envelope: envelopeAddress(terms, chain.deployment.factory, chain.deployment.networkPassphrase) };
  };
  const main = makeClaim(24 * 3600);
  const unclaimed = makeClaim(REFUND_AFTER_SECONDS);

  step(`Pay ${formatXlm(AMOUNT)} into an envelope address that has no contract yet`);
  print(`  envelope ${main.envelope}`);
  print(`  sent     ${txUrl((await chain.pay(sender, main.envelope, AMOUNT)).hash)}`);
  const second = await chain.pay(sender, unclaimed.envelope, AMOUNT);
  print(`  a second envelope that nobody will claim, open for ${REFUND_AFTER_SECONDS} s`);
  print(`  sent     ${txUrl(second.hash)}`);

  step('The recipient signs this text with an ordinary ssh-keygen');
  const text = claimTextFor(main, recipient, chain.deployment);
  print(claimText(text).trimEnd().replace(/^/gm, '  | '));
  const armored = signText(signingKey, claimText(text), { interactive: Boolean(me) });
  const signed = await signedClaim(main, recipient, armored, chain.deployment);

  step('Three attempts to cheat, sent straight to the contract. The network records each refusal');
  const raw = (body: string, path: string) => parseSignature(signText(path, body, { interactive: false })).signature;
  const withSignature = (signature: Uint8Array): SignedClaim => ({ ...signed, signature: { ...signed.signature, signature } });
  const stranger = newKey();
  const control = await chain.simulateClaim(signed);
  if (!control.ok) throw new Error(`the genuine claim does not simulate: ${control.error}`);
  const refuse = (name: string, forged: SignedClaim) => mustFail(name, chain, anyone, signed, forged);
  await refuse('changed destination', { ...signed, to: anyone.publicKey() });
  await refuse('another SSH key', withSignature(raw(claimText(text), stranger.path)));
  const otherText = claimText(claimTextFor(unclaimed, recipient, chain.deployment));
  if (me) print('  SKIPPED   signature for another envelope (would need a second signature from your key)');
  else await refuse("another envelope's signature", withSignature(raw(otherText, signingKey)));
  const untouched = await chain.balance(main.envelope);
  if (untouched !== AMOUNT) throw new Error('the envelope balance changed');
  print(`  envelope still holds ${formatXlm(untouched)}`);

  step('The genuine signature: deploy, verify, pay and create the account in one transaction');
  const claimed = await chain.claim(anyone, signed);
  print(`  claimed  ${txUrl(claimed.hash)}`);
  print(`  submitted by an unrelated account, which paid the ${formatXlm(claimed.fee)} fee`);
  const received = await chain.balance(recipient);
  if (received !== AMOUNT) throw new Error(`the recipient has ${received} stroops`);
  print(`  recipient now exists and has ${formatXlm(received)} (1 XLM of it is the reserve of a new account)`);

  step('Nobody claims the second envelope, so it goes back to the sender');
  for (;;) {
    const left = unclaimed.terms.deadline - (await chain.now());
    if (left <= 0) break;
    print(`  waiting for the deadline, ${left} s left`);
    await sleep(Math.min(left, 5) * 1000);
  }
  const before = await chain.balance(sender.publicKey());
  const refunded = await chain.refund(anyone, unclaimed.terms);
  const after = await chain.balance(sender.publicKey());
  if (after - before !== AMOUNT) throw new Error('the refund did not arrive');
  print(`  refunded ${txUrl(refunded.hash)}`);
  print(`  triggered by an unrelated account; ${formatXlm(after - before)} arrived at the refund address`);

  cleanUp();
  step('Done. Everything above ran on Stellar testnet just now.');
}

/** Simulation tells the reason. The transaction after it is the proof. */
async function mustFail(name: string, chain: Chain, payer: Keypair, genuine: SignedClaim, forged: SignedClaim): Promise<void> {
  const result = await chain.simulateClaim(forged);
  if (result.ok) throw new Error(`"${name}" was accepted`);
  if (!result.error.startsWith('Error(Crypto')) throw new Error(`"${name}" failed for another reason: ${result.error}`);
  const hash = await chain.sendRefusedClaim(payer, genuine, forged);
  print(`  REJECTED  ${name.padEnd(30)} ${result.error}\n            ${txUrl(hash)}`);
}

/** Without a key path, only show what would be signed. Nothing is sent. */
function explainOwnKey(login: string, keys: string[], chain: Chain): void {
  const example = Keypair.random().publicKey();
  const terms = { keys, refund: example, deadline: Math.floor(Date.now() / 1000) + 24 * 3600 };
  const { factory, networkPassphrase } = chain.deployment;
  const claim = { login, terms, envelope: envelopeAddress(terms, factory, networkPassphrase) };
  print('\nYou would sign a text like this one (the addresses are examples):\n');
  print(claimText(claimTextFor(claim, example, chain.deployment)));
  print(`with this command:\n\n  ${signCommand('<path of your SSH key>', 'claim.txt')}\n`);
  print('To run the demo with your own key, add: --key <path of your SSH key>');
  print('The path is handed to ssh-keygen. This program does not open the file. Nothing was sent.');
}
