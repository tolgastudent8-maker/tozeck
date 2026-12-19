// Signs a claim with this machine's real ssh-keygen and writes it as a contract test fixture.
// The file holds public data only.
//
//   node scripts/make-fixture.ts <output.json>           sign with a key file
//   node scripts/make-fixture.ts <output.json> --agent   sign with a key that only ssh-agent holds
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Keypair, StrKey, hash } from '@stellar/stellar-sdk';
import { toHex, utf8 } from '../src/core/bytes.ts';
import { TESTNET } from '../src/core/deployment.ts';
import { parseKeys, sortKeys } from '../src/core/keys.ts';
import { checkSignature, claimText } from '../src/core/sshsig.ts';
import { envelopeAddress } from '../src/core/terms.ts';
import { signText, temporaryKey } from '../src/cli/ssh.ts';

const output = process.argv[2];
const useAgent = process.argv.includes('--agent');
if (!output) throw new Error('usage: node scripts/make-fixture.ts <output.json> [--agent]');

// Fixed, made-up contract addresses: the fixture does not depend on a deployment.
const factory = StrKey.encodeContract(hash('fixture factory'));
const token = StrKey.encodeContract(hash('fixture token'));

const key = temporaryKey();
try {
  const own = parseKeys(key.publicKey).ed25519[0]!;
  const other = toHex(Keypair.random().rawPublicKey());
  const terms = { keys: sortKeys([own, other]), refund: Keypair.random().publicKey(), deadline: 1_800_000_000 };
  const envelope = envelopeAddress(terms, factory, TESTNET.networkPassphrase);
  const to = Keypair.random().publicKey();
  const claim = { networkPassphrase: TESTNET.networkPassphrase, envelope, token, to };

  let signingKey = key.path;
  if (useAgent) {
    execFileSync('ssh-add', [key.path], { stdio: 'inherit' });
    rmSync(key.path); // Only the agent can sign now.
    signingKey = `${key.path}.pub`;
  }
  const armored = signText(signingKey, claimText(claim), { interactive: false });
  const { keyIndex, signature } = await checkSignature(armored, claim, terms.keys);
  if (useAgent) spawnSync('ssh-add', ['-d', `${key.path}.pub`]);

  const version = spawnSync('ssh', ['-V'], { encoding: 'utf8' }).stderr.trim();
  const fixture = {
    platform: process.platform,
    openssh: version,
    agent: useAgent,
    networkPassphrase: claim.networkPassphrase,
    factory,
    token,
    keys: terms.keys,
    refund: terms.refund,
    deadline: String(terms.deadline),
    envelope,
    to,
    keyIndex,
    signature: toHex(signature),
    textSha256: toHex(hash(utf8(claimText(claim)))),
  };
  mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  writeFileSync(output, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${output}: ${process.platform}, ${version}${useAgent ? ', ssh-agent' : ''}`);
} finally {
  key.remove();
}
