# Tozeck

[![CI](https://github.com/tolgastudent8-maker/tozeck/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tolgastudent8-maker/tozeck/actions/workflows/ci.yml)

**Pay a contributor in XLM by GitHub username. They claim it with the SSH key already on their profile. If nobody claims it, the money can go back to you.**

For open source maintainers and sponsors who want to pay someone whose Stellar address they don't have.

**[Try it with your own GitHub name](https://tolgastudent8-maker.github.io/tozeck/)** · [A claim on testnet](https://stellar.expert/explorer/testnet/tx/75c027f77a7940767d1a97fe22992c903dae93c7b4cc83b6020a05cd1b53efa9)

![A test payment on the web page: 5 XLM arrive in an envelope, a stranger's claim is rejected, the owner signs with ssh-keygen and gets the money](docs/claim.gif)

[Watch the video](https://youtu.be/x2kbWgtwPEs) (under two minutes)

1. **You send.** Tozeck reads the ed25519 keys on their GitHub profile and pays an *envelope*: a contract address that only those keys can open.
2. **They sign.** You post the claim link on their pull request. They sign a five-line text with `ssh-keygen`. Their private key stays on their computer.
3. **The contract pays.** One transaction deploys the envelope, verifies the SSH signature on-chain and pays. If the recipient's Stellar account does not exist, the payment creates it ([CAP-73](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0073.md), new in Protocol 26).

Not claimed by the deadline, which is 14 days unless you choose another? Then anyone can trigger the refund, and it can only go to the refund address you chose.

**Stellar testnet only. Not audited.**

## How to run

You need Node 22.18 or newer and `ssh-keygen` (part of OpenSSH). Rust and the Stellar CLI are not needed.

```
npm ci
npm run demo
```

In under a minute the demo pays two envelopes, claims one and refunds the other. It also sends three attempts to cheat, and the network records each refusal. It uses temporary accounts and a temporary SSH key, and does not touch your `~/.ssh` folder.

To run it with your own key: `npm run demo -- --me <your GitHub name> --key <path of your SSH key>`

To try the web page, open https://tolgastudent8-maker.github.io/tozeck/, or run `npm run web` for the same page on your computer. Enter a GitHub name and send 5 test XLM, then claim them. Without an ed25519 key on GitHub, the page shows how to use a throwaway one.

## On the ledger

These are our own test runs from 19 and 25 December 2026.

| what | transaction |
|---|---|
| payment to an envelope that had no contract yet | [2f674d03...](https://stellar.expert/explorer/testnet/tx/2f674d03c3a500ba74d0bc443c067592197be53b491ccc1a163a9e54f88cfc8f) |
| claim with an `ssh-keygen` signature: 5 XLM sent, 5 XLM received, the fee paid by someone else | [75c027f7...](https://stellar.expert/explorer/testnet/tx/75c027f77a7940767d1a97fe22992c903dae93c7b4cc83b6020a05cd1b53efa9) |
| claim on the web page | [ecffdc79...](https://stellar.expert/explorer/testnet/tx/ecffdc7967f874bcda0f4f1c18d307c178d3036db72bb74f638e65ffbd1f8428) |
| refund of an unclaimed envelope | [990200e4...](https://stellar.expert/explorer/testnet/tx/990200e4a51cfe4d05f2a0e349fe358b77447fa59125bada6170c698ddc9bb98) |
| **refused:** a genuine signature with a changed destination | [c8384410...](https://stellar.expert/explorer/testnet/tx/c83844101d4b44459d760781ce61cde6a15ae3bf749e573e2ab2d445163ed64f) |
| **refused:** a signature of another SSH key | [1269b02a...](https://stellar.expert/explorer/testnet/tx/1269b02afd0d85b27e20dccfb42b835420bcf71189bc23b6439c9069836886f0) |
| **refused:** a signature for another envelope | [3ce007e1...](https://stellar.expert/explorer/testnet/tx/3ce007e19cf0be3a282926cad8746fe021c1fc999c99d59210c7af0e9711e99b) |

Factory contract: [`CBUIJGOIBCLN7Z53R7GQGDUBMIFYAZIQ3LNQDCVKGO5LJMZFMXU7LIJO`](https://stellar.expert/explorer/testnet/contract/CBUIJGOIBCLN7Z53R7GQGDUBMIFYAZIQ3LNQDCVKGO5LJMZFMXU7LIJO). The contracts have no owner, fee, pause or upgrade function.

## Who it is for

Maintainers and sponsors who pay for contributions often know a GitHub name and nothing else. With Tozeck you pay now instead of waiting for an address. If they never claim it, the money can go back.

It is not for everyone:

- If you pay one person who answers you, ask for their address. That is simpler.
- It only reaches people with an **ed25519** SSH key on GitHub. `check owner/repo` tells you in advance who that is. You still have to ask everyone else.

How many people is that? Counted on 25 December 2026 with [research/key-share.ts](research/key-share.ts), which you can run again:

| people | have an ed25519 key on GitHub |
|---|---|
| recent pull request authors of six Stellar repositories | 39 of 66 |
| recent pull request authors of vite, ruff, home-assistant and godot | 85 of 194 |

The count cannot see whether someone still has the private key.

## Commands

```
node src/cli.ts check <user | owner/repo>     who can be paid
node src/cli.ts send <user> <amount>          pay; prints a claim link
node src/cli.ts claim <link>                  claim with your SSH key
node src/cli.ts submit <file>                 submit a claim somebody else signed
node src/cli.ts refund <link>                 return expired money
node src/cli.ts status <link>                 what is in the envelope
```

`node src/cli.ts --help` lists the options. `send` needs an account to pay from: `node src/cli.ts send --setup <file>` creates one on testnet.

Tozeck does not notify anyone. If you post the claim link on their pull request, GitHub does. The link alone opens nothing: only their SSH key can sign for it.

## How it works

1. The sender reads the recipient's public keys from `github.com/<user>.keys`.
2. The keys, the refund address and the deadline determine the address of the envelope. It can be computed and paid before any contract exists there.
3. The recipient signs a text with `ssh-keygen -Y sign`. It names the network, the envelope, the token and the destination.
4. Anyone can submit that signature. In one transaction the factory deploys the envelope, the envelope verifies the signature and the money moves.
5. From the deadline on, claims are refused and anyone can trigger the refund.

What Stellar contributes: contracts can verify ed25519 signatures natively, a contract address can be paid before the contract exists, and since Protocol 26 a payment from a contract can create the recipient's account.

The web page in `web/` is static and has no server of its own. It never asks for a secret key and loads no scripts from elsewhere. It sends test money only; to send from your own account, use the command line.

## Design decisions

- **Why an SSH key?** Many developers already have one on their GitHub profile. It lets them prove who they are without signing up for anything.
- **Why can't the sender cancel?** Otherwise the sender could take the money back while the recipient is claiming it. This way the recipient knows it stays there until the deadline.
- **Why does the factory compute the address?** The address follows from the keys, the refund address and the deadline. Whoever changes one of them gets a different address, not the money in this envelope.
- **Why not turn the SSH key into a Stellar account?** Both use ed25519, so it is possible. But the recipient would have to load their private SSH key into a wallet to use the money. Here it stays where it is.

## Similar projects

Pages read on 19 and 25 December 2026.

| project | what it does | difference |
|---|---|---|
| [Dotkeys](https://github.com/a252937166/dotkeys), also on Stellar and in this hackathon | pays a GitHub username; the recipient signs with `ssh-keygen` and gets a standing smart account, for XLM and test USDC | its README says it has no refunds or expiry yet; here unclaimed money can go back, and one transaction does the whole claim |
| Stellar [claimable balances](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances) | the network's own payment that waits for its recipient and can be taken back after a deadline | the sender must already know the recipient's Stellar address; here a GitHub name is enough |
| [Drips](https://docs.drips.network/get-support/claim-your-repository/) | holds money for a repository until its maintainers claim it; also runs the [Stellar Wave](https://www.drips.network/wave/stellar), where contributors share a monthly budget by points | claiming for a repository needs an Ethereum wallet, a `FUNDING.json` file and some ETH for the fee; Tozeck is for one person paying another directly |
| [Anyway](https://github.com/Shelflife-NG/send-anyway) and [LiXi](https://github.com/Tizun71/LiXi), also on Stellar and in this hackathon | send money with a claim link, to an email address or to whoever holds the link | here the link alone opens nothing; the claim needs a signature from an SSH key on the GitHub profile |
| [Fluence developer rewards](https://gist.github.com/folex/1323bcf2dd12d002916316cad466d519) | encrypts the key of a temporary Ethereum wallet to a person's GitHub SSH keys; they decrypt it and claim with a Merkle proof | there the SSH key decrypts; here it signs, and the contract verifies that signature |

We did not search everywhere, so there may be others.

## Limits

Security:

- **GitHub is trusted at the moment of sending.** Whoever controls the account's key list then can open the envelope. GitHub names can change hands.
- **Keys are fixed when you send.** A key added later cannot open the envelope. A key that is stolen, or deleted from GitHub, can still open it until the deadline, and the sender cannot cancel.
- **If both the claim link and the sender's record in `.envelopes/` are lost, the money is stuck.** They are the only places that hold the terms.
- **A signature is bound to its destination, not used up.** If more money arrives in the same envelope before the deadline, the same signature sends it to the same destination. Whoever signs two destinations and publishes both gets the one that is submitted first.
- **Check the `to:` line before you sign.** A malicious copy of this tool could show another destination. The signature uses its own namespace, so it is not valid for git or for logging in.
- With SSH agent forwarding switched on, the server you are logged in to can ask your agent for signatures.
- A claim publicly links a GitHub name to a Stellar address.

Function:

- Only native XLM, only testnet, at least 1 XLM per payment. A new account keeps 1 XLM as a reserve that cannot be spent.
- Only `ssh-ed25519` keys, at most 50 per envelope. RSA, ECDSA and hardware keys (`sk-`) do not work.
- A refund does not happen by itself. Someone has to trigger it.
- A claim cost 0.0040 XLM and a refund 0.0039 XLM on testnet on 25 December 2026, including the deployment of the envelope. On 19 December it was 0.021 XLM for each. Mainnet fees were not measured.

Not tested or not known:

- Nobody outside the project has used it yet. It is not known how many people would be willing to claim with an SSH key.
- Archived envelopes are covered by a contract test that emulates the network's automatic restoration. This was not tried on the live network.
- Typing the passphrase of a key by hand was not tested. Signing with such a key was, with the passphrase supplied by a helper program.

## Development

```
npm test                  unit tests, with real ssh-keygen signatures
npm run typecheck
npm run test:testnet      check, send, status, claim, submit and refund against testnet, about a minute
stellar contract build    must run before the contract tests
cargo test --workspace
npm run web               builds the web page and serves it locally
npm run deploy            deploys the committed wasm to testnet, without Rust
```

CI signs and runs the unit tests on Linux, macOS and Windows, with a key file and through ssh-agent, and checks the signatures made there with the contract tests. The demo and the testnet checks run on all three as well, started by hand.

Code: `contracts/` (envelope and factory), `src/core` (shared by the command line and the web page), `src/cli`, `web/`, `research/`, `deployments/testnet.json`. More for contributors and coding agents in [AGENTS.md](AGENTS.md).

A first throwaway version of the contracts was written on 19 December 2026, during the submission period, and rewritten in this repository.

## License

MIT
