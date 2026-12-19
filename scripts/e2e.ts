// Drives the real commands against testnet with temporary SSH keys. Takes about a minute.
//   npm run test:testnet
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { XLM } from '../src/core/amount.ts';
import { Chain, sleep } from '../src/core/chain.ts';
import { TESTNET } from '../src/core/deployment.ts';
import { parseKeys } from '../src/core/keys.ts';
import { type Claim, claimLink, claimTextFor, encodeReply } from '../src/core/link.ts';
import { claimText } from '../src/core/sshsig.ts';
import { envelopeAddress } from '../src/core/terms.ts';
import { signText, temporaryKey } from '../src/cli/ssh.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const chain = new Chain(TESTNET, process.env['STELLAR_RPC_URL'] || undefined);
const folder = mkdtempSync(path.join(tmpdir(), 'ssh envelope é2e '));
const key = temporaryKey();

const cli = (...args: string[]) =>
  new Promise<{ code: number; text: string }>((resolve) => {
    execFile(process.execPath, [CLI, ...args], { encoding: 'utf8' }, (error, stdout, stderr) =>
      resolve({ code: error ? Number(error.code) : 0, text: stdout + stderr }),
    );
  });

async function expect(name: string, args: string[], code: number, pattern: RegExp): Promise<void> {
  const result = await cli(...args);
  assert.equal(result.code, code, `${name}: ${result.text}`);
  assert.match(result.text, pattern, name);
  console.log(`ok  ${name}\n      ${result.text.trim().split('\n').at(-1)?.trim()}`);
}

async function envelope(seconds: number): Promise<{ claim: Claim; link: string; refund: string; pay: (stroops: bigint) => Promise<unknown> }> {
  const sender = await chain.temporaryAccount();
  const refund = sender.publicKey();
  const terms = { keys: parseKeys(key.publicKey).ed25519, refund, deadline: (await chain.now()) + seconds };
  const claim = { login: 'e2e', terms, envelope: envelopeAddress(terms, TESTNET.factory, TESTNET.networkPassphrase) };
  return { claim, link: claimLink(claim, TESTNET), refund, pay: (stroops) => chain.pay(sender, claim.envelope, stroops) };
}

async function claimToNewAccount(): Promise<void> {
  const e = await envelope(3600);
  await expect('status: empty', ['status', e.link], 0, /no money has arrived yet/);
  await expect('claim: empty', ['claim', e.link], 1, /no money has arrived yet/);
  await e.pay(5n * XLM);
  await expect('status: claimable', ['status', e.link], 0, /holds 5 XLM. It can be claimed/);
  await expect('refund: too early', ['refund', e.link], 1, /cannot be refunded before that/);
  const file = path.join(folder, 'new.secret');
  await expect('claim: to a new account', ['claim', e.link, '--new-account', file, '--key', key.path], 0, /Claimed\. The money is at G/);
  await expect('claim: again', ['claim', e.link, '--to', e.refund, '--key', key.path], 1, /already claimed or refunded/);
}

async function submitForSomeoneElse(): Promise<void> {
  const e = await envelope(3600);
  await e.pay(5n * XLM);
  const to = Keypair.random().publicKey();
  const armored = signText(key.path, claimText(claimTextFor(e.claim, to, TESTNET)), { interactive: false });
  const changed = path.join(folder, 'changed.txt');
  writeFileSync(changed, encodeReply(e.claim, e.refund, armored, TESTNET));
  await expect('submit: changed destination', ['submit', changed], 1, /different text/);
  const reply = path.join(folder, 'reply.txt');
  writeFileSync(reply, encodeReply(e.claim, to, armored, TESTNET));
  await expect('submit: signed by the recipient', ['submit', reply], 0, /Claimed/);
  assert.equal(await chain.balance(to), 5n * XLM);
}

async function tooSmallForNewAccount(): Promise<void> {
  const e = await envelope(3600);
  await e.pay(XLM / 2n);
  const to = Keypair.random().publicKey();
  await expect('claim: 0.5 XLM to a missing account', ['claim', e.link, '--to', to, '--key', key.path], 1, /at least 1 XLM/);
  assert.equal(await chain.balance(e.claim.envelope), XLM / 2n);
  await expect('claim: 0.5 XLM to an existing account', ['claim', e.link, '--to', e.refund, '--key', key.path], 0, /Claimed/);
}

async function expire(): Promise<void> {
  const e = await envelope(20);
  await e.pay(5n * XLM);
  while ((await chain.now()) < e.claim.terms.deadline) await sleep(2000);
  await expect('claim: expired', ['claim', e.link, '--to', e.refund, '--key', key.path], 1, /can no longer be claimed/);
  await expect('refund', ['refund', e.link], 0, new RegExp(`Refunded to ${e.refund}`));
  await expect('refund: again', ['refund', e.link], 1, /already claimed or refunded/);
}

async function outage(): Promise<void> {
  const e = await envelope(3600);
  const result = await new Promise<string>((resolve) => {
    const env = { ...process.env, STELLAR_RPC_URL: 'http://127.0.0.1:9' };
    execFile(process.execPath, [CLI, 'status', e.link], { env, encoding: 'utf8' }, (_error, stdout, stderr) => resolve(stdout + stderr));
  });
  assert.match(result, /state of the money is unknown/);
  assert.doesNotMatch(result, /empty/);
  console.log('ok  status: an RPC outage is not shown as an empty envelope');
}

try {
  await Promise.all([claimToNewAccount(), submitForSomeoneElse(), tooSmallForNewAccount(), expire(), outage()]);
  console.log('\nAll command checks passed on testnet.');
} finally {
  key.remove();
  rmSync(folder, { recursive: true, force: true });
}
