# dotssh (working name)

Send XLM to a GitHub user. They claim it with the SSH key they already have, without signing up anywhere first. If they don't claim it in time, the money goes back to the refund address you chose when you sent it.

**Stellar testnet only. Not audited.**

```
[ 21 s] Three attempts to cheat, sent straight to the contract (simulated, not written to the ledger)
  REJECTED  changed destination            Error(Crypto, InvalidInput)
  REJECTED  another SSH key                Error(Crypto, InvalidInput)
  REJECTED  another envelope's signature   Error(Crypto, InvalidInput)
  envelope still holds 5 XLM

[ 22 s] The genuine signature: deploy, verify, pay and create the account in one transaction
  claimed  https://stellar.expert/explorer/testnet/tx/59b0beaeb5ca12d70d0e7e0fb8bf4a2f3838fe18811115a8d7aea6cb401e73f1
  submitted by an unrelated account, which paid the 0.0207648 XLM fee
  recipient now exists and has 5 XLM (1 XLM of it is the reserve of a new account)
```

## Try it

You need Node 22.18 or newer and `ssh-keygen` (part of OpenSSH). Rust and the Stellar CLI are not needed.

```
npm ci
npm run demo
```

On 19 December 2026 the demo took 46 to 47 seconds on each of Windows, macOS and Linux. It uses temporary accounts and a temporary SSH key, and does not touch your `~/.ssh` folder.

| what | contract ID / transaction | link |
|---|---|---|
| factory contract | `CBJTAS76DH35KZCXTCCJV76G7GHX5A7W7CXQXGI5VFV2T54XSH5TPD6B` | [open](https://stellar.expert/explorer/testnet/contract/CBJTAS76DH35KZCXTCCJV76G7GHX5A7W7CXQXGI5VFV2T54XSH5TPD6B) |
| payment to an envelope that has no contract yet | `dd0fe646...` | [open](https://stellar.expert/explorer/testnet/tx/dd0fe64621e6a94e2078dd038e5c2c9d145f38e55c6bb51a996f02accec6fb00) |
| claim with an `ssh-keygen` signature | `59b0beae...` | [open](https://stellar.expert/explorer/testnet/tx/59b0beaeb5ca12d70d0e7e0fb8bf4a2f3838fe18811115a8d7aea6cb401e73f1) |
| refund of an unclaimed envelope | `8ed91a7d...` | [open](https://stellar.expert/explorer/testnet/tx/8ed91a7d31cc05319efd91f7f149cc71b711bc5f4b016c605c46a0917c40a786) |

## Who it is for

Open source maintainers and sponsors who pay for contributions. Today they collect an address from every contributor and cannot pay the ones who don't answer. Asking for an address takes a minute; whether an answer comes is the uncertain part. Here the payment leaves without waiting, and if nobody claims it, its way back is already fixed.

It is not for everyone:

- If you pay one person who answers you, ask for their address. That is simpler.
- It only reaches people with an **ed25519** SSH key on GitHub. `check owner/repo` tells you in advance who that is. You still have to ask everyone else.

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

This envelope was claimed that way on testnet: [216ec113...](https://stellar.expert/explorer/testnet/tx/216ec113dd053fffc90672ea55e591845195967d7713f7758e69e5178974307c).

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
| uploading the envelope code, once | 7.03 XLM |
| extending the lifetime of the code and the factory to about 180 days, once | 226 XLM |
| keys per envelope | at most 50, tested in the contract tests |
| smallest payment | 1 XLM |

## Honest limits

- Only native XLM, only testnet. Mainnet fees were not measured.
- Only `ssh-ed25519` keys. RSA, ECDSA and hardware keys (`sk-`) do not work.
- A new account keeps 1 XLM as a reserve that cannot be spent.
- A refund does not happen by itself. Someone has to trigger it.
- The attempts to cheat in the demo are simulated. The payments, the claim and the refund are real testnet transactions.
- Archived envelopes are covered by a contract test that emulates the network's automatic restoration. This was not tried on the live network.
- Signing and the unit tests run on Linux, macOS and Windows in CI, with a key file and through ssh-agent. The signatures made there are then checked by the contract tests. The demo and the testnet command checks have passed on all three as well, in a run started by hand on 19 December 2026.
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

Code: `contracts/` (envelope and factory), `src/core` (shared by the command line and the web page), `src/cli`, `web/`, `deployments/testnet.json`. More for contributors and coding agents in [AGENTS.md](AGENTS.md).

A first throwaway version of the contracts was written on 19 December 2026, during the submission period, and rewritten in this repository.

## License

MIT
