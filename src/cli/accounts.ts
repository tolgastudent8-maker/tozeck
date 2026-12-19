// Stellar accounts kept in files. Secrets are never printed and never passed as arguments.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { Chain } from '../core/chain.ts';
import { UserError } from '../core/errors.ts';
import { print } from './terminal.ts';

const VARIABLE = 'STELLAR_SENDER_SECRET_FILE';

export function senderAccount(env: NodeJS.ProcessEnv = process.env): Keypair {
  const file = env[VARIABLE];
  if (!file) {
    throw new UserError(
      `No sending account. Set ${VARIABLE} to the path of a file that holds its secret key.\n` +
        'To create a testnet account in a new file: node src/cli.ts send --setup <path outside this repository>',
    );
  }
  let secret: string;
  try {
    secret = readFileSync(file, 'utf8').trim();
  } catch {
    throw new UserError(`${VARIABLE} points to ${file}, which cannot be read.`);
  }
  if (!StrKey.isValidEd25519SecretSeed(secret)) {
    throw new UserError(`${file} does not contain a Stellar secret key (one line that starts with S).`);
  }
  return Keypair.fromSecret(secret);
}

/** Pays network fees for claims and refunds. On testnet a throwaway account is enough. */
export async function feePayer(chain: Chain): Promise<Keypair> {
  if (process.env[VARIABLE]) return senderAccount();
  print('Creating a temporary testnet account that pays the network fee...');
  return chain.temporaryAccount();
}

/** Writes a new account's secret key to a new file and returns its address. */
export function createAccountFile(file: string): string {
  const target = path.resolve(file);
  const repository = enclosingRepository(target);
  if (repository) print(`Warning: ${target} is inside the git repository ${repository}. Do not commit it.`);
  const account = Keypair.random();
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${account.secret()}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    const exists = (error as NodeJS.ErrnoException).code === 'EEXIST';
    throw new UserError(exists ? `${target} already exists. Choose another file name.` : `Could not write ${target}.`);
  }
  print(`New Stellar account ${account.publicKey()}`);
  print(`Its secret key is in ${target}. Whoever has that file has the money. Keep a copy.`);
  return account.publicKey();
}

function enclosingRepository(file: string): string | null {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}
