// Runs ssh-keygen. This program hands it the PATH of a key and never opens the key file.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { NAME } from '../core/brand.ts';
import { UserError } from '../core/errors.ts';

const INSTALL: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'On Windows: Settings > System > Optional features > OpenSSH Client.',
  darwin: 'macOS ships with it; check that /usr/bin is in your PATH.',
  linux: 'On Debian or Ubuntu: sudo apt install openssh-client. On Fedora: sudo dnf install openssh-clients.',
};

export function requireSshKeygen(): void {
  // Without arguments that make sense it exits with an error, which is enough to see it exists.
  const probe = spawnSync('ssh-keygen', ['-?'], { stdio: 'ignore' });
  if (probe.error) {
    throw new UserError(`ssh-keygen was not found. ${INSTALL[process.platform] ?? 'Install the OpenSSH client.'}`);
  }
}

export const signCommand = (keyPath: string, file: string): string =>
  `ssh-keygen -Y sign -n ${NAME} -f ${keyPath} ${file}`;

/**
 * Signs `text` and returns the armored signature. With `interactive`, ssh-keygen owns the
 * terminal: it asks for the passphrase itself and this program never sees it.
 */
export function signText(keyPath: string, text: string, { interactive = true } = {}): string {
  const key = path.resolve(keyPath.replace(/^~(?=$|[\\/])/, homedir()));
  if (!existsSync(key)) throw new UserError(`There is no file at ${key}.`);
  // A fresh folder each time: if "<file>.sig" exists, ssh-keygen asks whether to overwrite it.
  const dir = mkdtempSync(path.join(tmpdir(), 'ssh-envelope-'));
  try {
    const file = path.join(dir, 'claim.txt');
    writeFileSync(file, text);
    const run = spawnSync('ssh-keygen', ['-Y', 'sign', '-n', NAME, '-f', key, file], {
      stdio: interactive ? 'inherit' : ['ignore', 'ignore', 'pipe'],
      encoding: 'utf8',
    });
    if (run.error) requireSshKeygen();
    // The exit code is not enough: ssh-keygen can exit with 0 without writing a signature.
    if (run.status !== 0 || !existsSync(`${file}.sig`)) {
      const detail = interactive ? '' : ` ${run.stderr.trim()}`;
      throw new UserError(`ssh-keygen did not sign.${detail} Nothing was sent and the money is still in the envelope. You can try again.`);
    }
    return readFileSync(`${file}.sig`, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface TemporaryKey {
  path: string;
  publicKey: string;
  remove(): void;
}

/** A throwaway key in the system's temporary folder, for the demo and the tests. */
export function temporaryKey(): TemporaryKey {
  const dir = mkdtempSync(path.join(tmpdir(), 'ssh-envelope-key-'));
  const file = path.join(dir, 'id_ed25519');
  const remove = () => rmSync(dir, { recursive: true, force: true });
  const run = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'temporary', '-f', file], { encoding: 'utf8' });
  if (run.error || run.status !== 0) {
    remove();
    requireSshKeygen();
    throw new UserError(`ssh-keygen could not create a key: ${run.stderr}`);
  }
  return { path: file, publicKey: readFileSync(`${file}.pub`, 'utf8'), remove };
}
