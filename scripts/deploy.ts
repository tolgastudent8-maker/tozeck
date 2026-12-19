// Deploys the committed wasm files to testnet and records the result in
// deployments/testnet.json. Needs neither Rust nor the Stellar CLI.
//
//   npm run deploy
//
// The contracts have no admin, so the deploying account is a throwaway with no power
// over them afterwards.
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Address, Contract, Operation, SorobanDataBuilder, StrKey, hash, xdr } from '@stellar/stellar-sdk';
import { toHex, utf8 } from '../src/core/bytes.ts';
import { Chain, contractUrl, txUrl } from '../src/core/chain.ts';
import { TESTNET } from '../src/core/deployment.ts';
import { NAME } from '../src/core/brand.ts';

/** About 180 days, the longest the network allows. Past that, entries are archived, not lost. */
const LONGEST_TTL = 3_110_399;

const file = new URL('../deployments/testnet.json', import.meta.url);
const wasm = (name: string) => readFileSync(new URL(`../deployments/wasm/${name}.wasm`, import.meta.url));
const envelopeWasm = wasm('envelope');
const factoryWasm = wasm('envelope_factory');
const envelopeHash = hash(envelopeWasm);
const factoryHash = hash(factoryWasm);

const chain = new Chain(TESTNET, process.env['STELLAR_RPC_URL'] || undefined);
console.log(`Deploying the contracts for "${NAME}" to Stellar testnet...`);
const deployer = await chain.temporaryAccount();

const upload = async (what: string, code: Uint8Array) => {
  const receipt = await chain.send(deployer, Operation.uploadContractWasm({ wasm: code }));
  console.log(`  ${what} code uploaded   ${txUrl(receipt.hash)}`);
  return receipt;
};
const envelopeUpload = await upload('envelope', envelopeWasm);
const factoryUpload = await upload('factory', factoryWasm);

const salt = randomBytes(32);
const create = await chain.send(
  deployer,
  Operation.createCustomContract({
    address: new Address(deployer.publicKey()),
    wasmHash: factoryHash,
    salt,
    constructorArgs: [xdr.ScVal.scvBytes(envelopeHash)],
  }),
);
const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
  new xdr.HashIdPreimageContractId({
    networkId: hash(utf8(TESTNET.networkPassphrase)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
      new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer.publicKey()).toScAddress(), salt }),
    ),
  }),
);
const factory = StrKey.encodeContract(hash(preimage.toXDR()));
console.log(`  factory created          ${txUrl(create.hash)}`);

const code = (wasmHash: Uint8Array) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));
const keys = [new Contract(factory).getFootprint(), code(factoryHash), code(envelopeHash)];
const extend = await chain.send(
  deployer,
  Operation.extendFootprintTtl({ extendTo: LONGEST_TTL }),
  new SorobanDataBuilder().setReadOnly(keys).build(),
);
console.log(`  lifetime extended        ${txUrl(extend.hash)}`);

const onChain = await chain.simulate(factory, 'envelope_wasm', []);
if (!onChain.ok || toHex(onChain.value as Uint8Array) !== toHex(envelopeHash)) {
  throw new Error('the factory does not answer with the expected envelope code');
}

const previous = JSON.parse(readFileSync(file, 'utf8'));
const record = {
  network: 'testnet',
  factory,
  site: previous.site,
  name: NAME,
  envelopeWasmSha256: toHex(envelopeHash),
  factoryWasmSha256: toHex(factoryHash),
  deployedAt: new Date().toISOString(),
  transactions: {
    uploadEnvelope: envelopeUpload.hash,
    uploadFactory: factoryUpload.hash,
    createFactory: create.hash,
    extendLifetime: extend.hash,
  },
  feesInStroops: {
    uploadEnvelope: String(envelopeUpload.fee),
    uploadFactory: String(factoryUpload.fee),
    createFactory: String(create.fee),
    extendLifetime: String(extend.fee),
  },
};
writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
console.log(`\nFactory ${factory}\n${contractUrl(factory)}\nWrote deployments/testnet.json. Claim links made for the previous factory stop working.`);
