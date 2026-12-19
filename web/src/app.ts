// The web page: look people up, and claim an envelope without installing anything.
// It never asks for, creates or stores a secret of the visitor.
import { formatXlm } from '../../src/core/amount.ts';
import { NAME } from '../../src/core/brand.ts';
import { Chain, contractUrl, phase, txUrl } from '../../src/core/chain.ts';
import { signCommands } from '../../src/core/commands.ts';
import { TESTNET } from '../../src/core/deployment.ts';
import { UserError } from '../../src/core/errors.ts';
import { LOOKUP_TEXT, type Lookup, lookupFromBrowser } from '../../src/core/github.ts';
import { fingerprint } from '../../src/core/keys.ts';
import { type Claim, type SignedClaim, claimTextFor, decodeClaim, encodeReply, signedClaim } from '../../src/core/link.ts';
import { claimText, keyBytes } from '../../src/core/sshsig.ts';
import { checkTerms, envelopeAddress } from '../../src/core/terms.ts';
import { describeState, formatTime } from '../../src/core/text.ts';

declare const BUILD_VERSION: string;

const chain = new Chain(TESTNET);

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing`);
  return element as T;
}
const input = (id: string) => $<HTMLInputElement>(id);
const show = (id: string, visible = true) => void ($(id).hidden = !visible);

function setLink(id: string, text: string, href: string): void {
  const a = $<HTMLAnchorElement>(id);
  a.textContent = text;
  a.href = href;
}

/** Runs an action, with its button disabled, and shows what went wrong next to it. */
async function attempt(problemId: string, button: HTMLButtonElement | null, action: () => Promise<void> | void): Promise<void> {
  show(problemId, false);
  if (button) button.disabled = true;
  try {
    await action();
  } catch (error) {
    if (!(error instanceof UserError)) console.error(error);
    $(problemId).textContent = error instanceof UserError ? error.message : 'Something unexpected went wrong. Reload the page and try again.';
    show(problemId);
  } finally {
    if (button) button.disabled = false;
  }
}

function onSubmit(formId: string, problemId: string, action: () => Promise<void> | void): void {
  const form = $<HTMLFormElement>(formId);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void attempt(problemId, form.querySelector('button'), action);
  });
}

async function copy(button: HTMLElement, source: HTMLElement): Promise<void> {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(source.textContent!);
    button.textContent = 'Copied';
  } catch {
    // The browser refused. Select the text, so that one key press is enough.
    getSelection()?.selectAllChildren(source);
    button.textContent = 'Selected. Now press Ctrl+C or Cmd+C';
  }
  setTimeout(() => (button.textContent = label), 1800);
}

function list(items: string[]): HTMLUListElement {
  const ul = document.createElement('ul');
  for (const item of items) {
    const code = document.createElement('code');
    code.textContent = item;
    ul.appendChild(document.createElement('li')).append(code);
  }
  return ul;
}

const fingerprints = (keys: string[]) => Promise.all(keys.map((k) => fingerprint(keyBytes(k))));

// --- Claim view ---

let claim: Claim | null = null;
let signed: SignedClaim | null = null;

async function openClaim(target: Claim): Promise<void> {
  claim = target;
  signed = null;
  show('home', false);
  show('claim');
  for (const id of ['steps', 'sign', 'finish', 'valid', 'destination-problem', 'signature-problem', 'submit-problem']) show(id, false);
  show('signature-form');
  $('progress').replaceChildren();
  input('signature').value = '';
  setLink('login', target.login, `https://github.com/${target.login}`);
  // Lets a long name start on its own line on a phone.
  $('login').prepend('github.com/', document.createElement('wbr'));
  setLink('envelope', target.envelope, contractUrl(target.envelope));
  $('deadline').textContent = `${formatTime(target.terms.deadline)} (${new Date(target.terms.deadline * 1000).toLocaleString()} your time)`;
  $('refund').textContent = target.terms.refund;
  $('fingerprints').replaceChildren(...list(await fingerprints(target.terms.keys)).children);
  await refresh(target);
  // Survives a reload. It is an address, not a secret.
  const remembered = sessionStorage.getItem(`to:${target.envelope}`);
  if (remembered && claim === target && !$('steps').hidden) {
    input('destination').value = remembered;
    await attempt('destination-problem', null, chooseDestination);
  }
}

async function refresh(target: Claim): Promise<void> {
  $('amount').textContent = '...';
  $('stamp-note').textContent = 'loading';
  $('state').classList.remove('problem');
  $('state').textContent = 'Reading the envelope from the network...';
  try {
    const state = await chain.envelopeState(target.envelope);
    if (claim !== target) return;
    const now = phase(state, target.terms.deadline);
    $('amount').textContent = formatXlm(state.balance);
    $('stamp-note').textContent = { claimable: 'ready to claim', refundable: 'expired', opened: 'already opened', empty: 'empty' }[now];
    $('state').textContent = describeState(state, target.terms.deadline);
    show('steps', now === 'claimable');
  } catch (error) {
    if (claim !== target) return;
    // Never looks like an empty envelope.
    $('amount').textContent = '?';
    $('stamp-note').textContent = 'unknown';
    $('state').textContent = error instanceof UserError ? error.message.replace(/, or set STELLAR_RPC_URL.*$/, '.') : 'The state could not be read.';
    $('state').classList.add('problem');
  }
}

const fileName = (c: Claim, to: string) => `claim-${c.envelope.slice(-6)}-${to.slice(-6)}.txt`;

async function chooseDestination(): Promise<void> {
  if (!claim) return;
  for (const id of ['sign', 'finish', 'valid']) show(id, false);
  const to = input('destination').value.trim();
  const text = claimText(claimTextFor(claim, to, TESTNET));
  await chain.checkDestination(to, await chain.balance(claim.envelope));
  sessionStorage.setItem(`to:${claim.envelope}`, to);
  const mark = document.createElement('mark');
  mark.textContent = `to:${to}`;
  $('text').replaceChildren(text.slice(0, text.lastIndexOf('to:')), mark, '\n');
  $('to-check').textContent = `It starts with ${to.slice(0, 5)} and ends with ${to.slice(-5)}.`;
  $('sig-name').textContent = `${fileName(claim, to)}.sig`;
  showCommand();
  show('sign');
  show('finish');
}

const chosenShell = () => document.querySelector<HTMLInputElement>('input[name=shell]:checked')!.value as 'posix' | 'powershell' | 'file';

function showCommand(): void {
  if (!claim) return;
  const to = input('destination').value.trim();
  const shell = chosenShell();
  $('command').textContent = signCommands(claimText(claimTextFor(claim, to, TESTNET)), fileName(claim, to))[shell];
  show('download-line', shell === 'file');
}

function download(): void {
  if (!claim) return;
  const to = input('destination').value.trim();
  const url = URL.createObjectURL(new Blob([claimText(claimTextFor(claim, to, TESTNET))], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName(claim, to);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function checkPasted(): Promise<void> {
  if (!claim) return;
  show('valid', false);
  const armored = input('signature').value;
  signed = await signedClaim(claim, input('destination').value.trim(), armored, TESTNET);
  $('valid-to').textContent = signed.to;
  $('reply').textContent = encodeReply(claim, signed.to, armored, TESTNET);
  show('valid');
}

async function submitClaim(): Promise<void> {
  if (!signed) return;
  const progress = $('progress');
  try {
    progress.textContent = 'Creating a temporary testnet account that pays the fee...';
    const payer = await chain.temporaryAccount();
    progress.textContent = 'Sending the claim. This usually takes a few seconds...';
    const receipt = await chain.claim(payer, signed);
    const link = document.createElement('a');
    link.href = txUrl(receipt.hash);
    link.rel = 'noreferrer';
    link.textContent = 'See the transaction';
    const done = document.createElement('strong');
    done.className = 'good';
    done.textContent = `Done. The money is at ${signed.to}. `;
    progress.replaceChildren(done, link);
    show('valid', false);
    show('signature-form', false);
    const state = await chain.envelopeState(signed.claim.envelope);
    $('amount').textContent = formatXlm(state.balance);
    $('stamp-note').textContent = 'claimed';
    $('state').textContent = 'You claimed this envelope.';
  } catch (error) {
    progress.replaceChildren();
    throw error;
  }
}

// --- Home view ---

let found: Extract<Lookup, { status: 'payable' }> | null = null;

/** Remembers answers for this tab, because GitHub allows 60 requests per hour. */
async function cachedLookup(login: string): Promise<Lookup> {
  const key = `keys:${login.toLowerCase()}`;
  const cached = sessionStorage.getItem(key);
  if (cached) return JSON.parse(cached) as Lookup;
  const result = await lookupFromBrowser(login);
  sessionStorage.setItem(key, JSON.stringify(result));
  return result;
}

async function lookUp(): Promise<void> {
  found = null;
  show('address-section', false);
  $('address-result').replaceChildren();
  $('lookup').replaceChildren('Asking GitHub...');
  try {
    const person = await cachedLookup(input('name').value.trim());
    const verdict = document.createElement('p');
    verdict.className = person.status === 'payable' ? 'good' : 'problem';
    verdict.textContent = `${person.login} ${LOOKUP_TEXT[person.status]}.`;
    $('lookup').replaceChildren(verdict);
    if (person.status !== 'payable') return;
    found = person;
    $('lookup').append(`These ${person.keys.ed25519.length} key(s) count:`, list(await fingerprints(person.keys.ed25519)));
    show('address-section');
  } catch (error) {
    $('lookup').replaceChildren();
    throw error;
  }
}

async function showAddress(): Promise<void> {
  if (!found) return;
  $('address-result').replaceChildren();
  const time = input('deadline-input').value;
  if (!time) throw new UserError('Enter the deadline.');
  const terms = checkTerms({ keys: found.keys.ed25519, refund: input('refund-input').value.trim(), deadline: Math.floor(Date.parse(`${time}Z`) / 1000) });
  const envelope = envelopeAddress(terms, TESTNET.factory, TESTNET.networkPassphrase);
  const state = await chain.envelopeState(envelope);
  const a = document.createElement('a');
  a.href = contractUrl(envelope);
  a.rel = 'noreferrer';
  a.textContent = envelope;
  const text = document.createElement('p');
  text.textContent = describeState(state, terms.deadline);
  $('address-result').replaceChildren(a, text);
}

function openLink(): void {
  const text = input('link').value;
  decodeClaim(text, TESTNET);
  location.hash = text.slice(text.lastIndexOf('claim=')).trim();
}

// --- Start ---

function route(): void {
  const hash = location.hash;
  show('home', false);
  show('claim', false);
  show('link-problem', false);
  claim = null;
  if (hash.includes('claim')) {
    try {
      void openClaim(decodeClaim(hash, TESTNET));
      return;
    } catch (error) {
      $('link-problem').textContent = (error as Error).message;
      show('link-problem');
      show('home');
      $('link-problem').scrollIntoView({ block: 'center' });
      return;
    }
  }
  show('home');
}

document.title = `${NAME}: claim with SSH`;
$('brand').textContent = NAME;
$('version').textContent = BUILD_VERSION;
setLink('factory', `${TESTNET.factory.slice(0, 6)}...${TESTNET.factory.slice(-6)}`, contractUrl(TESTNET.factory));
document.querySelector<HTMLInputElement>(`input[value=${/Windows/.test(navigator.userAgent) ? 'powershell' : 'posix'}]`)!.checked = true;

onSubmit('lookup-form', 'lookup-problem', lookUp);
onSubmit('address-form', 'address-problem', showAddress);
onSubmit('link-form', 'link-problem', openLink);
onSubmit('destination-form', 'destination-problem', chooseDestination);
onSubmit('signature-form', 'signature-problem', checkPasted);
// A changed destination makes the text below it wrong, so hide it at once.
input('destination').addEventListener('input', () => ['sign', 'finish', 'valid'].forEach((id) => show(id, false)));
input('signature').addEventListener('input', () => show('valid', false));
$('shells').addEventListener('change', showCommand);
$('download').addEventListener('click', download);
$('reload').addEventListener('click', () => claim && void refresh(claim));
$('copy-command').addEventListener('click', (e) => void copy(e.currentTarget as HTMLElement, $('command')));
$('copy-reply').addEventListener('click', (e) => void copy(e.currentTarget as HTMLElement, $('reply')));
$('submit').addEventListener('click', (e) => void attempt('submit-problem', e.currentTarget as HTMLButtonElement, submitClaim));
addEventListener('hashchange', route);
route();
