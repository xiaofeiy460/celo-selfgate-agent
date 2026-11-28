import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { loadConfig } from '../src/config.js';
import { MockSelfGate } from '../src/self-gate.js';
import { TaggedSender } from '../src/agent-wallet.js';
import { attestationInterface, digestOfMessage } from '../src/attestation.js';
import { parseDataSuffix } from '../src/tag.js';
import { createService } from '../src/server.js';

const TAG = 'celo_5c0c57b82ed7';
const ATTESTATION_CONTRACT = '0x000000000000000000000000000000000000dEaD';

const agentWallet = ethers.Wallet.createRandom();
const verifiedUser = ethers.Wallet.createRandom();
const unverifiedUser = ethers.Wallet.createRandom();

let server;
let base;
let recordedTxs;

function makeService(jobLimit) {
  const dir = mkdtempSync(join(tmpdir(), 'selfgate-test-'));
  const walletFile = join(dir, 'agent-wallet.json');
  writeFileSync(walletFile, JSON.stringify({ address: agentWallet.address, private_key: agentWallet.privateKey }));
  const config = loadConfig({
    ATTRIBUTION_TAG: TAG,
    AGENT_WALLET_FILE: walletFile,
    SELF_GATE_MODE: 'mock',
    ATTESTATION_CONTRACT,
    JOB_LIMIT_PER_WINDOW: String(jobLimit),
    JOB_LIMIT_WINDOW_SECONDS: '3600',
    SESSION_SECRET: 'test-secret',
  });
  const inner = new TaggedSender(agentWallet, TAG, { broadcast: false, chainId: 42220 });
  recordedTxs = [];
  // Recording wrapper: captures every tx the service asks the sender to send.
  const sender = {
    address: inner.address,
    buildTransaction: (tx) => inner.buildTransaction(tx),
    send: async (tx) => {
      recordedTxs.push(tx);
      return inner.send(tx);
    },
  };
  const gate = new MockSelfGate([verifiedUser.address]);
  return createService({ config, gate, sender });
}

async function post(path, body, token) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
}

async function verifyFlow(wallet) {
  const challenge = await post('/v1/challenge', { address: wallet.address });
  assert.equal(challenge.status, 200);
  const signature = await wallet.signMessage(challenge.body.message);
  return post('/v1/verify', { address: wallet.address, signature });
}

before(async () => {
  server = makeService(5);
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('unverified agent is rejected at the Self gate', async () => {
  const res = await verifyFlow(unverifiedUser);
  assert.equal(res.status, 403);
  assert.equal(res.body.verified, false);
});

test('signature from the wrong key is rejected', async () => {
  const challenge = await post('/v1/challenge', { address: verifiedUser.address });
  const signature = await unverifiedUser.signMessage(challenge.body.message);
  const res = await post('/v1/verify', { address: verifiedUser.address, signature });
  assert.equal(res.status, 401);
});

test('verified agent runs an attestation job; the built tx is correct and tagged', async () => {
  const verify = await verifyFlow(verifiedUser);
  assert.equal(verify.status, 200);
  assert.equal(verify.body.verified, true);
  const token = verify.body.token;

  // No token → 401.
  const noAuth = await post('/v1/jobs/attest', { message: 'hello selfgate' });
  assert.equal(noAuth.status, 401);

  const job = await post('/v1/jobs/attest', { message: 'hello selfgate' }, token);
  assert.equal(job.status, 200);
  assert.equal(job.body.mode, 'dry-run');
  assert.equal(job.body.requester, verifiedUser.address);
  assert.equal(job.body.digest, digestOfMessage('hello selfgate'));
  assert.match(job.body.txHash, /^0x[0-9a-f]{64}$/);

  // Inspect the exact transaction the service built for the job.
  assert.equal(recordedTxs.length, 1);
  const tx = recordedTxs[0];
  assert.equal(tx.to, ethers.getAddress(ATTESTATION_CONTRACT));
  assert.equal(tx.value, 0n);
  const selector = attestationInterface.getFunction('attestFor').selector;
  assert.ok(tx.data.startsWith(selector), 'calldata must start with the attestFor selector');
  const [requester, digest, metadataURI] = attestationInterface.decodeFunctionData('attestFor', tx.data);
  assert.equal(requester, verifiedUser.address);
  assert.equal(digest, digestOfMessage('hello selfgate'));
  assert.equal(metadataURI, '');
  assert.deepEqual(parseDataSuffix(tx.data), { codes: [TAG], schemaId: 0 });
});

test('per-agent job limit is enforced', async () => {
  const limited = makeService(2);
  await new Promise((resolve) => limited.listen(0, resolve));
  const limitedBase = `http://127.0.0.1:${limited.address().port}`;
  const origBase = base;
  base = limitedBase;
  try {
    const verify = await verifyFlow(verifiedUser);
    const token = verify.body.token;
    assert.equal((await post('/v1/jobs/attest', { message: 'one' }, token)).status, 200);
    assert.equal((await post('/v1/jobs/attest', { message: 'two' }, token)).status, 200);
    const third = await post('/v1/jobs/attest', { message: 'three' }, token);
    assert.equal(third.status, 429);
  } finally {
    base = origBase;
    limited.close();
  }
});
