// Envelope terms and the address they determine.
import { Address, StrKey, hash, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { fromHex, utf8 } from './bytes.ts';
import { UserError } from './errors.ts';
import { sortKeys } from './keys.ts';

export interface Terms {
  /** ed25519 keys as hex, in `sortKeys` order. */
  keys: string[];
  /** Where the money goes back to. */
  refund: string;
  /** Unix seconds. Claims stop and refunds start at this moment. */
  deadline: number;
}

/** Measured in the contract tests: 50 keys stay far below the network limits. */
export const MAX_KEYS = 50;
const LONGEST_SECONDS = 366 * 24 * 3600;

export function isAddress(value: string): boolean {
  return StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value);
}

export function checkAddress(value: string, what: string): string {
  if (isAddress(value)) return value;
  if (value.startsWith('M')) throw new UserError(`${what}: addresses starting with M are not supported, use the G address.`);
  if (value.startsWith('S')) throw new UserError(`${what}: that looks like a SECRET key. Never paste it anywhere. Use the address that starts with G.`);
  throw new UserError(`${what}: "${value}" is not a Stellar address. It starts with G or C and has 56 characters.`);
}

/** Structure only. A link may carry a deadline that has passed. */
export function checkTerms(terms: Terms): Terms {
  const { keys, refund, deadline } = terms;
  if (keys.length === 0) throw new UserError('There is no key that could open this envelope.');
  if (keys.length > MAX_KEYS) throw new UserError(`More than ${MAX_KEYS} ed25519 keys are not supported.`);
  if (!keys.every((k) => /^[0-9a-f]{64}$/.test(k)) || sortKeys(keys).join() !== keys.join()) {
    throw new UserError('The key list is malformed.');
  }
  checkAddress(refund, 'Refund address');
  if (!Number.isSafeInteger(deadline) || deadline <= 0) throw new UserError('The deadline is malformed.');
  return terms;
}

/** Checks that only matter before paying. The contract accepts anything, so this must not. */
export function checkTermsBeforePaying(terms: Terms, now: number): Terms {
  checkTerms(terms);
  if (terms.deadline <= now) throw new UserError('The deadline is in the past.');
  if (terms.deadline > now + LONGEST_SECONDS) throw new UserError('The deadline is more than a year away.');
  return terms;
}

/** The terms as contract arguments, in the order the factory takes them. */
export function termsToScVals({ keys, refund, deadline }: Terms): xdr.ScVal[] {
  return [
    xdr.ScVal.scvVec(keys.map((k) => xdr.ScVal.scvBytes(fromHex(k)))),
    new Address(refund).toScVal(),
    nativeToScVal(BigInt(deadline), { type: 'u64' }),
  ];
}

/** Same result as the factory's `address`, computed without asking the network. */
export function envelopeAddress(terms: Terms, factory: string, networkPassphrase: string): string {
  const salt = hash(xdr.ScVal.scvVec(termsToScVals(terms)).toXDR());
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(utf8(networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(factory).toScAddress(), salt }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}
