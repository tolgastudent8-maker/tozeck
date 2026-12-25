// Commands that work on an existing envelope: status, claim, submit, refund.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { formatXlm } from '../core/amount.ts';
import { type Chain, contractUrl, phase, txUrl } from '../core/chain.ts';
import { UserError } from '../core/errors.ts';
import { type Claim, type SignedClaim, claimTextFor, decodeClaim, decodeReply, signedClaim } from '../core/link.ts';
import { claimText } from '../core/sshsig.ts';
import { EXCHANGE_WARNING, describeState, formatTime } from '../core/text.ts';
import { createAccountFile, feePayer } from './accounts.ts';
import { signCommand, signText } from './ssh.ts';
import { type Ask, print, printFields } from './terminal.ts';

export async function status(link: string, chain: Chain): Promise<void> {
  const claim = decodeClaim(link, chain.deployment);
  const state = await chain.envelopeState(claim.envelope);
  print(describeState(state, claim.terms.deadline));
  printFields([
    ['for', `${claim.login ? `github.com/${claim.login}` : 'a pasted test key'} (${claim.terms.keys.length} key(s))`],
    ['deadline', formatTime(claim.terms.deadline)],
    ['then back to', claim.terms.refund],
    ['envelope', contractUrl(claim.envelope)],
  ]);
}

async function requirePhase(claim: Claim, chain: Chain, wanted: 'claimable' | 'refundable'): Promise<bigint> {
  const state = await chain.envelopeState(claim.envelope);
  const text = describeState(state, claim.terms.deadline);
  if (phase(state, claim.terms.deadline) !== wanted) {
    const early = wanted === 'refundable' && state.balance > 0n;
    throw new UserError(`${text}${early ? ' It cannot be refunded before that.' : ''}`);
  }
  print(text);
  return state.balance;
}

export interface ClaimOptions {
  link: string;
  to?: string | undefined;
  key?: string | undefined;
  newAccount?: string | undefined;
  print?: boolean | undefined;
}

export async function claim(options: ClaimOptions, chain: Chain, ask: Ask): Promise<void> {
  const target = decodeClaim(options.link, chain.deployment);
  if (options.print) {
    if (!options.to) throw new UserError('--print also needs --to <your Stellar address>.');
    return printInstructions(target, options.to, chain);
  }
  const balance = await requirePhase(target, chain, 'claimable');

  let to = options.to;
  if (options.newAccount) {
    if (to) throw new UserError('Use either --to or --new-account, not both.');
    to = createAccountFile(options.newAccount);
  } else if (!to) {
    print(`\nWhere should the money go? ${EXCHANGE_WARNING}`);
    print('No Stellar account yet? Stop here (Ctrl+C) and run the same command with --new-account <file>.');
    to = await ask('Your Stellar address: ');
  }
  const text = claimTextFor(target, to, chain.deployment);
  await chain.checkDestination(to, balance);

  print('\nYour SSH key will sign this text. It is only valid for this envelope and this destination:\n');
  print(claimText(text));
  const key = options.key ?? (await ask('Path of your private SSH key (it is handed to ssh-keygen, this tool does not open it): '));
  if (!key) throw new UserError('No key given. Nothing was sent.');
  const armored = signText(key, claimText(text));
  await submitSigned(await signedClaim(target, to, armored, chain.deployment), chain);
}

function printInstructions(target: Claim, to: string, chain: Chain): void {
  print(`Save exactly this text as claim.txt. Every line, also the last one, ends with a single LF:\n`);
  print(claimText(claimTextFor(target, to, chain.deployment)));
  print(`Sign it. This creates claim.txt.sig:\n\n  ${signCommand('<path of your SSH key>', 'claim.txt')}\n`);
  print(`Then anyone can submit it:\n\n  node src/cli.ts submit "<claim link>" --to ${to} --signature claim.txt.sig`);
}

export interface SubmitOptions {
  /** A claim link (with --to and --signature), or a file that holds a whole signed claim. */
  input: string;
  to?: string | undefined;
  signature?: string | undefined;
}

export async function submit({ input, to, signature }: SubmitOptions, chain: Chain): Promise<void> {
  let signed: SignedClaim;
  if (to && signature) {
    signed = await signedClaim(decodeClaim(input, chain.deployment), to, readText(signature), chain.deployment);
  } else if (to || signature) {
    throw new UserError('--to and --signature belong together.');
  } else {
    signed = await decodeReply(readText(input), chain.deployment);
  }
  print(`The signature is valid for the destination ${signed.to}.`);
  await requirePhase(signed.claim, chain, 'claimable');
  await submitSigned(signed, chain);
}

function readText(file: string): string {
  try {
    return readFileSync(file === '-' ? 0 : path.resolve(file), 'utf8');
  } catch {
    throw new UserError(`Could not read ${file}.`);
  }
}

async function submitSigned(signed: SignedClaim, chain: Chain): Promise<void> {
  const payer = await feePayer(chain);
  print('Submitting...');
  const receipt = await chain.claim(payer, signed);
  print(`\nClaimed. The money is at ${signed.to}`);
  print(`Network fee ${formatXlm(receipt.fee)}, paid by the submitting account.\n  ${txUrl(receipt.hash)}`);
}

export async function refund(link: string, chain: Chain): Promise<void> {
  const target = decodeClaim(link, chain.deployment);
  await requirePhase(target, chain, 'refundable');
  const receipt = await chain.refund(await feePayer(chain), target.terms);
  print(`\nRefunded to ${target.terms.refund}`);
  print(`Network fee ${formatXlm(receipt.fee)}, paid by the submitting account.\n  ${txUrl(receipt.hash)}`);
}
