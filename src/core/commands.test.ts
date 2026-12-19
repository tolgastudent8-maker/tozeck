import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { StrKey } from '@stellar/stellar-sdk';
import { temporaryKey } from '../cli/ssh.ts';
import { signCommands } from './commands.ts';
import { TESTNET } from './deployment.ts';
import { parseKeys } from './keys.ts';
import { checkSignature, claimText } from './sshsig.ts';

const shells: [string, string[], 'posix' | 'powershell'][] = [
  ['bash', ['-c'], 'posix'],
  ['zsh', ['-c'], 'posix'],
  ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command'], 'powershell'],
  ['pwsh', ['-NoProfile', '-NonInteractive', '-Command'], 'powershell'],
];

for (const [shell, args, kind] of shells) {
  test(`the pasted command gives a valid signature in ${shell}`, async (t) => {
    const found = spawnSync(shell, [...args, 'exit 0']);
    if (found.error || found.status !== 0) return t.skip('not installed here');
    if ((kind === 'powershell') !== (process.platform === 'win32')) return t.skip('this command is for the other systems');
    const folder = mkdtempSync(path.join(tmpdir(), 'ssh envelope é '));
    const key = temporaryKey();
    t.after(() => {
      key.remove();
      rmSync(folder, { recursive: true, force: true });
    });
    const address = StrKey.encodeContract(new Uint8Array(32).fill(7));
    const claim = { networkPassphrase: TESTNET.networkPassphrase, envelope: address, token: TESTNET.token, to: address };
    const command = signCommands(claimText(claim), 'claim-test.txt', key.path)[kind];
    const env = { ...process.env, TEMP: folder };
    const run = spawnSync(shell, [...args, command], { cwd: folder, env, encoding: 'utf8' });
    const keys = parseKeys(key.publicKey).ed25519;
    assert.equal((await checkSignature(run.stdout, claim, keys)).keyIndex, 0, run.stderr);
  });
}

test('refuses text that would need escaping', () => {
  assert.throws(() => signCommands("a'b\n", 'x.txt'));
  assert.throws(() => signCommands('no line break', 'x.txt'));
});
