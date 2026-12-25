// The web page: look people up, send them test XLM, and claim an envelope without installing anything.
// It never asks for a secret. The test accounts it makes for fees are forgotten when it closes.
import { Keypair } from '@stellar/stellar-sdk';
import { XLM, formatXlm } from '../../src/core/amount.ts';
import { NAME } from '../../src/core/brand.ts';
import { Chain, contractUrl, phase, txUrl } from '../../src/core/chain.ts';
import { signCommands } from '../../src/core/commands.ts';
import { TESTNET } from '../../src/core/deployment.ts';
import { UserError } from '../../src/core/errors.ts';
import { LOOKUP_TEXT, type Lookup, lookupFromBrowser } from '../../src/core/github.ts';
import { fingerprint, parseKeys } from '../../src/core/keys.ts';
import { type Claim, type SignedClaim, claimTextFor, decodeClaim, encodeClaim, encodeReply, signedClaim } from '../../src/core/link.ts';
import { claimText, keyBytes, signedBytes } from '../../src/core/sshsig.ts';
import { checkTerms, envelopeAddress } from '../../src/core/terms.ts';
import { describeState, formatTime } from '../../src/core/text.ts';

declare const BUILD_VERSION: string;

const chain = new Chain(TESTNET);
const TEST_AMOUNT = 5n * XLM;
/** The key file that the instructions for people without a key on GitHub create. */
const TEST_KEY = './tozeck-try';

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
  for (const id of ['steps', 'sign', 'finish', 'valid', 'share', 'steal-problem', 'destination-problem', 'signature-problem', 'submit-problem']) show(id, false);
  show('signature-form');
  $('progress').replaceChildren();
  $('steal-result').replaceChildren();
  input('signature').value = '';
  if (target.login) {
    setLink('login', target.login, `https://github.com/${target.login}`);
    // Lets a long name start on its own line on a phone.
    $('login').prepend('github.com/', document.createElement('wbr'));
  } else {
    $('login').textContent = 'your test key';
    $('login').removeAttribute('href');
  }
  if (justSent?.envelope === target.envelope) {
    setLink('sent-link', 'See the payment', txUrl(justSent.hash));
    $('share-link').textContent = location.href;
    show('share');
    scrollTo(0, 0);
  }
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
  show('actions', false);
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
    show('actions', now === 'claimable');
    $('go-claim').textContent = `Claim ${formatXlm(state.balance)}`;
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
  $('command').textContent = signCommands(claimText(claimTextFor(claim, to, TESTNET)), fileName(claim, to), claim.login ? undefined : TEST_KEY)[shell];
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
    show('actions', false);
    $('stamp-note').textContent = 'claimed';
    $('state').textContent = 'You claimed this envelope.';
  } catch (error) {
    progress.replaceChildren();
    throw error;
  }
  // The money has moved. If this last look fails, the result above must stay.
  $('amount').textContent = await chain.balance(signed.claim.envelope).then(formatXlm, () => '');
}

/** A claim signed with a key that is not on the list, to an address of the thief. */
async function trySteal(): Promise<void> {
  if (!claim) return;
  const target = claim;
  const result = $('steal-result');
  result.replaceChildren('Making a key that is not theirs, and asking the contract...');
  try {
    const thief = Keypair.random();
    const to = thief.publicKey();
    const text = claimTextFor(target, to, TESTNET);
    const signature = thief.sign(await signedBytes(claimText(text)));
    const answer = await chain.simulateClaim({ claim: target, to, text, signature: { keyIndex: 0, signature } });
    if (claim !== target) return;
    if (answer.ok) throw new Error('the contract accepted a stranger');
    const verdict = document.createElement('strong');
    verdict.textContent = 'Rejected. ';
    result.replaceChildren(verdict, `The contract answered ${answer.error}. The money is still in the envelope. This attempt was simulated on testnet, not written to the ledger; the demo in the repository writes it.`);
  } catch (error) {
    result.replaceChildren();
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
  show('try', false);
  show('try-problem', false);
  $('address-result').replaceChildren();
  $('lookup-keys').replaceChildren();
  $('lookup').replaceChildren('Asking GitHub...');
  try {
    const person = await cachedLookup(input('name').value.trim());
    const verdict = document.createElement('p');
    verdict.className = person.status === 'payable' ? 'good' : 'problem';
    verdict.textContent = `${person.login} ${LOOKUP_TEXT[person.status]}.`;
    $('lookup').replaceChildren(verdict);
    if (person.status !== 'payable') return;
    found = person;
    $('try-text').textContent = `Pay ${person.login} ${formatXlm(TEST_AMOUNT)} of test money, without asking them for an address.`;
    show('try');
    $('lookup-keys').append(`These ${person.keys.ed25519.length} key(s) count:`, list(await fingerprints(person.keys.ed25519)));
    show('address-section');
  } catch (error) {
    $('lookup').replaceChildren();
    throw error;
  }
}

let justSent: { envelope: string; hash: string } | null = null;

/** Pays test XLM into a new envelope for these keys and opens it. */
async function sendTest(login: string, keys: string[], progressId: string): Promise<void> {
  const progress = $(progressId);
  try {
    progress.textContent = 'Creating a test account to send from...';
    const sender = await chain.temporaryAccount();
    const terms = checkTerms({ keys, refund: sender.publicKey(), deadline: (await chain.now()) + 24 * 3600 });
    const envelope = envelopeAddress(terms, TESTNET.factory, TESTNET.networkPassphrase);
    if (!(await chain.contractExists(TESTNET.factory))) throw new UserError('The factory contract is not on testnet any more. Nothing was sent.');
    progress.textContent = `Sending ${formatXlm(TEST_AMOUNT)}. This usually takes a few seconds...`;
    const receipt = await chain.pay(sender, envelope, TEST_AMOUNT);
    justSent = { envelope, hash: receipt.hash };
    location.hash = encodeClaim({ login, terms, envelope }, TESTNET);
  } finally {
    progress.replaceChildren();
  }
}

async function sendToFound(): Promise<void> {
  if (found) await sendTest(found.login, found.keys.ed25519, 'try-progress');
}

async function sendToTestKey(): Promise<void> {
  const text = input('test-key').value;
  if (/PRIVATE KEY/.test(text)) {
    input('test-key').value = '';
    throw new UserError('That is a PRIVATE key. Never paste it anywhere. Paste the line from the file that ends in .pub.');
  }
  const keys = parseKeys(text).ed25519;
  if (!keys.length) throw new UserError('This is not an ed25519 public key. It is one line that starts with ssh-ed25519.');
  await sendTest('', keys, 'test-key-progress');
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
onSubmit('test-key-form', 'test-key-problem', sendToTestKey);
onSubmit('destination-form', 'destination-problem', chooseDestination);
onSubmit('signature-form', 'signature-problem', checkPasted);
// A changed destination makes the text below it wrong, so hide it at once.
input('destination').addEventListener('input', () => ['sign', 'finish', 'valid'].forEach((id) => show(id, false)));
input('signature').addEventListener('input', () => show('valid', false));
$('shells').addEventListener('change', showCommand);
const onClick = (id: string, problemId: string, action: () => Promise<void>) =>
  $(id).addEventListener('click', (e) => void attempt(problemId, e.currentTarget as HTMLButtonElement, action));
onClick('try-send', 'try-problem', sendToFound);
onClick('steal', 'steal-problem', trySteal);
$('go-claim').addEventListener('click', () => {
  $('steps').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  input('destination').focus({ preventScroll: true });
});
$('throwaway').addEventListener('click', () => {
  // The secret key is dropped at once, so the test money ends there.
  input('destination').value = Keypair.random().publicKey();
  $<HTMLFormElement>('destination-form').requestSubmit();
});
$('copy-share').addEventListener('click', (e) => void copy(e.currentTarget as HTMLElement, $('share-link')));
$('download').addEventListener('click', download);
$('reload').addEventListener('click', () => claim && void refresh(claim));
$('copy-command').addEventListener('click', (e) => void copy(e.currentTarget as HTMLElement, $('command')));
$('copy-reply').addEventListener('click', (e) => void copy(e.currentTarget as HTMLElement, $('reply')));
$('submit').addEventListener('click', (e) => void attempt('submit-problem', e.currentTarget as HTMLButtonElement, submitClaim));
addEventListener('hashchange', route);
route();
