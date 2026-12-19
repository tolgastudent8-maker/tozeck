// How many developers have a public ed25519 SSH key on GitHub, so that they could be paid?
// Prints totals only, never names. Uses about 10 of GitHub's 60 anonymous requests per hour.
//
//   node research/key-share.ts [list.txt]     list.txt: one GitHub name or owner/repo per line
import { readFileSync } from 'node:fs';
import { lookup } from '../src/core/github.ts';

const STELLAR = ['stellar/stellar-docs', 'stellar/js-stellar-sdk', 'stellar/rs-soroban-sdk', 'stellar/stellar-cli', 'OpenZeppelin/stellar-contracts', 'stellar/freighter'];
const GENERAL = ['vitejs/vite', 'astral-sh/ruff', 'home-assistant/core', 'godotengine/godot'];

/** People who opened one of the last 100 pull requests of a repository. */
async function pullRequestAuthors(repo: string): Promise<string[]> {
  const response = await fetch(`https://api.github.com/repos/${repo}/pulls?state=all&per_page=100`);
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${repo}`);
  const pulls = (await response.json()) as { user: { login: string; type: string } | null }[];
  return pulls.flatMap(({ user }) => (user?.type === 'User' && !/bot|copilot|claude/i.test(user.login) ? [user.login] : []));
}

async function measure(group: string, names: string[]): Promise<void> {
  const people = [...new Set(names)];
  const counts: Record<string, number> = {};
  for (let i = 0; i < people.length; i += 8) {
    const answers = await Promise.all(people.slice(i, i + 8).map((name) => lookup(name).then((r) => r.status as string, () => 'lookup failed')));
    for (const answer of answers) counts[answer] = (counts[answer] ?? 0) + 1;
  }
  console.log(`${group}: ${counts['payable'] ?? 0} of ${people.length} have an ed25519 key`, counts);
}

const authors = async (repos: string[]) => (await Promise.all(repos.map(pullRequestAuthors))).flat();
console.log(new Date().toISOString().slice(0, 10));
await measure('Recent pull request authors, Stellar repositories', await authors(STELLAR));
await measure('Recent pull request authors, vite, ruff, home-assistant, godot', await authors(GENERAL));
if (process.argv[2]) {
  const lines = readFileSync(process.argv[2], 'utf8').split('\n');
  await measure('People in the list', lines.map((line) => line.split('/')[0]!.trim()).filter(Boolean));
}
