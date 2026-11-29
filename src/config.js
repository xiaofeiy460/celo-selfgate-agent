import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertValidCode } from './tag.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Celo mainnet. */
export const CELO_CHAIN_ID = 42220;
export const DEFAULT_RPC_URL = 'https://forno.celo.org';

/** ERC-8004 Identity Registry on Celo mainnet (Celo Docs, ERC-8004 guide). */
export const ERC8004_IDENTITY_REGISTRY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';

/** Self Agent ID registry on Celo mainnet (docs.self.xyz, Agent ID overview). */
export const SELF_AGENT_REGISTRY = '0xaC3DF9ABf80d0F5c020C06B04Cced27763355944';

/** USD₮ on Celo mainnet (used by the optional x402 stretch goal). */
export const USDT_CELO = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e';

/**
 * Resolve the attribution code, in priority order:
 *   1. ATTRIBUTION_TAG env var
 *   2. ATTRIBUTION_TAG_FILE env var (path to a file containing the code)
 *   3. <repo>/attribution-tag.txt   (checked in — the code is a public
 *      identifier printed on our enrollment page, not a secret)
 *   4. <workspace>/tag.txt          (the file the parent workspace keeps)
 * The code is the one issued by Loops House at enrollment. Never substitute a
 * self-derived codeFromHostname/codeFromRepo value: it would never be credited.
 */
export function resolveAttributionTag(env = process.env) {
  if (env.ATTRIBUTION_TAG) return assertValidCode(env.ATTRIBUTION_TAG.trim());
  const candidates = [];
  if (env.ATTRIBUTION_TAG_FILE) candidates.push(env.ATTRIBUTION_TAG_FILE);
  candidates.push(resolve(REPO_ROOT, 'attribution-tag.txt'));
  candidates.push(resolve(REPO_ROOT, '..', 'tag.txt'));
  for (const path of candidates) {
    if (existsSync(path)) {
      const code = readFileSync(path, 'utf8').trim();
      if (code) return assertValidCode(code);
    }
  }
  throw new Error(
    'Attribution tag not found. Set ATTRIBUTION_TAG, or place the issued code in attribution-tag.txt. ' +
      'Refusing to run untagged: untagged transactions are never credited (RULES.md §3b).',
  );
}

export function loadConfig(env = process.env) {
  const config = {
    repoRoot: REPO_ROOT,
    chainId: Number(env.CELO_CHAIN_ID ?? CELO_CHAIN_ID),
    rpcUrl: env.CELO_RPC_URL ?? DEFAULT_RPC_URL,
    attributionTag: resolveAttributionTag(env),

    // Agent wallet key file. Default: the workspace file one level above the
    // repo (kept OUT of the repo; never commit a key file — see .gitignore).
    // Hosted deployments may instead pass the same JSON via AGENT_WALLET_JSON.
    agentWalletFile: env.AGENT_WALLET_FILE ?? resolve(REPO_ROOT, '..', 'agent-wallet.json'),
    agentWalletJson: env.AGENT_WALLET_JSON ?? null,

    // Self gate: 'onchain' reads the Self registry on Celo mainnet;
    // 'mock' uses SELF_MOCK_VERIFIED (comma-separated addresses) for local tests/demos.
    selfGateMode: env.SELF_GATE_MODE ?? 'onchain',
    selfRegistryAddress: env.SELF_REGISTRY_ADDRESS ?? SELF_AGENT_REGISTRY,
    selfMockVerified: (env.SELF_MOCK_VERIFIED ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    // Require the proof provider to be Self's own provider (docs' step 3).
    selfRequireSelfProvider: (env.SELF_REQUIRE_SELF_PROVIDER ?? 'true') === 'true',

    // Attestation job contract (set after scripts/deploy-attestation.js runs).
    attestationContract: env.ATTESTATION_CONTRACT ?? null,

    // false = build + sign transactions but never broadcast (safe default).
    broadcast: env.BROADCAST === 'true',

    // Session tokens for verified agents.
    sessionSecret: env.SESSION_SECRET ?? null, // null → ephemeral random secret at boot
    sessionTtlSeconds: Number(env.SESSION_TTL_SECONDS ?? 3600),

    // Per-agent job limit (the track rewards services that "serve, pay, or
    // limit" an agent — the limit is enforced per verified agent address).
    jobLimitPerWindow: Number(env.JOB_LIMIT_PER_WINDOW ?? 5),
    jobLimitWindowSeconds: Number(env.JOB_LIMIT_WINDOW_SECONDS ?? 3600),

    // x402 stretch goal (Track 2). Off by default; see src/x402.js.
    x402Enabled: env.X402_ENABLED === 'true',
    x402PriceUsdt: env.X402_PRICE_USDT ?? '0.01',
    x402PayTo: env.X402_PAYTO ?? null, // our PayTo address, registered at Loops sign-up

    // Filled in after scripts/register-erc8004.js runs (informational).
    erc8004AgentId: env.ERC8004_AGENT_ID ?? null,

    port: Number(env.PORT ?? 8404),
  };
  if (config.chainId !== CELO_CHAIN_ID) {
    throw new Error(`This service is Celo-mainnet only (chain ${CELO_CHAIN_ID}); got chain ${config.chainId}`);
  }
  return config;
}
