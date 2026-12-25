# Tozeck

Send XLM to a GitHub user. They claim it with the SSH key they already have, without signing up anywhere first. If they don't claim it in time, the money goes back to the refund address you chose when you sent it.

**Stellar testnet only. Not audited.**

```
[ 12 s] Three attempts to cheat, sent straight to the contract (simulated, not written to the ledger)
  REJECTED  changed destination            Error(Crypto, InvalidInput)
  REJECTED  another SSH key                Error(Crypto, InvalidInput)
  REJECTED  another envelope's signature   Error(Crypto, InvalidInput)
  envelope still holds 5 XLM

[ 13 s] The genuine signature: deploy, verify, pay and create the account in one transaction
  claimed  https://stellar.expert/explorer/testnet/tx/75c027f77a7940767d1a97fe22992c903dae93c7b4cc83b6020a05cd1b53efa9
  submitted by an unrelated account, which paid the 0.0209602 XLM fee
  recipient now exists and has 5 XLM (1 XLM of it is the reserve of a new account)
```

## How to run

You need Node 22.18 or newer and `ssh-keygen` (part of OpenSSH). Rust and the Stellar CLI are not needed.

```
npm ci
npm run demo
```

On 19 December 2026 the demo took between 43 and 49 seconds on Windows, macOS and Linux. It uses temporary accounts and a temporary SSH key, and does not touch your `~/.ssh` folder.

| what | contract ID / transaction | link |
|---|---|---|
| factory contract | `CBUIJGOIBCLN7Z53R7GQGDUBMIFYAZIQ3LNQDCVKGO5LJMZFMXU7LIJO` | [open](https://stellar.expert/explorer/testnet/contract/CBUIJGOIBCLN7Z53R7GQGDUBMIFYAZIQ3LNQDCVKGO5LJMZFMXU7LIJO) |
| payment to an envelope that has no contract yet | `2f674d03...` | [open](https://stellar.expert/explorer/testnet/tx/2f674d03c3a500ba74d0bc443c067592197be53b491ccc1a163a9e54f88cfc8f) |
| claim with an `ssh-keygen` signature | `75c027f7...` | [open](https://stellar.expert/explorer/testnet/tx/75c027f77a7940767d1a97fe22992c903dae93c7b4cc83b6020a05cd1b53efa9) |
| refund of an unclaimed envelope | `990200e4...` | [open](https://stellar.expert/explorer/testnet/tx/990200e4a51cfe4d05f2a0e349fe358b77447fa59125bada6170c698ddc9bb98) |

## Who it is for

Open source maintainers and sponsors who pay for contributions. Today they collect an address from every contributor and cannot pay the ones who don't answer. Asking for an address takes a minute; whether an answer comes is the uncertain part. Here the payment leaves without waiting, and if nobody claims it, its way back is already fixed.

It is not for everyone:

- If you pay one person who answers you, ask for their address. That is simpler.
- It only reaches people with an **ed25519** SSH key on GitHub. `check owner/repo` tells you in advance who that is. You still have to ask everyone else.

How many people is that? Counted on 19 December 2026 with [research/key-share.ts](research/key-share.ts):

| people | have an ed25519 key on GitHub |
|---|---|
| recent pull request authors of six Stellar repositories | 42 of 68 |
| recent pull request authors of vite, ruff, home-assistant and godot | 63 of 160 |
| owners of public repositories entered in this hackathon | 15 of 114 |

The count cannot see keys that were never uploaded to GitHub, nor whether someone still has the private key.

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

You have to give the claim link to the recipient yourself. Nobody is notified.

## How it works

1. The sender reads the recipient's public keys from `github.com/<user>.keys`.
2. The keys, the refund address and the deadline determine a contract address, the *envelope*. It can be computed and paid before any contract exists there.
3. The recipient signs a five-line text with `ssh-keygen -Y sign`. It names the network, the envelope, the token and the destination.
4. Anyone can submit that signature. In one transaction the factory deploys the envelope, the envelope verifies the signature and the money moves. If the destination account does not exist, the payment creates it.
5. From the deadline on, claims are refused and anyone can trigger the refund. It can only go to the refund address.

What Stellar contributes: contracts can verify ed25519 signatures natively, a contract address can be paid before the contract exists, and a payment from a contract can create the recipient's account.

The contracts have no owner, fee, pause or upgrade function.

## Claim without installing anything from this repository

The web page in `web/` opens a claim link, shows the text to sign and gives one command for your terminal, which only uses `ssh-keygen`. You paste the signature back, the page verifies it and submits it. It never asks for a secret key and loads no scripts from elsewhere. It is not published yet; `npm run web` serves it at http://127.0.0.1:8080.

This envelope was claimed that way on testnet: [a6ce2a0e...](https://stellar.expert/explorer/testnet/tx/a6ce2a0e7f96d9040a861c81fc7a807077d75860c503c6a94c72faed719260da).

The page needs a Stellar address to send to. The account behind it does not have to exist yet. Without an address, use `claim --new-account <file>` from the command line.

## Security model

- **GitHub is trusted at the moment of sending.** Whoever controls the account's key list then can open the envelope. GitHub names can change hands.
- **Keys are fixed when you send.** A key added later cannot open the envelope. A key that is stolen, or deleted from GitHub, can still open it until the deadline, and the sender cannot cancel.
- **A signature is bound to its destination, not used up.** If more money arrives in the same envelope before the deadline, the same signature sends it to the same destination. Whoever signs two destinations and publishes both gets the one that is submitted first.
- **Your private key is not read by this tool.** It passes the path to `ssh-keygen`, which also asks for the passphrase. The signature uses its own namespace, so it is not valid for git or for logging in.
- **Check the `to:` line before you sign.** A malicious copy of this tool could show another destination.
- With SSH agent forwarding switched on, the server you are logged in to can ask your agent for signatures.
- A claim publicly links a GitHub name to a Stellar address.
- **If both the claim link and the sender's record in `.envelopes/` are lost, the money is stuck.** They are the only places that hold the terms.

## Measured limits

Measured on testnet on 19 December 2026 with this deployment.

| | |
|---|---|
| fee of a claim, including the deployment of the envelope | 0.021 XLM |
| fee of a refund, including the deployment | 0.021 XLM |
| uploading the envelope code, once | 7.10 XLM |
| extending the lifetime of the code and the factory to about 180 days, once | 226 XLM in a first deployment, 176 XLM when the factory code was already there |
| keys per envelope | at most 50, tested in the contract tests |
| smallest payment | 1 XLM |

## Similar projects

Pages read on 19 and 25 December 2026.

| project | what it does | difference |
|---|---|---|
| [Fluence developer rewards](https://gist.github.com/folex/1323bcf2dd12d002916316cad466d519) | encrypts the key of a temporary Ethereum wallet to a person's GitHub SSH keys; they decrypt it and claim with a Merkle proof | there the SSH key decrypts; here it signs, the contract verifies that signature, and the address follows from the keys |
| [Drips](https://docs.drips.network/get-support/claim-your-repository/) | holds money for a repository until its maintainers claim it | claiming there needs an Ethereum wallet, a `FUNDING.json` file in the repository and some ETH for the fee |
| [Anyway](https://github.com/Shelflife-NG/send-anyway) and [LiXi](https://github.com/Tizun71/LiXi), also on Stellar and in this hackathon | send money with a claim link, to an email address or to whoever holds the link | here the link alone opens nothing; the claim needs a signature from an SSH key on the GitHub profile |

We did not search everywhere, so there may be others.

## Honest limits

- Only native XLM, only testnet. Mainnet fees were not measured.
- Only `ssh-ed25519` keys. RSA, ECDSA and hardware keys (`sk-`) do not work.
- A new account keeps 1 XLM as a reserve that cannot be spent.
- A refund does not happen by itself. Someone has to trigger it.
- The attempts to cheat in the demo are simulated. The payments, the claim and the refund are real testnet transactions.
- Archived envelopes are covered by a contract test that emulates the network's automatic restoration. This was not tried on the live network.
- Signing and the unit tests run on Linux, macOS and Windows in CI, with a key file and through ssh-agent. The signatures made there are then checked by the contract tests. The demo and the testnet command checks have passed on all three as well, in runs started by hand on 19 December 2026.
- Typing the passphrase of a key by hand was not tested. Signing with such a key was, with the passphrase supplied by a helper program.
- Nobody outside the project has used it yet. It is not known how many people would be willing to claim with an SSH key.

## Development

```
npm test                  unit tests, with real ssh-keygen signatures
npm run typecheck
npm run test:testnet      every command against testnet, about a minute
stellar contract build    must run before the contract tests
cargo test --workspace
npm run web               builds the web page and serves it locally
npm run deploy            deploys the committed wasm to testnet, without Rust
```

Code: `contracts/` (envelope and factory), `src/core` (shared by the command line and the web page), `src/cli`, `web/`, `research/`, `deployments/testnet.json`. More for contributors and coding agents in [AGENTS.md](AGENTS.md).

A first throwaway version of the contracts was written on 19 December 2026, during the submission period, and rewritten in this repository.

## License

MIT
