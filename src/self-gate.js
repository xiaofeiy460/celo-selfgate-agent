import { ethers } from 'ethers';

/**
 * Self Agent ID gate.
 *
 * Verification rule, exactly as documented by Self
 * (docs.self.xyz — "Gating smart contracts" and the Agent ID overview):
 *
 *     verified  ⇔  isVerifiedAgent(agentKey) && isProofFresh(getAgentId(agentKey))
 *
 * where agentKey is the agent's EVM address left-padded to bytes32:
 * `bytes32(uint256(uint160(address)))`. `isVerifiedAgent` alone is NOT enough —
 * it stays true after the human's proof expires, so freshness is always
 * checked too. We additionally require the proof provider to be Self's own
 * provider (`getProofProvider(agentId) == selfProofProvider()`), which is
 * step 3 of the same guide. No personal data is read or stored: only the
 * boolean result, the agent ID and the proof expiry.
 *
 * Registry (Celo mainnet): 0xaC3DF9ABf80d0F5c020C06B04Cced27763355944
 *
 * INTEGRATION POINT THAT NEEDS ETHAN (the human): the on-chain *reads* above
 * are permissionless and need no credentials. What needs Ethan is the other
 * side of the registry — an agent key only becomes "verified" after a human
 * binds it with a passport proof in the Self app (QR flow, real passport,
 * mainnet). For the demo, Ethan must register at least one agent key that way
 * (his own "user agent" key), and ideally also bind this service's agent
 * wallet (0xbAB7…5f76) so the service itself is a Self-verified agent.
 * Until then, SELF_GATE_MODE=mock lets the whole flow run locally against an
 * allowlist. See README "What Ethan must do".
 */

export const SELF_REGISTRY_ABI = [
  'function isVerifiedAgent(bytes32 agentKey) view returns (bool)',
  'function getAgentId(bytes32 agentKey) view returns (uint256)',
  'function isProofFresh(uint256 agentId) view returns (bool)',
  'function proofExpiresAt(uint256 agentId) view returns (uint256)',
  'function getProofProvider(uint256 agentId) view returns (address)',
  'function selfProofProvider() view returns (address)',
  'function getHumanNullifier(uint256 agentId) view returns (uint256)',
  'function getAgentCountForHuman(uint256 nullifier) view returns (uint256)',
];

/** address → bytes32 agentKey (left-padded), as in the Self docs' modifier. */
export function agentKeyOf(address) {
  if (!ethers.isAddress(address)) throw new Error(`Not an address: ${address}`);
  return ethers.zeroPadValue(ethers.getAddress(address), 32);
}

function result(verified, fields, reason) {
  return { verified, reason, ...fields };
}

/**
 * On-chain gate: reads the Self registry through any object implementing the
 * registry's view functions (an ethers Contract in production; a stub in
 * tests, which is how the rule is unit-tested without mainnet access).
 */
export class OnchainSelfGate {
  constructor(registry, { requireSelfProvider = true } = {}) {
    this.registry = registry;
    this.requireSelfProvider = requireSelfProvider;
  }

  static fromProvider(provider, registryAddress, opts) {
    return new OnchainSelfGate(new ethers.Contract(registryAddress, SELF_REGISTRY_ABI, provider), opts);
  }

  async check(address) {
    const agentKey = agentKeyOf(address);
    const hasHumanProof = await this.registry.isVerifiedAgent(agentKey);
    if (!hasHumanProof) {
      return result(false, { agentId: null }, 'no Self Agent ID human proof for this agent key');
    }
    const agentId = await this.registry.getAgentId(agentKey);
    const fresh = await this.registry.isProofFresh(agentId);
    if (!fresh) {
      return result(false, { agentId: agentId.toString() }, 'human proof exists but is expired (isProofFresh = false)');
    }
    if (this.requireSelfProvider) {
      const [provider, selfProvider] = await Promise.all([
        this.registry.getProofProvider(agentId),
        this.registry.selfProofProvider(),
      ]);
      if (ethers.getAddress(provider) !== ethers.getAddress(selfProvider)) {
        return result(false, { agentId: agentId.toString() }, 'proof provider is not Self');
      }
    }
    const expiresAt = await this.registry.proofExpiresAt(agentId);
    return result(
      true,
      { agentId: agentId.toString(), proofExpiresAt: Number(expiresAt) },
      'verified: hasHumanProof && isProofFresh (Self registry, Celo mainnet)',
    );
  }
}

/**
 * Mock gate for local development and tests: an address is "verified" iff it
 * is on the allowlist. Clearly labelled in API responses (mode: "mock") so a
 * mock verification can never be mistaken for a real Self proof.
 */
export class MockSelfGate {
  constructor(verifiedAddresses = []) {
    this.verified = new Set(verifiedAddresses.map((a) => ethers.getAddress(a)));
  }

  async check(address) {
    const checksummed = ethers.getAddress(address);
    if (this.verified.has(checksummed)) {
      return result(true, { agentId: 'mock', proofExpiresAt: null }, 'mock mode: address is on the local allowlist (NOT a real Self proof)');
    }
    return result(false, { agentId: null }, 'mock mode: address is not on the local allowlist');
  }
}

export function createSelfGate(config, provider) {
  if (config.selfGateMode === 'mock') return new MockSelfGate(config.selfMockVerified);
  if (config.selfGateMode === 'onchain') {
    if (!provider) throw new Error('onchain Self gate needs an ethers provider');
    return OnchainSelfGate.fromProvider(provider, config.selfRegistryAddress, {
      requireSelfProvider: config.selfRequireSelfProvider,
    });
  }
  throw new Error(`Unknown SELF_GATE_MODE: ${config.selfGateMode}`);
}
