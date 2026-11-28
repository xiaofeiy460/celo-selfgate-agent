/**
 * Register the SelfGate agent on the ERC-8004 Identity Registry (Celo mainnet).
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ RUN ORDER FOR THE DEPLOYMENT PHASE (do these in order, on mainnet):      │
 * │                                                                          │
 * │ 1. Claim CELO for gas (0.25 CELO per claim, open until 7 Dec):           │
 * │      https://app.faucetdrops.io/faucet/celo-agentic-hackathons-celo-3585 │
 * │      code: PM2M4C   →   claim to the agent wallet address                │
 * │                                                                          │
 * │ 2. Claim USD₮ for later test payments (0.10 USD₮ per claim, first come   │
 * │    first served, open until 7 Dec):                                      │
 * │      https://app.faucetdrops.io/faucet/celo-agentic-hackathons-usdt-c654 │
 * │      code: QXO4ND   (third character is the letter O)                    │
 * │                                                                          │
 * │ 3. Deploy the attestation contract:                                      │
 * │      npm run compile && node scripts/deploy-attestation.js --broadcast   │
 * │      → set ATTESTATION_CONTRACT in the service env                       │
 * │                                                                          │
 * │ 4. Register on ERC-8004 (this script):                                   │
 * │      node scripts/register-erc8004.js --broadcast                        │
 * │      → read the agent ID it prints, then update the registration file:   │
 * │      node scripts/register-erc8004.js --set-uri <AGENT_ID> --broadcast   │
 * │      → set ERC8004_AGENT_ID in the service env                           │
 * │                                                                          │
 * │ 5. Run the service with BROADCAST=true and SELF_GATE_MODE=onchain.       │
 * │                                                                          │
 * │ The attribution tag is wired BEFORE the first transaction (this script   │
 * │ included): every transaction goes through TaggedSender, which appends    │
 * │ the ERC-8021 suffix and refuses to send anything untagged.               │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * Usage:
 *   node scripts/register-erc8004.js                    # dry-run register()
 *   node scripts/register-erc8004.js --broadcast        # send register()
 *   node scripts/register-erc8004.js --set-uri 12345    # dry-run setAgentURI()
 *   node scripts/register-erc8004.js --set-uri 12345 --broadcast
 *   node scripts/register-erc8004.js --uri https://…    # override agentURI
 *
 * The default agentURI is a `data:` URI carrying agent-registration.json
 * (the ERC-8004 spec allows HTTPS, IPFS or data: URIs). After register()
 * returns an agent ID, add the "registrations" entry to
 * agent-registration.json and run --set-uri so the on-chain URI points at the
 * updated file (the URI changes because the content changed).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { loadConfig, ERC8004_IDENTITY_REGISTRY } from '../src/config.js';
import { loadAgentWallet, TaggedSender } from '../src/agent-wallet.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const broadcast = args.includes('--broadcast');
const uriOverride = args.includes('--uri') ? args[args.indexOf('--uri') + 1] : null;
const setUriAgentId = args.includes('--set-uri') ? args[args.indexOf('--set-uri') + 1] : null;

const IDENTITY_REGISTRY_ABI = [
  'function register(string agentURI) returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
];

const registrationFile = JSON.parse(readFileSync(resolve(ROOT, 'agent-registration.json'), 'utf8'));
const dataUri = 'data:application/json;base64,' + Buffer.from(JSON.stringify(registrationFile)).toString('base64');
const agentURI = uriOverride ?? dataUri;

const config = loadConfig();
const provider = new ethers.JsonRpcProvider(config.rpcUrl, config.chainId);
const wallet = loadAgentWallet(config, provider);
const sender = new TaggedSender(wallet, config.attributionTag, { broadcast, chainId: config.chainId });
const registry = new ethers.Interface(IDENTITY_REGISTRY_ABI);

let data;
let label;
if (setUriAgentId !== null) {
  data = registry.encodeFunctionData('setAgentURI', [BigInt(setUriAgentId), agentURI]);
  label = `setAgentURI(${setUriAgentId}, <registration file URI>)`;
} else {
  data = registry.encodeFunctionData('register', [agentURI]);
  label = 'register(<registration file URI>)';
}

const tx = sender.buildTransaction({ to: ERC8004_IDENTITY_REGISTRY, data, value: 0n });
console.log(`Agent wallet: ${wallet.address}`);
console.log(`Registry:     ${ERC8004_IDENTITY_REGISTRY} (Celo mainnet)`);
console.log(`Call:         ${label}`);
console.log(`Calldata ends with the ERC-8021 suffix for ${config.attributionTag}: yes (enforced by TaggedSender)`);

const result = await sender.send(tx);
console.log(`Mode: ${result.mode}`);
console.log(`Tx hash: ${result.hash}`);

if (result.mode === 'broadcast') {
  const receipt = await provider.waitForTransaction(result.hash);
  console.log(`Confirmed in block ${receipt.blockNumber}.`);
  if (setUriAgentId === null) {
    const iface = new ethers.Interface(IDENTITY_REGISTRY_ABI);
    for (const log of receipt.logs) {
      try {
        const parsed = iface.parseLog(log);
        if (parsed?.name === 'Registered') {
          console.log(`\n★ ERC-8004 agent ID: ${parsed.args.agentId.toString()}`);
          console.log('Next steps:');
          console.log(`  1. Add to agent-registration.json: "registrations": [{ "agentId": "${parsed.args.agentId.toString()}", "agentRegistry": "eip155:${config.chainId}:${ERC8004_IDENTITY_REGISTRY}" }]`);
          console.log(`  2. node scripts/register-erc8004.js --set-uri ${parsed.args.agentId.toString()} --broadcast`);
          console.log(`  3. Set ERC8004_AGENT_ID=${parsed.args.agentId.toString()} in the service environment.`);
        }
      } catch {
        /* not a registry log */
      }
    }
  }
} else {
  console.log('\nDry-run only — re-run with --broadcast to send.');
}
