// The sender's copy of every envelope. Without the claim link or this file nobody can
// rebuild the terms, and the money would stay locked. Holds no secrets.
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from '../core/errors.ts';

export const RECORDS_DIR = fileURLToPath(new URL('../../.envelopes', import.meta.url));

export interface PaymentRecord {
  /** `sending` stays if the program was interrupted or never heard back. */
  status: 'sending' | 'paid' | 'failed' | 'unknown';
  login: string;
  amount: string;
  refund: string;
  deadline: string;
  envelope: string;
  link: string;
  transaction: string;
  createdAt: string;
}

const content = (record: PaymentRecord) => `${JSON.stringify(record, null, 2)}\n`;

/** Creates the record and makes sure it is on disk. Throws if it is not. */
export function createRecord(record: PaymentRecord, dir = RECORDS_DIR): string {
  const file = path.join(dir, `${record.envelope}-${record.transaction.slice(0, 8)}.json`);
  try {
    mkdirSync(dir, { recursive: true });
    const handle = openSync(file, 'wx');
    try {
      writeFileSync(handle, content(record));
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    return file;
  } catch {
    throw new UserError(`Could not save the payment record to ${file}. Nothing was sent.`);
  }
}

export function updateRecord(file: string, record: PaymentRecord): void {
  writeFileSync(`${file}.tmp`, content(record));
  renameSync(`${file}.tmp`, file);
}
