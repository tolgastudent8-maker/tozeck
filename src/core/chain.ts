// Everything that talks to Stellar testnet.
import { Account, Address, Contract, Keypair, StrKey, Transaction, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { MIN_AMOUNT } from './amount.ts';
import { toHex } from './bytes.ts';
import type { Deployment } from './deployment.ts';
import { ServiceError, UserError } from './errors.ts';
import type { SignedClaim } from './link.ts';
import { type Terms, termsToScVals } from './terms.ts';

export const DEFAULT_RPC_URL = 'https://soroban-testnet.stellar.org';
const FRIENDBOT_URL = 'https://friendbot.stellar.org';
const TX_SECONDS = 60;
const MAX_INCLUSION_FEE = '100000';

export const txUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const contractUrl = (id: string): string => `https://stellar.expert/explorer/testnet/contract/${id}`;
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface EnvelopeState {
  balance: bigint;
  /** True once someone claimed or refunded it for the first time. */
  opened: boolean;
  /** Ledger time in unix seconds. The contract uses this clock, not the local one. */
  now: number;
}

export type Phase = 'empty' | 'opened' | 'claimable' | 'refundable';

export function phase(state: EnvelopeState, deadline: number): Phase {
  if (state.balance === 0n) return state.opened ? 'opened' : 'empty';
  return state.now < deadline ? 'claimable' : 'refundable';
}

export interface Receipt {
  hash: string;
  /** Network fee in stroops. The submitter pays it, it never comes out of the envelope. */
  fee: bigint;
}

/** The network may or may not have executed this transaction. Never retry it blindly. */
export class UnknownOutcomeError extends ServiceError {
  override name = 'UnknownOutcomeError';
  readonly hash: string;

  constructor(hash: string) {
    super(`The network did not confirm the transaction in time. It may still have gone through.\nDo not send it again before checking: ${txUrl(hash)}`);
    this.hash = hash;
  }
}

const CONTRACT_ERRORS: Record<string, string> = {
  '1': 'The deadline has passed, so this envelope can only be refunded.',
  '2': 'The deadline has not passed yet, so this envelope cannot be refunded.',
  '3': 'This key is not one of the keys of the envelope.',
  '4': 'The envelope is empty.',
};

export type Simulation = { ok: true; value: unknown } | { ok: false; error: string };

export class Chain {
  readonly server: rpc.Server;
  readonly deployment: Deployment;

  constructor(deployment: Deployment, rpcUrl: string = DEFAULT_RPC_URL) {
    this.deployment = deployment;
    this.server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });
  }

  async now(): Promise<number> {
    return Number((await this.#rpc(() => this.server.getLatestLedger())).closeTime);
  }

  async envelopeState(envelope: string): Promise<EnvelopeState> {
    const [balance, entries, now] = await Promise.all([
      this.balance(envelope),
      this.#rpc(() => this.server.getLedgerEntries(new Contract(envelope).getFootprint())),
      this.now(),
    ]);
    return { balance, opened: entries.entries.length > 0, now };
  }

  async contractExists(id: string): Promise<boolean> {
    return (await this.#rpc(() => this.server.getLedgerEntries(new Contract(id).getFootprint()))).entries.length > 0;
  }

  /** XLM held by an account or a contract. A missing account holds nothing. */
  async balance(address: string): Promise<bigint> {
    if (!StrKey.isValidContract(address) && !(await this.accountExists(address))) return 0n;
    const result = await this.simulate(this.deployment.token, 'balance', [new Address(address).toScVal()]);
    if (!result.ok) throw new ServiceError(`Could not read the balance: ${result.error}`);
    return result.value as bigint;
  }

  async accountExists(address: string): Promise<boolean> {
    const key = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() }),
    );
    return (await this.#rpc(() => this.server.getLedgerEntries(key))).entries.length > 0;
  }

  /** Pays an address. `beforeSend` gets the transaction hash and can still stop the payment. */
  pay(from: Keypair, to: string, amount: bigint, beforeSend?: (hash: string) => void): Promise<Receipt> {
    const args = [new Address(from.publicKey()).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: 'i128' })];
    return this.#send(from, new Contract(this.deployment.token).call('transfer', ...args), beforeSend);
  }

  #claimArgs({ claim, to, signature }: SignedClaim): xdr.ScVal[] {
    return [
      ...termsToScVals(claim.terms),
      new Address(this.deployment.token).toScVal(),
      new Address(to).toScVal(),
      nativeToScVal(signature.keyIndex, { type: 'u32' }),
      xdr.ScVal.scvBytes(signature.signature),
    ];
  }

  /** Runs a claim without sending it. */
  simulateClaim(signed: SignedClaim): Promise<Simulation> {
    return this.simulate(this.deployment.factory, 'claim', this.#claimArgs(signed));
  }

  async claim(feePayer: Keypair, signed: SignedClaim): Promise<Receipt> {
    await this.checkDestination(signed.to, (await this.envelopeState(signed.claim.envelope)).balance);
    return this.#send(feePayer, new Contract(this.deployment.factory).call('claim', ...this.#claimArgs(signed)));
  }

  /**
   * Puts a claim on the ledger that the contract has to refuse, and returns its transaction.
   * Simulation would stop it before that, so it borrows the resources of the genuine claim.
   */
  async sendRefusedClaim(feePayer: Keypair, genuine: SignedClaim, forged: SignedClaim): Promise<string> {
    const factory = new Contract(this.deployment.factory);
    const draft = async (signed: SignedClaim) =>
      this.#build(await this.#rpc(() => this.server.getAccount(feePayer.publicKey())), factory.call('claim', ...this.#claimArgs(signed)));
    const allowed = await draft(genuine);
    const simulated = await this.#rpc(() => this.server.simulateTransaction(allowed));
    if (rpc.Api.isSimulationError(simulated)) throw rejected(simulated.error);
    const tx = rpc.assembleTransaction(await draft(forged), simulated).build();
    tx.sign(feePayer);
    const hash = toHex(tx.hash());
    const sent = await this.#rpc(() => this.server.sendTransaction(tx));
    if (sent.status === 'ERROR') throw new ServiceError('The network did not take the transaction, so it says nothing about the contract. Try again.');
    const seen = await this.server.pollTransaction(hash, { attempts: 30 });
    if (seen.status !== 'FAILED') throw new ServiceError(`Expected a refusal on the ledger, but got ${seen.status}: ${txUrl(hash)}`);
    return hash;
  }

  refund(feePayer: Keypair, terms: Terms): Promise<Receipt> {
    const args = [...termsToScVals(terms), new Address(this.deployment.token).toScVal()];
    return this.#send(feePayer, new Contract(this.deployment.factory).call('refund', ...args));
  }

  async checkDestination(to: string, balance: bigint): Promise<void> {
    if (balance > 0n && balance < MIN_AMOUNT && !StrKey.isValidContract(to) && !(await this.accountExists(to))) {
      throw new UserError('The destination account does not exist yet, and creating one needs at least 1 XLM. Use an existing account. The money stays in the envelope.');
    }
  }

  async simulate(contract: string, method: string, args: xdr.ScVal[]): Promise<Simulation> {
    // Simulation does not need a real account.
    const source = new Account(Keypair.random().publicKey(), '0');
    const tx = this.#build(source, new Contract(contract).call(method, ...args));
    const result = await this.#rpc(() => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(result)) return { ok: false, error: hostError(result.error) };
    return { ok: true, value: result.result && scValToNative(result.result.retval) };
  }

  /** A new account with test XLM, for fees. Its key only lives in memory. */
  async temporaryAccount(): Promise<Keypair> {
    const account = Keypair.random();
    await this.fund(account.publicKey());
    return account;
  }

  async fund(address: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(`${FRIENDBOT_URL}/?addr=${address}`, { signal: AbortSignal.timeout(30_000) });
        if (response.ok) return;
      } catch {
        // Retried below.
      }
      if (attempt === 4) throw new ServiceError('Friendbot, the service that hands out test XLM, is not answering. Try again in a few minutes.');
      await sleep(1500 * attempt);
    }
  }

  #build(source: Account, operation: xdr.Operation, data?: xdr.SorobanTransactionData): Transaction {
    const builder = new TransactionBuilder(source, { fee: MAX_INCLUSION_FEE, networkPassphrase: this.deployment.networkPassphrase })
      .addOperation(operation)
      .setTimeout(TX_SECONDS);
    return (data ? builder.setSorobanData(data) : builder).build();
  }

  /** Any single Soroban operation. Used to deploy. */
  send(signer: Keypair, operation: xdr.Operation, data?: xdr.SorobanTransactionData): Promise<Receipt> {
    return this.#send(signer, operation, undefined, data);
  }

  async #send(signer: Keypair, operation: xdr.Operation, beforeSend?: (hash: string) => void, data?: xdr.SorobanTransactionData): Promise<Receipt> {
    if (!(await this.accountExists(signer.publicKey()))) {
      throw new UserError(`The paying account ${signer.publicKey()} does not exist on ${this.deployment.network}.`);
    }
    const source = await this.#rpc(() => this.server.getAccount(signer.publicKey()));
    const draft = this.#build(source, operation, data);
    const simulated = await this.#rpc(() => this.server.simulateTransaction(draft));
    if (rpc.Api.isSimulationError(simulated)) throw rejected(simulated.error);
    const tx = rpc.assembleTransaction(draft, simulated).build();
    tx.sign(signer);
    const hash = toHex(tx.hash());
    const expires = Number(tx.timeBounds!.maxTime);
    beforeSend?.(hash);

    // From here on the transaction may have reached the network, so a failure to hear back
    // is not a failure to pay. The same signed transaction can safely be sent twice.
    for (let attempt = 0; attempt < 5; attempt++) {
      const sent = await this.server.sendTransaction(tx).catch(() => null);
      // Only the first answer proves that it never ran. A later one may refuse a second copy.
      if (sent?.status === 'ERROR' && attempt === 0) throw new UserError(`The network refused the transaction before running it: ${txUrl(hash)}`);
      if (sent && sent.status !== 'TRY_AGAIN_LATER') break;
      await sleep(2000);
    }
    return this.#outcome(hash, expires);
  }

  async #outcome(hash: string, expires: number): Promise<Receipt> {
    const giveUp = Date.now() + (TX_SECONDS + 60) * 1000;
    while (Date.now() < giveUp) {
      const seen = await this.server.getTransaction(hash).catch(() => null);
      if (seen?.status === 'SUCCESS') return { hash, fee: BigInt(seen.resultXdr.feeCharged.toString()) };
      if (seen?.status === 'FAILED') throw new UserError(`The transaction failed and moved no money: ${txUrl(hash)}`);
      // Once a ledger closed after the time limit without it, it can never be executed.
      if (seen && Number(seen.latestLedgerCloseTime) > expires) {
        throw new UserError('The network was too busy and the transaction expired. No money moved. You can try again.');
      }
      await sleep(1000);
    }
    throw new UnknownOutcomeError(hash);
  }

  async #rpc<T>(call: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await call();
      } catch (cause) {
        if (attempt === 3) {
          throw new ServiceError('The Stellar RPC server is not answering, so the state of the money is unknown. Try again, or set STELLAR_RPC_URL to another testnet server.', { cause });
        }
        await sleep(500 * attempt);
      }
    }
  }
}

/** "Error(Contract, #2)" out of a long simulation trace. The innermost contract error wins. */
function hostError(trace: string): string {
  const all = trace.match(/Error\(\w+, #?\w+\)/g) ?? [];
  return all.find((e) => e.startsWith('Error(Contract')) ?? all.find((e) => e.startsWith('Error(Crypto')) ?? all[0] ?? trace.split('\n')[0]!;
}

function rejected(trace: string): UserError {
  const error = hostError(trace);
  const code = /Error\(Contract, #(\d+)\)/.exec(error)?.[1];
  // Codes 1-4 belong to the envelope; the XLM contract uses 10 for a missing balance.
  const text = code === '10' ? 'The paying account does not have enough XLM.' : code && CONTRACT_ERRORS[code];
  return new UserError(`${text ?? `The contract refused this: ${error}.`} Nothing was sent.`);
}
