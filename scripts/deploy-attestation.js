/**
 * Deploy contracts/AttestationLog.sol to Celo mainnet from the agent wallet.
 *
 * The deployment transaction goes through the same TaggedSender choke point
 * as every other transaction: the ERC-8021 attribution suffix is appended to
 * the init code (solc init code copies the runtime code by fixed offsets, so
 * trailing suffix bytes do not affect deployment, and indexers read the tag
 * from the tail of tx.input like any other transaction).
 *
 * Usage:
 *   npm run compile                      # produce the bytecode first
 *   node scripts/deploy-attestation.js   # dry-run: prints the tagged tx
 *   node scripts/deploy-attestation.js --broadcast
 *
 * Requires the agent wallet to hold CELO for gas — claim first (see
 * scripts/register-erc8004.js header for the faucet URLs and codes).
 * After a successful broadcast, set ATTESTATION_CONTRACT to the printed
 * address in the service environment.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { loadConfig } from '../src/config.js';
import { loadAgentWallet, TaggedSender } from '../src/agent-wallet.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const broadcast = process.argv.includes('--broadcast');

const bytecodePath = resolve(ROOT, 'contracts', 'AttestationLog.bytecode.json');
if (!existsSync(bytecodePath)) {
  console.error('Missing contracts/AttestationLog.bytecode.json — run `npm run compile` first.');
  process.exit(1);
}
const { bytecode } = JSON.parse(readFileSync(bytecodePath, 'utf8'));

const config = loadConfig();
const provider = new ethers.JsonRpcProvider(config.rpcUrl, config.chainId);
const wallet = loadAgentWallet(config, provider);
const sender = new TaggedSender(wallet, config.attributionTag, { broadcast, chainId: config.chainId });

const nonce = await provider.getTransactionCount(wallet.address);
const predicted = ethers.getCreateAddress({ from: wallet.address, nonce });
const tx = sender.buildTransaction({ to: null, data: bytecode, value: 0n });

console.log(`Deployer (agent wallet): ${wallet.address}`);
console.log(`Nonce: ${nonce} → AttestationLog will deploy at: ${predicted}`);
const result = await sender.send(tx, { nonce });
console.log(`Mode: ${result.mode}`);
console.log(`Tx hash: ${result.hash}`);
if (result.mode === 'broadcast') {
  const receipt = await provider.waitForTransaction(result.hash);
  console.log(`Confirmed in block ${receipt.blockNumber}.`);
  console.log(`\nNext: set ATTESTATION_CONTRACT=${predicted} in the service environment.`);
} else {
  console.log('\nDry-run only — re-run with --broadcast to deploy.');
}
