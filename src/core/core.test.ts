import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { signText, temporaryKey } from '../cli/ssh.ts';
import { formatXlm, parseXlm } from './amount.ts';
import { NAME } from './brand.ts';
import { fromBase64Url, fromHex, toBase64Url, toHex, utf8 } from './bytes.ts';
import { phase } from './chain.ts';
import { TESTNET } from './deployment.ts';
import { ServiceError, UserError } from './errors.ts';
import { type Fetch, lookup, lookupFromBrowser, recentContributors } from './github.ts';
import { fingerprint, parseKeys, sortKeys } from './keys.ts';
import { type Claim, claimTextFor, decodeClaim, decodeReply, encodeClaim, encodeReply, signedClaim } from './link.ts';
import { checkSignature, claimText, keyBytes } from './sshsig.ts';
import { MAX_KEYS, checkAddress, checkTermsBeforePaying, envelopeAddress } from './terms.ts';

const ED = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI';
const line = (hex: string) => `ssh-ed25519 ${btoa(String.fromCharCode(...keyBytes(hex)))}`;
const K1 = '11'.repeat(32);
const K2 = 'ee'.repeat(32);
const REFUND = Keypair.fromRawEd25519Seed(fromHex('07'.repeat(32))).publicKey();
const TO = Keypair.fromRawEd25519Seed(fromHex('08'.repeat(32))).publicKey();

function makeClaim(keys = [K1, K2]): Claim {
  const terms = { keys: sortKeys(keys), refund: REFUND, deadline: 1_800_000_000 };
  return { login: 'octocat', terms, envelope: envelopeAddress(terms, TESTNET.factory, TESTNET.networkPassphrase) };
}

const respond = (status: number, body: string, headers: Record<string, string> = {}): Fetch =>
  async () => new Response(body, { status, headers });

test('name: usable as SSHSIG namespace and free of line breaks', () => {
  assert.match(NAME, /^[a-z][a-z0-9-]{1,35}$/);
});

test('keys: keeps ed25519, reports other types, drops duplicates and broken lines', () => {
  const text = [line(K2), line(K1), line(K2), 'ssh-rsa AAAAB3NzaC1yc2E=', 'sk-ssh-ed25519@openssh.com AAAA', `${ED}short`, 'garbage', ''].join('\n');
  const keys = parseKeys(text);
  assert.deepEqual(keys.ed25519, [K1, K2]);
  assert.deepEqual(keys.unsupported, ['ssh-rsa', 'sk-ssh-ed25519@openssh.com', 'ssh-ed25519']);
  assert.deepEqual(parseKeys(''), { ed25519: [], unsupported: [] });
});

test('keys: order does not depend on the order GitHub uses', () => {
  assert.deepEqual(parseKeys(`${line(K1)}\n${line(K2)}`), parseKeys(`${line(K2)}\r\n${line(K1)}\r\n`));
});

test('keys: fingerprint has the format ssh-keygen prints', async () => {
  assert.match(await fingerprint(keyBytes(K1)), /^SHA256:[A-Za-z0-9+/]{43}$/);
});

test('github: four different answers', async () => {
  assert.equal((await lookup('octocat', respond(200, line(K1)))).status, 'payable');
  assert.equal((await lookup('octocat', respond(200, '\n'))).status, 'no-keys');
  assert.equal((await lookup('octocat', respond(200, 'ssh-rsa AAAA'))).status, 'unsupported-only');
  assert.equal((await lookup('octocat', respond(404, 'Not Found'))).status, 'no-user');
});

test('github: rejects names before asking GitHub', async () => {
  const never: Fetch = () => assert.fail('a request was made');
  for (const bad of ['', '-a', 'a--b', 'a/b', '../x', 'a b', 'x'.repeat(40), 'ö']) {
    await assert.rejects(lookup(bad, never), UserError, bad);
  }
  await assert.rejects(recentContributors('only-owner', undefined, never), UserError);
  await assert.rejects(recentContributors('a/b/c', undefined, never), UserError);
});

test('github: a used-up limit or an outage is never reported as "no key"', async () => {
  const reset = String(Math.floor(Date.now() / 1000) + 600);
  const limited = respond(403, '', { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset });
  await assert.rejects(lookupFromBrowser('octocat', limited), (e: Error) => e instanceof ServiceError && /10 min/.test(e.message));
  await assert.rejects(lookup('octocat', respond(500, '')), ServiceError);
  await assert.rejects(lookup('octocat', () => Promise.reject(new TypeError('offline'))), ServiceError);
});

test('github: the browser lookup reads every page', async () => {
  const keyAt = (i: number) => i.toString(16).padStart(64, '0');
  const pages = [Array.from({ length: 100 }, (_, i) => ({ key: line(keyAt(i)) })), [{ key: line(K2) }]];
  const asked: string[] = [];
  const found = await lookupFromBrowser('octocat', async (url) => {
    asked.push(url);
    return Response.json(pages[asked.length - 1]);
  });
  assert.equal(asked.length, 2);
  assert.ok(found.status === 'payable' && found.keys.ed25519.length === 101);
});

test('github: contributors are unique people, not bots', async () => {
  const user = (login: string, type = 'User') => ({ user: { login, type } });
  const body = JSON.stringify([user('ann'), user('bob'), user('ann'), user('dependabot[bot]', 'Bot'), { user: null }]);
  assert.deepEqual(await recentContributors('o/r', undefined, respond(200, body)), ['ann', 'bob']);
});

test('terms: refuses what could lock or lose money, before paying', () => {
  const now = 1_750_000_000;
  const good = { keys: [K1], refund: REFUND, deadline: now + 1000 };
  assert.equal(checkTermsBeforePaying(good, now), good);
  const many = sortKeys(Array.from({ length: MAX_KEYS + 1 }, (_, i) => i.toString(16).padStart(64, '0')));
  for (const bad of [
    { ...good, keys: [] },
    { ...good, keys: many },
    { ...good, keys: [K2, K1] },
    { ...good, keys: [K1, K1] },
    { ...good, refund: 'GABC' },
    { ...good, deadline: now },
    { ...good, deadline: now + 800 * 24 * 3600 },
    { ...good, deadline: 1.5 },
  ]) {
    assert.throws(() => checkTermsBeforePaying(bad, now), UserError);
  }
});

test('terms: a pasted secret key is recognised and not repeated', () => {
  const secret = Keypair.random().secret();
  assert.throws(() => checkAddress(secret, 'Destination'), (e: Error) => /SECRET/.test(e.message) && !e.message.includes(secret));
});

test('address: every term matters', () => {
  const { terms, envelope } = makeClaim();
  const at = (t: object) => envelopeAddress({ ...terms, ...t }, TESTNET.factory, TESTNET.networkPassphrase);
  assert.equal(at({}), envelope);
  const others = [at({ keys: [K1] }), at({ keys: [K2, K1] }), at({ refund: TO }), at({ deadline: terms.deadline + 1 })];
  assert.equal(new Set([envelope, ...others]).size, 5);
});

test('recorded signatures: this code computes the address and text the contract accepts', () => {
  const dir = new URL('../../testdata/sshsig/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const f = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    const terms = { keys: f.keys, refund: f.refund, deadline: Number(f.deadline) };
    assert.equal(envelopeAddress(terms, f.factory, f.networkPassphrase), f.envelope);
    if (!f.textSha256) continue;
    const text = claimText({ networkPassphrase: f.networkPassphrase, envelope: f.envelope, token: f.token, to: f.to });
    assert.equal(createHash('sha256').update(text).digest('hex'), f.textSha256);
  }
});

test('link: survives a round trip, with and without a web address', () => {
  const claim = makeClaim();
  const encoded = encodeClaim(claim, TESTNET);
  for (const form of [encoded, `#${encoded}`, `https://example.org/page#${encoded}`, ` ${encoded}\n`]) {
    assert.deepEqual(decodeClaim(form, TESTNET), claim);
  }
});

test('link: damage is reported instead of showing another envelope', () => {
  const encoded = encodeClaim(makeClaim(), TESTNET);
  const edit = (change: (j: Record<string, unknown>) => void) => {
    const json = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded.slice(6))!));
    change(json);
    return `claim=${toBase64Url(utf8(JSON.stringify(json)))}`;
  };
  const bad = {
    empty: '',
    'no payload': 'claim=',
    truncated: encoded.slice(0, -20),
    'too long': `claim=${'A'.repeat(9000)}`,
    'not an object': `claim=${toBase64Url(utf8('null'))}`,
    'other network': edit((j) => (j['n'] = 'public')),
    'other token': edit((j) => (j['t'] = makeClaim().envelope)),
    'other refund address': edit((j) => (j['r'] = TO)),
    'other deadline': edit((j) => (j['d'] = 1_900_000_000)),
    'missing key': edit((j) => (j['k'] as string[]).pop()),
    'key of wrong length': edit((j) => (j['k'] = ['AAAA'])),
    'newer version': edit((j) => (j['v'] = 2)),
    'script as a name': edit((j) => (j['u'] = '<img src=x>')),
  };
  for (const [name, link] of Object.entries(bad)) assert.throws(() => decodeClaim(link, TESTNET), UserError, name);
});

test('link: a factory smuggled into the link is ignored', () => {
  const claim = makeClaim();
  const json = JSON.parse(new TextDecoder().decode(fromBase64Url(encodeClaim(claim, TESTNET).slice(6))!));
  json.factory = json.f = claim.envelope;
  assert.deepEqual(decodeClaim(`claim=${toBase64Url(utf8(JSON.stringify(json)))}`, TESTNET), claim);
});

test('amounts', () => {
  assert.equal(parseXlm('5'), 50_000_000n);
  assert.equal(parseXlm('2.5'), 25_000_000n);
  assert.equal(formatXlm(25_000_000n), '2.5 XLM');
  assert.equal(formatXlm(50_000_000n), '5 XLM');
  assert.equal(formatXlm(1n), '0.0000001 XLM');
  for (const bad of ['', '-1', '1,5', '1e3', '0x10', '1.12345678', ' 5', '٥']) assert.throws(() => parseXlm(bad), UserError);
});

test('phase: the deadline itself already belongs to the refund', () => {
  const at = (now: number, balance: bigint, opened = false) => phase({ now, balance, opened }, 100);
  assert.equal(at(99, 1n), 'claimable');
  assert.equal(at(100, 1n), 'refundable');
  assert.equal(at(99, 0n), 'empty');
  assert.equal(at(99, 0n, true), 'opened');
});

test('signatures: real ssh-keygen output', async (t) => {
  const key = temporaryKey();
  const stranger = temporaryKey();
  t.after(() => {
    key.remove();
    stranger.remove();
  });
  const own = parseKeys(key.publicKey).ed25519[0]!;
  const claim = makeClaim([own, K1]);
  const text = claimText(claimTextFor(claim, TO, TESTNET));
  const sign = (body: string, keyPath = key.path) => signText(keyPath, body, { interactive: false });
  const check = (armored: string) => checkSignature(armored, claimTextFor(claim, TO, TESTNET), claim.terms.keys);

  await t.test('a good one is accepted and points at the right key', async () => {
    assert.equal((await check(sign(text))).keyIndex, claim.terms.keys.indexOf(own));
  });
  await t.test('pasted with Windows line endings and spaces around it', async () => {
    await check(`  ${sign(text).replaceAll('\n', '\r\n')}\n\n`);
  });
  await t.test('travels as a quoted comment', async () => {
    const reply = encodeReply(claim, TO, sign(text), TESTNET).replace(/^/gm, '> ');
    assert.deepEqual(await decodeReply(reply, TESTNET), await signedClaim(claim, TO, sign(text), TESTNET));
  });
  await t.test('each mistake has its own message', async () => {
    await assert.rejects(check(sign(text.replaceAll('\n', '\r\n'))), /CRLF/);
    await assert.rejects(check(sign(text.slice(0, -1))), /last line break/);
    await assert.rejects(check(sign(text.replace(TO, REFUND))), /different text/);
    await assert.rejects(check(sign(text, stranger.path)), /key that cannot open/);
    await assert.rejects(check('hello'), /not a complete SSH signature/);
    await assert.rejects(check(sign(text).slice(0, 120)), /not a complete SSH signature/);
  });
  await t.test('another namespace', async () => {
    const { spawnSync } = await import('node:child_process');
    const run = spawnSync('ssh-keygen', ['-Y', 'sign', '-n', 'git', '-f', key.path], { input: text, encoding: 'utf8' });
    await assert.rejects(check(run.stdout), /Signed for "git"/);
  });
  await t.test('ssh-keygen that does not sign is an error, whatever it returns', () => {
    assert.throws(() => sign(text, `${key.path}-missing`), /no file/);
    assert.throws(() => sign(text, fileURLToPath(import.meta.url)), /did not sign/);
  });
});

test('hex helpers', () => {
  assert.equal(toHex(fromHex('00ff10')), '00ff10');
  assert.throws(() => fromHex('0'));
});
