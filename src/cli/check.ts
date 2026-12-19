import { LOOKUP_TEXT, type Lookup, lookup, recentContributors } from '../core/github.ts';
import { fingerprint } from '../core/keys.ts';
import { keyBytes } from '../core/sshsig.ts';
import { print } from './terminal.ts';

const PARALLEL = 8;

/** Read only. Tells who can be paid before any money moves. */
export async function check(target: string): Promise<void> {
  if (target.includes('/')) return checkRepository(target);
  const result = await lookup(target);
  print(`${target} ${LOOKUP_TEXT[result.status]}.`);
  if (result.status === 'payable') {
    print(`Any of these ${result.keys.ed25519.length} ed25519 key(s) could open an envelope:`);
    for (const key of result.keys.ed25519) print(`  ${await fingerprint(keyBytes(key))}`);
  }
}

async function checkRepository(repo: string): Promise<void> {
  const people = await recentContributors(repo, process.env['GITHUB_TOKEN']);
  print(`${repo}: ${people.length} people behind the last 100 pull requests (bots left out)\n`);
  const results: Lookup[] = [];
  for (let i = 0; i < people.length; i += PARALLEL) {
    results.push(...(await Promise.all(people.slice(i, i + PARALLEL).map((login) => lookup(login)))));
  }
  for (const status of Object.keys(LOOKUP_TEXT) as Lookup['status'][]) {
    const logins = results.filter((r) => r.status === status).map((r) => r.login);
    if (logins.length) print(`${logins.length} of ${people.length} ${status === 'payable' ? 'can be paid' : status}:\n  ${logins.join(', ')}\n`);
  }
  print('Everyone else would have to be asked for an address, or to add an ed25519 key to GitHub.');
}
