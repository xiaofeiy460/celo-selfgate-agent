import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ethers } from 'ethers';
import { loadConfig, SELF_AGENT_REGISTRY } from './config.js';
import { createSelfGate } from './self-gate.js';
import { loadAgentWallet, TaggedSender } from './agent-wallet.js';
import { buildAttestTx, digestOfMessage } from './attestation.js';
import { buildPaymentRequired } from './x402.js';

/**
 * SelfGate Agent — HTTP service.
 *
 * Flow (the Self Agent ID gate is the product):
 *   1. POST /v1/challenge { address }            → a message to sign
 *   2. POST /v1/verify    { address, signature } → the service recovers the
 *      signer (proving the caller holds the agent key), then checks the Self
 *      registry: verified ⇔ hasHumanProof && isProofFresh. Verified callers
 *      get a short-lived session token.
 *   3. POST /v1/jobs/attest (Bearer token) { message } or { digest } →
 *      the gate is re-checked at serve time, a per-agent limit is applied,
 *      and the agent writes the attestation on Celo mainnet through the
 *      tagged-transaction choke point.
 *
 * Only public information is ever returned: addresses, agent IDs, digests,
 * transaction hashes. No credentials, no personal data (Self proofs disclose
 * nothing to us — we read two booleans and an expiry from the registry).
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16 * 1024) throw new Error('request body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createService({ config, gate, sender }) {
  const sessionSecret = config.sessionSecret ?? randomBytes(32).toString('hex');
  const challenges = new Map(); // address(lowercase) -> { message, expiresAt }
  const jobTimestamps = new Map(); // address(lowercase) -> number[] (ms)

  function issueToken(address, agentId) {
    const payload = {
      sub: ethers.getAddress(address),
      agentId: agentId ?? null,
      exp: Math.floor(Date.now() / 1000) + config.sessionTtlSeconds,
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', sessionSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  function verifyToken(token) {
    const [encoded, sig] = String(token ?? '').split('.');
    if (!encoded || !sig) return null;
    const expected = createHmac('sha256', sessionSecret).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!payload.sub || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  }

  function checkJobLimit(address) {
    const key = address.toLowerCase();
    const now = Date.now();
    const windowMs = config.jobLimitWindowSeconds * 1000;
    const recent = (jobTimestamps.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= config.jobLimitPerWindow) {
      jobTimestamps.set(key, recent);
      return false;
    }
    recent.push(now);
    jobTimestamps.set(key, recent);
    return true;
  }

  async function requireVerified(req, res) {
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
    const payload = token && verifyToken(token);
    if (!payload) {
      json(res, 401, { error: 'missing or invalid session token (POST /v1/verify first)' });
      return null;
    }
    // The gate is re-checked at serve time, not only at login: a proof can
    // expire between verification and the job.
    const gateResult = await gate.check(payload.sub);
    if (!gateResult.verified) {
      json(res, 403, { error: 'agent is not Self-verified at serve time', reason: gateResult.reason });
      return null;
    }
    return { address: payload.sub, gateResult };
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (req.method === 'GET' && url.pathname === '/health') {
        return json(res, 200, { ok: true });
      }

      if (req.method === 'GET' && url.pathname === '/') {
        return json(res, 200, {
          service: 'SelfGate Agent',
          description:
            'A Celo mainnet agent service gated by Self Agent ID: only agents backed by a fresh human proof can request on-chain timestamped attestations.',
          chainId: config.chainId,
          agentAddress: sender.address,
          erc8004AgentId: config.erc8004AgentId,
          selfRegistry: SELF_AGENT_REGISTRY,
          selfGateMode: config.selfGateMode,
          attestationContract: config.attestationContract,
          attributionCode: config.attributionTag,
          broadcast: config.broadcast,
          endpoints: ['POST /v1/challenge', 'POST /v1/verify', 'POST /v1/jobs/attest'],
        });
      }

      if (req.method === 'POST' && url.pathname === '/v1/challenge') {
        const { address } = await readJsonBody(req);
        if (!address || !ethers.isAddress(address)) return json(res, 400, { error: 'body.address must be an EVM address' });
        const nonce = randomBytes(16).toString('hex');
        const message = [
          'SelfGate Agent verification',
          `Address: ${ethers.getAddress(address)}`,
          `Nonce: ${nonce}`,
          `Issued: ${new Date().toISOString()}`,
        ].join('\n');
        const expiresAt = Date.now() + CHALLENGE_TTL_MS;
        challenges.set(address.toLowerCase(), { message, expiresAt });
        return json(res, 200, { message, expiresAt });
      }

      if (req.method === 'POST' && url.pathname === '/v1/verify') {
        const { address, signature } = await readJsonBody(req);
        if (!address || !ethers.isAddress(address)) return json(res, 400, { error: 'body.address must be an EVM address' });
        if (!signature) return json(res, 400, { error: 'body.signature is required' });
        const challenge = challenges.get(address.toLowerCase());
        if (!challenge || challenge.expiresAt < Date.now()) {
          return json(res, 401, { error: 'no live challenge for this address (POST /v1/challenge first)' });
        }
        challenges.delete(address.toLowerCase()); // single-use
        let recovered;
        try {
          recovered = ethers.verifyMessage(challenge.message, signature);
        } catch {
          return json(res, 401, { error: 'invalid signature' });
        }
        if (recovered.toLowerCase() !== address.toLowerCase()) {
          return json(res, 401, { error: 'signature does not match the claimed agent address' });
        }
        const gateResult = await gate.check(address);
        if (!gateResult.verified) {
          return json(res, 403, { verified: false, gateMode: config.selfGateMode, reason: gateResult.reason });
        }
        return json(res, 200, {
          verified: true,
          gateMode: config.selfGateMode,
          agentId: gateResult.agentId,
          proofExpiresAt: gateResult.proofExpiresAt,
          token: issueToken(address, gateResult.agentId),
          tokenTtlSeconds: config.sessionTtlSeconds,
        });
      }

      if (req.method === 'POST' && url.pathname === '/v1/jobs/attest') {
        const auth = await requireVerified(req, res);
        if (!auth) return;
        const body = await readJsonBody(req);
        let digest;
        if (body.message !== undefined) {
          if (typeof body.message !== 'string' || body.message.length === 0 || body.message.length > 4096) {
            return json(res, 400, { error: 'body.message must be a non-empty string (max 4096 chars)' });
          }
          digest = digestOfMessage(body.message);
        } else if (body.digest !== undefined) {
          digest = body.digest;
        } else {
          return json(res, 400, { error: 'provide body.message or body.digest' });
        }
        const metadataURI = typeof body.metadataURI === 'string' ? body.metadataURI.slice(0, 512) : '';
        if (!checkJobLimit(auth.address)) {
          return json(res, 429, {
            error: `job limit reached: ${config.jobLimitPerWindow} jobs per ${config.jobLimitWindowSeconds}s per verified agent`,
          });
        }
        const tx = buildAttestTx(sender, {
          contractAddress: config.attestationContract,
          requester: auth.address,
          digest,
          metadataURI,
        });
        const sent = await sender.send(tx);
        return json(res, 200, {
          job: 'attest',
          mode: sent.mode,
          txHash: sent.hash,
          explorer: `https://celoscan.io/tx/${sent.hash}`,
          requester: auth.address,
          selfAgentId: auth.gateResult.agentId,
          digest,
          attestationContract: config.attestationContract,
        });
      }

      if (req.method === 'POST' && url.pathname === '/v1/jobs/attest-paid') {
        // x402 stretch goal (Track 2) — see src/x402.js for what is and is
        // not wired. The gate still applies before payment is even discussed.
        if (!config.x402Enabled) {
          return json(res, 501, { error: 'x402 paid jobs are a stretch goal and are not enabled (X402_ENABLED)' });
        }
        const auth = await requireVerified(req, res);
        if (!auth) return;
        const { status, body } = buildPaymentRequired({
          config,
          resource: '/v1/jobs/attest-paid',
          description: 'One SelfGate attestation job, paid per request in USD₮ on Celo.',
        });
        return json(res, status, body);
      }

      return json(res, 404, { error: 'not found' });
    } catch (err) {
      return json(res, 500, { error: err.message });
    }
  });

  return server;
}

export function main() {
  const config = loadConfig();
  const provider =
    config.selfGateMode === 'onchain' || config.broadcast
      ? new ethers.JsonRpcProvider(config.rpcUrl, config.chainId)
      : null;
  const wallet = loadAgentWallet(config, provider);
  const sender = new TaggedSender(wallet, config.attributionTag, {
    broadcast: config.broadcast,
    chainId: config.chainId,
  });
  const gate = createSelfGate(config, provider);
  const server = createService({ config, gate, sender });
  server.listen(config.port, () => {
    // Public information only — never log key material.
    console.log(`SelfGate Agent listening on :${config.port}`);
    console.log(`  agent address : ${sender.address}`);
    console.log(`  chain         : Celo mainnet (${config.chainId}) via ${config.rpcUrl}`);
    console.log(`  Self gate     : ${config.selfGateMode} (registry ${config.selfRegistryAddress})`);
    console.log(`  attestation   : ${config.attestationContract ?? 'NOT SET — run scripts/deploy-attestation.js'}`);
    console.log(`  broadcast     : ${config.broadcast} (false = dry-run, transactions are signed but not sent)`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
