// XLM amounts as whole stroops (1 XLM = 10,000,000 stroops).
import { UserError } from './errors.ts';

export const XLM = 10_000_000n;
/** A new account must hold 1 XLM, so a smaller payment could not create one. */
export const MIN_AMOUNT = XLM;

export function parseXlm(text: string): bigint {
  const match = /^(\d{1,10})(?:\.(\d{1,7}))?$/.exec(text);
  if (!match) throw new UserError(`"${text}" is not an amount. Write it like 5 or 2.5 (XLM).`);
  return BigInt(match[1]!) * XLM + BigInt((match[2] ?? '').padEnd(7, '0'));
}

export function formatXlm(stroops: bigint): string {
  const fraction = (stroops % XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return `${stroops / XLM}${fraction && `.${fraction}`} XLM`;
}
