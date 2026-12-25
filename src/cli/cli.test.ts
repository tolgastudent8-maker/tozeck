import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { type Chain, UnknownOutcomeError } from '../core/chain.ts';
import { TESTNET } from '../core/deployment.ts';
import { UserError } from '../core/errors.ts';
import type { Lookup } from '../core/github.ts';
import { decodeClaim } from '../core/link.ts';
import { createAccountFile, senderAccount } from './accounts.ts';
import { type SendDeps, type SendOptions, parseDeadline, send } from './send.ts';

const NOW = 1_780_000_000;
const PAYABLE: Lookup = { status: 'payable', login: 'octocat', keys: { ed25519: ['11'.repeat(32)], unsupported: [] } };

function temporaryFolder(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ssh-envelope-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** `send` with a fake network that records what happened. */
function setup(t: TestContext, overrides: Partial<SendDeps> = {}) {
  const recordsDir = path.join(temporaryFolder(t), 'records');
  const log: string[] = [];
  const records = () => readdirSync(recordsDir).map((f) => JSON.parse(readFileSync(path.join(recordsDir, f), 'utf8')));
  const chain = {
    deployment: TESTNET,
    now: async () => NOW,
    accountExists: async () => true,
    contractExists: async () => true,
    pay: async (_from: Keypair, to: string, amount: bigint, beforeSend: (hash: string) => void) => {
      beforeSend('ab'.repeat(32));
      log.push(`paid ${amount} to ${to}, record ${records()[0].status}`);
      return { hash: 'ab'.repeat(32), fee: 100n };
    },
  };
  const deps: SendDeps = {
    chain: chain as unknown as Chain,
    sender: () => Keypair.random(),
    lookup: async () => PAYABLE,
    ask: async () => 'yes',
    recordsDir,
    ...overrides,
  };
  t.mock.method(console, 'log', (line: string) => void log.push(line));
  const run = (options: Partial<SendOptions> = {}) => send({ login: 'octocat', amount: '5', ...options }, deps);
  return { run, log, records, chain, recordsDir, paid: () => log.filter((l) => l.startsWith('paid')) };
}

test('send: saves the record, then pays exactly once, then marks it as paid', async (t) => {
  const s = setup(t);
  const claim = await s.run();
  assert.deepEqual(s.paid(), [`paid 50000000 to ${claim.envelope}, record sending`]);
  const [record] = s.records();
  assert.equal(record.status, 'paid');
  assert.deepEqual(decodeClaim(record.link, TESTNET), claim);
});

test('send: shows amount, recipient, refund and deadline before asking', async (t) => {
  let shown = '';
  const refund = Keypair.random().publicKey();
  const s = setup(t, {
    ask: async () => {
      shown = s.log.join('\n');
      return 'no';
    },
  });
  await assert.rejects(s.run({ refund }), /Cancelled/);
  for (const part of ['5 XLM', 'network fee', 'github.com/octocat', 'SHA256:', refund, '2026-06-11', 'cannot cancel']) {
    assert.ok(shown.includes(part), part);
  }
});

test('send: anything but "yes" sends nothing and leaves no record', async (t) => {
  for (const answer of ['', 'y', 'no', 'YES!']) {
    const s = setup(t, { ask: async () => answer });
    await assert.rejects(s.run(), /Cancelled/);
    assert.equal(s.paid().length, 0);
    assert.ok(!existsSync(s.recordsDir));
  }
});

test('send: a person who cannot be paid stops it before the sending account is even read', async (t) => {
  const keys = { ed25519: [], unsupported: [] };
  const people: Lookup[] = [
    { status: 'no-user', login: 'octocat' },
    { status: 'no-keys', login: 'octocat', keys },
    { status: 'unsupported-only', login: 'octocat', keys: { ...keys, unsupported: ['ssh-rsa'] } },
  ];
  const messages = new Set<string>();
  for (const person of people) {
    const s = setup(t, { lookup: async () => person, sender: () => assert.fail('read the sending account') });
    await assert.rejects(s.run(), (e: Error) => e instanceof UserError && Boolean(messages.add(e.message)));
    assert.equal(s.paid().length, 0);
  }
  assert.equal(messages.size, 3);
});

test('send: no record, no payment', async (t) => {
  const blocked = path.join(temporaryFolder(t), 'file');
  writeFileSync(blocked, '');
  const s = setup(t, { recordsDir: path.join(blocked, 'records') });
  await assert.rejects(s.run(), /Could not save the payment record/);
  assert.equal(s.paid().length, 0);
});

test('send: an unknown outcome is not retried and keeps the link and the transaction', async (t) => {
  const s = setup(t);
  let calls = 0;
  s.chain.pay = async (_from, _to, _amount, beforeSend) => {
    calls++;
    beforeSend('cd'.repeat(32));
    throw new UnknownOutcomeError('cd'.repeat(32));
  };
  await assert.rejects(s.run(), UnknownOutcomeError);
  assert.equal(calls, 1);
  const [record] = s.records();
  assert.equal(record.status, 'unknown');
  assert.equal(record.transaction, 'cd'.repeat(32));
  assert.ok(decodeClaim(record.link, TESTNET));
  assert.ok(s.log.some((l) => l.includes('status')));
});

test('send: no factory contract on the network, no payment', async (t) => {
  const s = setup(t);
  s.chain.contractExists = async () => false;
  await assert.rejects(s.run(), /factory contract .* is not on testnet. Nothing was sent/);
  assert.equal(s.paid().length, 0);
});

test('send: shows the link even if the record cannot be updated after paying', async (t) => {
  const s = setup(t);
  const pay = s.chain.pay;
  s.chain.pay = async (...args) => {
    const receipt = await pay(...args);
    rmSync(s.recordsDir, { recursive: true });
    return receipt;
  };
  const claim = await s.run();
  assert.equal(s.paid().length, 1);
  const link = s.log.find((l) => l.includes('claim='))!;
  assert.deepEqual(decodeClaim(/\S*claim=\S+/.exec(link)![0], TESTNET), claim);
  assert.ok(s.log.some((l) => l.includes('could not be updated')));
});

test('send: refuses small amounts and a refund address that does not exist', async (t) => {
  const s = setup(t);
  await assert.rejects(s.run({ amount: '0.9999999' }), /smallest amount/);
  await assert.rejects(s.run({ refund: 'GABC' }), /not a Stellar address/);
  s.chain.accountExists = async () => false;
  await assert.rejects(s.run(), /does not exist/);
  assert.equal(s.paid().length, 0);
});

test('deadline', () => {
  assert.equal(parseDeadline({}, NOW), NOW + 14 * 86400);
  assert.equal(parseDeadline({ days: '3' }, NOW), NOW + 3 * 86400);
  assert.equal(parseDeadline({ until: '2027-01-31T18:00Z' }, NOW), Date.UTC(2027, 0, 31, 18) / 1000);
  for (const bad of [{ days: '0' }, { days: '1.5' }, { until: 'tomorrow' }, { until: '2027-01-31T18:00' }, { days: '1', until: '2027-01-31T18:00Z' }]) {
    assert.throws(() => parseDeadline(bad, NOW), UserError);
  }
});

test('accounts: a secret key goes to a new file and is never printed', (t) => {
  const printed: string[] = [];
  t.mock.method(console, 'log', (line: string) => void printed.push(line));
  const file = path.join(temporaryFolder(t), 'new', 'account.secret');
  const address = createAccountFile(file);
  const secret = readFileSync(file, 'utf8').trim();
  assert.equal(Keypair.fromSecret(secret).publicKey(), address);
  assert.ok(!printed.join().includes(secret));
  assert.throws(() => createAccountFile(file), /already exists/);
  assert.equal(readFileSync(file, 'utf8').trim(), secret);
  assert.equal(senderAccount({ STELLAR_SENDER_SECRET_FILE: file }).publicKey(), address);
});

test('accounts: problems with the secret file do not reveal its content', (t) => {
  assert.throws(() => senderAccount({}), /STELLAR_SENDER_SECRET_FILE/);
  const file = path.join(temporaryFolder(t), 'bad');
  writeFileSync(file, 'hunter2');
  assert.throws(() => senderAccount({ STELLAR_SENDER_SECRET_FILE: file }), (e: Error) => e instanceof UserError && !e.message.includes('hunter2'));
});

test('private SSH keys: no source file opens one', () => {
  // The only places that read files are listed here, with what they read.
  const readers: Record<string, string[]> = {
    'core/brand.ts': ['brand/name.txt'],
    'cli/accounts.ts': ['readFileSync(file,'],
    'cli/envelope.ts': ['readFileSync(file ==='],
    'cli/ssh.ts': ['readFileSync(`${file}.sig`', 'readFileSync(`${file}.pub`'],
  };
  const src = fileURLToPath(new URL('..', import.meta.url));
  for (const entry of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    const name = entry.replaceAll('\\', '/');
    if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
    const calls = readFileSync(path.join(src, entry), 'utf8').match(/(readFile|createReadStream|readSync|open)\w*\([^)]*/g) ?? [];
    const unexpected = calls.filter((c) => c.startsWith('read') || c.startsWith('create')).filter((c) => !c.startsWith('createRecord'));
    for (const call of unexpected) {
      assert.ok(readers[name]?.some((allowed) => call.includes(allowed)), `${name}: ${call}`);
    }
  }
});

test('command line: mistakes give one clear line and exit code 1', () => {
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.equal(run('--help').status, 0);
  for (const [args, expected] of [
    [['nonsense'], /no command "nonsense"/],
    [['constructor'], /no command/],
    [['check'], /wrong number of arguments/],
    [['check', 'a--b'], /not a valid GitHub user name/],
    [['status', 'https://example.org/'], /damaged or incomplete/],
    [['refund', 'claim=x', '--yes'], /no option --yes/],
    [['send', 'octocat'], /GitHub user and the amount/],
    [['claim', '--wat'], /wat/],
  ] as [string[], RegExp][]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
});
