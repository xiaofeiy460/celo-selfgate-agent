import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { withTag, parseDataSuffix } from './tag.js';

/**
 * Agent wallet + the transaction choke point.
 *
 * The private key is read at runtime from AGENT_WALLET_FILE (a JSON file with
 * { address, private_key }) that lives OUTSIDE this repo. It is never
 * hardcoded, never logged, and never included in any API response.
 *
 * EVERY transaction this project sends is built and dispatched through
 * TaggedSender, which:
 *   1. appends the ERC-8021 attribution suffix to the calldata (withTag), and
 *   2. re-parses the final calldata and refuses to sign/send unless the
 *      suffix decodes back to our issued code.
 * A code path that forgets the tag therefore fails loudly instead of silently
 * producing an uncredited transaction (the failure mode RULES.md §3b and the
 * attribution-tags BUILDERS.md both warn about).
 */

export function loadAgentWallet(config, provider = null) {
  let raw;
  try {
    raw = config.agentWalletJson
      ? JSON.parse(config.agentWalletJson)
      : JSON.parse(readFileSync(config.agentWalletFile, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read agent wallet (${config.agentWalletJson ? 'AGENT_WALLET_JSON' : config.agentWalletFile}): ${err.message}`);
  }
  if (!raw.private_key || !raw.address) {
    throw new Error('Agent wallet file must contain { address, private_key }');
  }
  const wallet = new ethers.Wallet(raw.private_key, provider ?? undefined);
  if (wallet.address.toLowerCase() !== String(raw.address).toLowerCase()) {
    throw new Error('Agent wallet file: private key does not match the recorded address');
  }
  return wallet;
}

export class TaggedSender {
  /**
   * @param {ethers.Wallet} wallet  agent wallet (may or may not have a provider)
   * @param {string} tagCode         issued ERC-8021 code, e.g. celo_xxxxxxxxxxxx
   * @param {{broadcast?: boolean, chainId?: number}} opts
   */
  constructor(wallet, tagCode, { broadcast = false, chainId = 42220 } = {}) {
    this.wallet = wallet;
    this.tagCode = tagCode;
    this.broadcast = broadcast;
    this.chainId = chainId;
  }

  get address() {
    return this.wallet.address;
  }

  /**
   * Build a tagged transaction request. `data` may be omitted for a plain
   * value transfer — the suffix alone becomes the calldata (the pattern the
   * MiniPay quickstart uses). Contract-creation transactions pass the init
   * code as `data` with `to: null`; solc init code copies the runtime code by
   * fixed offsets, so the trailing suffix does not affect deployment.
   */
  buildTransaction({ to = null, data = '0x', value = 0n } = {}) {
    const taggedData = data && data !== '0x' ? withTag(data, this.tagCode) : withTag('0x', this.tagCode);
    const tx = { to, data: taggedData, value, chainId: this.chainId };
    this.assertTagged(tx);
    return tx;
  }

  /** Fail loudly unless the tx calldata decodes to a suffix carrying our code. */
  assertTagged(tx) {
    const parsed = parseDataSuffix(tx.data ?? '0x');
    if (!parsed || !parsed.codes.includes(this.tagCode)) {
      throw new Error(
        `Refusing to send untagged transaction: calldata does not end with the ERC-8021 suffix for ${this.tagCode}`,
      );
    }
    return parsed;
  }

  /**
   * Sign (and, only if broadcast=true, submit) a transaction built by
   * buildTransaction. Dry-run is the default: it returns the signed
   * transaction and its would-be hash without touching the network, so the
   * full flow can be exercised safely before the wallet is funded.
   */
  async send(tx, { nonce, gasLimit } = {}) {
    this.assertTagged(tx);
    let populated;
    if (this.wallet.provider) {
      populated = await this.wallet.populateTransaction(tx);
    } else {
      // Offline dry-run: fill deterministic placeholders so the transaction
      // can be signed and inspected without a network. A broadcast send never
      // takes this path (it requires a provider, checked below).
      populated = {
        type: 2,
        maxFeePerGas: ethers.parseUnits('1', 'gwei'),
        maxPriorityFeePerGas: ethers.parseUnits('1', 'gwei'),
        gasLimit: gasLimit ?? 1_000_000,
        nonce: nonce ?? 0,
        ...tx,
      };
    }
    const signed = await this.wallet.signTransaction(populated);
    const hash = ethers.keccak256(ethers.getBytes(signed));
    if (!this.broadcast) {
      return { mode: 'dry-run', hash, signedTransaction: signed, tx: populated };
    }
    if (!this.wallet.provider) throw new Error('broadcast=true but the wallet has no provider');
    const sent = await this.wallet.provider.broadcastTransaction(signed);
    return { mode: 'broadcast', hash: sent.hash, signedTransaction: signed, tx: populated };
  }
}
