# Working on this repository

Payments to SSH keys on Stellar testnet. Start with the README for what it does.

## Commands

| command | expected |
|---|---|
| `npm ci` | no Rust needed |
| `npm test` | all pass; needs `ssh-keygen`, no network |
| `npm run typecheck` | no output |
| `npm run build:web`, `npm run web` | static page in `web/dist`; `web` also serves it at http://127.0.0.1:8080 |
| `npm run demo` | under 2 minutes, ends with "Done.", exit code 0; needs the network |
| `npm run test:testnet` | ends with "All command checks passed on testnet." |
| `stellar contract build` | Rust 1.100.1, target `wasm32v1-none`, Stellar CLI 30.0.1 |
| `cargo test --workspace` | run it after `stellar contract build`: the factory tests load the compiled envelope |
| `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all --check` | clean |

## Rules that protect money

- The envelope's constructor must never reject terms. It runs after the money arrived, so a rejection would lock it. Validate in `checkTermsBeforePaying` instead.
- The factory computes the salt from all terms. Never accept a salt from outside.
- `send` writes the record to disk before it sends the transaction. Never retry a payment whose outcome is unknown.
- The factory address comes from `deployments/testnet.json` only, never from a link or a variable.
- Never open a private SSH key. Pass its path to `ssh-keygen`.

## Traps

- `contracts/envelope/src/message.rs` and `claimText` in `src/core/sshsig.ts` must produce the same bytes. `testdata/sshsig` checks this in both languages. Create a new fixture with `node scripts/make-fixture.ts testdata/sshsig/<name>.json`.
- The product name in `brand/name.txt` is part of every signature and of the contract code. After changing it: rebuild, copy the wasm files to `deployments/wasm`, replace the fixtures, run `npm run deploy`. The file has no line break at the end.
- `ssh-keygen -Y sign` can exit with 0 without signing, for example when the `.sig` file exists. Check the signature, not the exit code.
- `hash()` of stellar-sdk 17 returns a `Uint8Array`; `.toString('hex')` on it gives wrong text without an error. Use `toHex`.
- Node runs the TypeScript files directly: no enums, no parameter properties, imports end in `.ts`.
- Rust tests live in `src/test.rs`, because a `tests/` folder does not link on windows-gnu.
- On Windows, piping text to `ssh-keygen` in PowerShell can change its line breaks. Sign a file.
