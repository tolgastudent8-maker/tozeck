// Command line entry point: node src/cli.ts <command>
import { parseArgs } from 'node:util';
import { createAccountFile, senderAccount } from './cli/accounts.ts';
import { check } from './cli/check.ts';
import { demo } from './cli/demo.ts';
import { claim, refund, status, submit } from './cli/envelope.ts';
import { send } from './cli/send.ts';
import { ask, print } from './cli/terminal.ts';
import { NAME } from './core/brand.ts';
import { Chain } from './core/chain.ts';
import { TESTNET } from './core/deployment.ts';
import { UserError } from './core/errors.ts';
import { lookup } from './core/github.ts';

const HELP = `${NAME}: send XLM to a GitHub user, who claims it with an SSH key. Stellar testnet only.

  node src/cli.ts demo                            run everything once on testnet
        --me <your GitHub name> --key <path>      the same with your own SSH key
  node src/cli.ts check <user | owner/repo>       who can be paid (read only)
  node src/cli.ts send <user> <amount>            pay; prints a claim link
        --refund <address>                        default: the sending account
        --days <n> | --until <2027-01-31T18:00Z>  deadline, default 14 days
        --yes                                     do not ask for confirmation
  node src/cli.ts send --setup <file>             create a testnet account to send from
  node src/cli.ts claim <link>                    claim with your SSH key
        --to <address> | --new-account <file>     where the money goes
        --key <path>                              your SSH key, opened by ssh-keygen only
        --print                                   only show the text and the command to sign it
  node src/cli.ts submit <file | ->               submit a claim somebody else signed
  node src/cli.ts submit <link> --to <address> --signature <file>
  node src/cli.ts refund <link>                   return expired money to the refund address
  node src/cli.ts status <link>                   what is in the envelope

Put links in quotes. Environment variables are described in .env.example.`;

const OPTIONS = {
  refund: { type: 'string' },
  days: { type: 'string' },
  until: { type: 'string' },
  yes: { type: 'boolean' },
  setup: { type: 'string' },
  to: { type: 'string' },
  key: { type: 'string' },
  'new-account': { type: 'string' },
  print: { type: 'boolean' },
  signature: { type: 'string' },
  me: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

type Option = keyof typeof OPTIONS;

const ALLOWED: Record<string, { arguments: [number, number]; options: Option[] }> = {
  demo: { arguments: [0, 0], options: ['me', 'key'] },
  check: { arguments: [1, 1], options: [] },
  send: { arguments: [0, 2], options: ['refund', 'days', 'until', 'yes', 'setup'] },
  claim: { arguments: [1, 1], options: ['to', 'key', 'new-account', 'print'] },
  submit: { arguments: [1, 1], options: ['to', 'signature'] },
  refund: { arguments: [1, 1], options: [] },
  status: { arguments: [1, 1], options: [] },
};

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv);
  const [command, ...args] = positionals;
  if (!command || values.help) return print(HELP);
  const allowed = Object.hasOwn(ALLOWED, command) ? ALLOWED[command] : undefined;
  if (!allowed) throw new UserError(`There is no command "${command}". See: node src/cli.ts --help`);
  const extra = (Object.keys(values) as Option[]).find((o) => !allowed.options.includes(o));
  if (extra) throw new UserError(`"${command}" has no option --${extra}. See: node src/cli.ts --help`);
  const [least, most] = allowed.arguments;
  if (args.length < least || args.length > most) {
    throw new UserError(`"${command}" was called with the wrong number of arguments. See: node src/cli.ts --help`);
  }

  const chain = new Chain(TESTNET, process.env['STELLAR_RPC_URL'] || undefined);
  const [first = '', second = ''] = args;
  switch (command) {
    case 'demo':
      return demo(values, chain);
    case 'check':
      return check(first);
    case 'send': {
      if (values.setup) return setUpSender(values.setup, chain);
      if (args.length !== 2) throw new UserError('Write the GitHub user and the amount: node src/cli.ts send <user> <amount>');
      await send({ ...values, login: first, amount: second }, { chain, sender: senderAccount, lookup, ask });
      return;
    }
    case 'claim':
      return claim({ ...values, link: first, newAccount: values['new-account'] }, chain, ask);
    case 'submit':
      return submit({ ...values, input: first }, chain);
    case 'refund':
      return refund(first, chain);
    case 'status':
      return status(first, chain);
  }
}

async function setUpSender(file: string, chain: Chain): Promise<void> {
  const address = createAccountFile(file);
  await chain.fund(address);
  print('It holds 10,000 test XLM. Now set STELLAR_SENDER_SECRET_FILE to the path of that file.');
}

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    throw new UserError((error as Error).message);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof UserError) console.error(`\n${error.message}`);
  else console.error('\nUnexpected error, please report it:', error);
  process.exitCode = 1;
});
