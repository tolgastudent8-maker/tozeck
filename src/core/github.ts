// Looks up who can be paid. A GitHub name is only ever resolved by GitHub itself.
import { ServiceError, UserError } from './errors.ts';
import { type PublishedKeys, parseKeys } from './keys.ts';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type Lookup =
  | { status: 'payable'; login: string; keys: PublishedKeys }
  | { status: 'no-keys' | 'unsupported-only'; login: string; keys: PublishedKeys }
  | { status: 'no-user'; login: string };

export const LOOKUP_TEXT: Record<Lookup['status'], string> = {
  payable: 'can be paid',
  'no-keys': 'has no public SSH key on GitHub',
  'unsupported-only': 'has SSH keys on GitHub, but none of them is ed25519',
  'no-user': 'does not exist on GitHub',
};

const LOGIN = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

export function checkLogin(login: string): string {
  if (!LOGIN.test(login)) throw new UserError(`"${login}" is not a valid GitHub user name.`);
  return login;
}

function classify(login: string, keys: PublishedKeys): Lookup {
  if (keys.ed25519.length) return { status: 'payable', login, keys };
  return { status: keys.unsupported.length ? 'unsupported-only' : 'no-keys', login, keys };
}

/** Reads `github.com/<login>.keys`. Not usable from a browser (no CORS). */
export async function lookup(login: string, fetchFn: Fetch = fetch): Promise<Lookup> {
  checkLogin(login);
  const response = await request(`https://github.com/${login}.keys`, fetchFn);
  if (response.status === 404) return { status: 'no-user', login };
  return classify(login, parseKeys(await response.text()));
}

const PAGE = 100;

/** The same lookup through the REST API, which browsers may call. */
export async function lookupFromBrowser(login: string, fetchFn: Fetch = fetch): Promise<Lookup> {
  checkLogin(login);
  const lines: string[] = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/users/${login}/keys?per_page=${PAGE}&page=${page}`;
    const response = await request(url, fetchFn);
    if (response.status === 404) return { status: 'no-user', login };
    const batch = (await response.json()) as { key: string }[];
    lines.push(...batch.map((k) => k.key));
    // A missing key would give a different address, so never stop at a full page.
    if (batch.length < PAGE) return classify(login, parseKeys(lines.join('\n')));
  }
}

/** People behind the most recent pull requests of a repository, newest first. */
export async function recentContributors(repo: string, token?: string, fetchFn: Fetch = fetch): Promise<string[]> {
  const [owner = '', name = '', ...rest] = repo.split('/');
  if (!LOGIN.test(owner) || !REPO.test(name) || rest.length) {
    throw new UserError(`"${repo}" is not a repository name like owner/repo.`);
  }
  const url = `https://api.github.com/repos/${owner}/${name}/pulls?state=all&per_page=100`;
  const response = await request(url, fetchFn, token ? { authorization: `Bearer ${token}` } : {});
  if (response.status === 404) throw new UserError(`The repository ${repo} was not found on GitHub.`);
  const pulls = (await response.json()) as { user: { login: string; type: string } | null }[];
  const people = pulls.flatMap((p) => (p.user?.type === 'User' && LOGIN.test(p.user.login) ? [p.user.login] : []));
  return [...new Set(people)];
}

async function request(url: string, fetchFn: Fetch, headers: Record<string, string> = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetchFn(url, { headers, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new ServiceError('Could not reach GitHub. Check your connection and try again.');
  }
  if (response.ok || response.status === 404) return response;
  if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const minutes = Math.max(1, Math.ceil((reset * 1000 - Date.now()) / 60_000));
    const when = reset ? `in about ${minutes} min` : 'later';
    throw new ServiceError(`GitHub's request limit is used up. Try again ${when}. This says nothing about the person's keys.`);
  }
  throw new ServiceError(`GitHub answered with HTTP ${response.status}. Try again later.`);
}
