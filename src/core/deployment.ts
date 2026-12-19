// The contracts this copy talks to. Fixed in the repository on purpose: if a link or a
// variable could choose the factory, a fake factory could show fake envelopes.
import { Asset, Networks } from '@stellar/stellar-sdk';
import testnet from '../../deployments/testnet.json' with { type: 'json' };

export interface Deployment {
  network: string;
  networkPassphrase: string;
  factory: string;
  /** Contract of native XLM, the only supported token. */
  token: string;
  /** Address of the published web page, if there is one. */
  site: string | null;
}

export const TESTNET: Deployment = {
  network: 'testnet',
  networkPassphrase: Networks.TESTNET,
  factory: testnet.factory,
  token: Asset.native().contractId(Networks.TESTNET),
  site: testnet.site,
};
