import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { agentKeyOf, OnchainSelfGate, MockSelfGate } from '../src/self-gate.js';

const USER = '0x1111111111111111111111111111111111111111';
const SELF_PROVIDER = '0x2222222222222222222222222222222222222222';
const OTHER_PROVIDER = '0x3333333333333333333333333333333333333333';

test('agentKeyOf left-pads the address to bytes32 (Self docs convention)', () => {
  const key = agentKeyOf(USER);
  assert.equal(key, '0x' + '00'.repeat(12) + USER.slice(2).toLowerCase());
  assert.equal((key.length - 2) / 2, 32);
});

/** Stub implementing the documented ISelfAgentRegistry view functions. */
function stubRegistry({ verified, fresh, provider = SELF_PROVIDER, agentId = 42n, expiresAt = 1893456000n }) {
  return {
    async isVerifiedAgent(agentKey) {
      // The gate must query with the padded key, not the raw address.
      assert.equal(agentKey, agentKeyOf(USER));
      return verified;
    },
    async getAgentId() {
      return agentId;
    },
    async isProofFresh(id) {
      assert.equal(id, agentId);
      return fresh;
    },
    async proofExpiresAt() {
      return expiresAt;
    },
    async getProofProvider() {
      return provider;
    },
    async selfProofProvider() {
      return SELF_PROVIDER;
    },
  };
}

test('onchain gate: hasHumanProof && isProofFresh → verified', async () => {
  const gate = new OnchainSelfGate(stubRegistry({ verified: true, fresh: true }));
  const res = await gate.check(USER);
  assert.equal(res.verified, true);
  assert.equal(res.agentId, '42');
  assert.equal(res.proofExpiresAt, 1893456000);
});

test('onchain gate: no human proof → rejected', async () => {
  const gate = new OnchainSelfGate(stubRegistry({ verified: false, fresh: true }));
  const res = await gate.check(USER);
  assert.equal(res.verified, false);
  assert.match(res.reason, /no Self Agent ID/);
});

test('onchain gate: proof exists but expired → rejected (isVerifiedAgent alone is not enough)', async () => {
  const gate = new OnchainSelfGate(stubRegistry({ verified: true, fresh: false }));
  const res = await gate.check(USER);
  assert.equal(res.verified, false);
  assert.match(res.reason, /expired/);
});

test('onchain gate: non-Self proof provider → rejected; accepted when provider check is off', async () => {
  const strict = new OnchainSelfGate(stubRegistry({ verified: true, fresh: true, provider: OTHER_PROVIDER }));
  assert.equal((await strict.check(USER)).verified, false);
  const lax = new OnchainSelfGate(stubRegistry({ verified: true, fresh: true, provider: OTHER_PROVIDER }), {
    requireSelfProvider: false,
  });
  assert.equal((await lax.check(USER)).verified, true);
});

test('mock gate: allowlisted address verifies, others are rejected', async () => {
  const gate = new MockSelfGate([USER.toUpperCase().replace('0X', '0x')]); // case-insensitive input
  assert.equal((await gate.check(USER)).verified, true);
  const other = await gate.check('0x9999999999999999999999999999999999999999');
  assert.equal(other.verified, false);
  assert.match(other.reason, /mock mode/);
});
