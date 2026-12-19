import { createInterface } from 'node:readline/promises';
import { UserError } from '../core/errors.ts';

export type Ask = (question: string) => Promise<string>;

/** Asks one question. The terminal is released afterwards, so ssh-keygen can use it. */
export const ask: Ask = async (question) => {
  if (!process.stdin.isTTY) {
    throw new UserError(`This needs an answer, but there is no terminal to ask on: "${question.trim()}" Pass it as an option instead.`);
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await terminal.question(question)).trim();
  } finally {
    terminal.close();
  }
};

export const print = (text = ''): void => console.log(text);

export function printFields(fields: [string, string][]): void {
  const width = Math.max(...fields.map(([name]) => name.length));
  for (const [name, value] of fields) print(`  ${name.padEnd(width)}  ${value}`);
}
