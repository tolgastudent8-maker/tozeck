import { type Keypair, StrKey } from '@stellar/stellar-sdk';
import { MIN_AMOUNT, formatXlm, parseXlm } from '../core/amount.ts';
import { type Chain, type Receipt, UnknownOutcomeError, contractUrl, txUrl } from '../core/chain.ts';
import { UserError } from '../core/errors.ts';
import { LOOKUP_TEXT, type Lookup } from '../core/github.ts';
import { fingerprint } from '../core/keys.ts';
import { type Claim, claimLink } from '../core/link.ts';
import { keyBytes } from '../core/sshsig.ts';
import { checkAddress, checkTermsBeforePaying, envelopeAddress } from '../core/terms.ts';
import { formatDuration, formatTime } from '../core/text.ts';
import { type PaymentRecord, createRecord, updateRecord } from './records.ts';
import { type Ask, print, printFields } from './terminal.ts';

export interface SendOptions {
  login: string;
  amount: string;
  /** Defaults to the sending account. */
  refund?: string | undefined;
  days?: string | undefined;
  until?: string | undefined;
  yes?: boolean | undefined;
}

/** Everything `send` touches outside itself, so that tests can watch the order of steps. */
export interface SendDeps {
  chain: Chain;
  sender: () => Keypair;
  lookup: (login: string) => Promise<Lookup>;
  ask: Ask;
  recordsDir?: string;
}

const DEFAULT_DAYS = '14';

export function parseDeadline({ days, until }: Pick<SendOptions, 'days' | 'until'>, now: number): number {
  if (days && until) throw new UserError('Use either --days or --until, not both.');
  if (until) {
    const time = Date.parse(until);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?(Z|[+-]\d\d:\d\d)$/.test(until) || Number.isNaN(time)) {
      throw new UserError(`"${until}" is not a time with a time zone, like 2027-01-31T18:00Z.`);
    }
    return Math.floor(time / 1000);
  }
  const count = days ?? DEFAULT_DAYS;
  if (!/^[1-9]\d{0,2}$/.test(count)) throw new UserError(`"${count}" is not a whole number of days.`);
  return now + Number(count) * 24 * 3600;
}

export async function send(options: SendOptions, deps: SendDeps): Promise<Claim> {
  const { chain } = deps;
  const amount = parseXlm(options.amount);
  if (amount < MIN_AMOUNT) {
    throw new UserError('The smallest amount is 1 XLM: a recipient without an account could not receive less. 5 XLM or more is better, because 1 XLM stays locked in a new account.');
  }
  const person = await deps.lookup(options.login);
  if (person.status !== 'payable') {
    throw new UserError(`${person.login} ${LOOKUP_TEXT[person.status]}, so nobody could open the envelope. Nothing was sent.`);
  }

  const sender = deps.sender();
  const refund = checkAddress(options.refund ?? sender.publicKey(), 'Refund address');
  if (!StrKey.isValidContract(refund) && !(await chain.accountExists(refund))) {
    throw new UserError(`The refund address ${refund} does not exist on ${chain.deployment.network}. Nothing was sent.`);
  }

  const now = await chain.now();
  const terms = checkTermsBeforePaying({ keys: person.keys.ed25519, refund, deadline: parseDeadline(options, now) }, now);
  const { factory, networkPassphrase } = chain.deployment;
  // Without the factory the money could be neither claimed nor refunded.
  if (!(await chain.contractExists(factory))) {
    throw new UserError(`The factory contract ${factory} is not on ${chain.deployment.network}. Nothing was sent.`);
  }
  const claim: Claim = { login: person.login, terms, envelope: envelopeAddress(terms, factory, networkPassphrase) };
  const link = claimLink(claim, chain.deployment);

  print('You are about to send, on Stellar testnet:\n');
  const prints = await Promise.all(terms.keys.map((k) => fingerprint(keyBytes(k))));
  printFields([
    ['amount', formatXlm(amount)],
    ['network fee', 'paid on top by the sending account, usually below 0.1 XLM'],
    ['to', `github.com/${person.login}`],
    ...prints.map((p, i): [string, string] => [i ? '' : 'opens with', p]),
    ['deadline', `${formatTime(terms.deadline)}, in ${formatDuration(terms.deadline - now)}`],
    ['then back to', refund],
    ['envelope', claim.envelope],
  ]);
  print('\nYou cannot cancel this before the deadline. Any of the keys above can open it until then,');
  print('even if it is removed from GitHub later.\n');
  if (!options.yes && (await deps.ask('Type "yes" to send: ')) !== 'yes') {
    throw new UserError('Cancelled. Nothing was sent.');
  }

  let file = '';
  const record: PaymentRecord = {
    status: 'sending',
    login: person.login,
    amount: formatXlm(amount),
    refund,
    deadline: formatTime(terms.deadline),
    envelope: claim.envelope,
    link,
    transaction: '',
    createdAt: new Date().toISOString(),
  };
  // Runs after the transaction is signed and before it is sent. If the record cannot be
  // saved, this throws and no money moves.
  const save = (hash: string) => {
    record.transaction = hash;
    file = createRecord(record, deps.recordsDir);
  };
  // The money may be gone already, so a full disk must not hide the link or the real error.
  const mark = (status: PaymentRecord['status']) => {
    try {
      updateRecord(file, { ...record, status });
    } catch {
      print(`\nWarning: ${file} could not be updated and still says "sending".`);
    }
  };
  let receipt: Receipt;
  try {
    receipt = await chain.pay(sender, claim.envelope, amount, save);
  } catch (error) {
    const unknown = error instanceof UnknownOutcomeError;
    if (file) mark(unknown ? 'unknown' : 'failed');
    if (unknown) print(`\nThe details are saved in ${file}. Check with: node src/cli.ts status "${link}"`);
    throw error;
  }
  print(`\nSent ${formatXlm(amount)} (network fee ${formatXlm(receipt.fee)}).`);
  print(`  ${txUrl(receipt.hash)}`);
  print(`  ${contractUrl(claim.envelope)}`);
  print(`\nGive this claim link to ${person.login}, for example in a comment on their pull request.`);
  print(`Only their SSH key can open it:\n\n${link}\n`);
  mark('paid');
  print(`A copy is in ${file}.`);
  print('If both the link and that file are lost, the money can be neither claimed nor refunded.');
  return claim;
}
