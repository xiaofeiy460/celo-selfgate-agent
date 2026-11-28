import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';

const ATTESTATION_ABI = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'contracts', 'AttestationLog.abi.json'), 'utf8'),
);

export const attestationInterface = new ethers.Interface(ATTESTATION_ABI);

/** keccak256 of a UTF-8 message — the digest a job attests to. */
export function digestOfMessage(message) {
  return ethers.keccak256(ethers.toUtf8Bytes(message));
}

/**
 * Build the (tagged) attestation job transaction.
 *
 * The job: the service's agent wallet calls AttestationLog.attestFor with the
 * verified requester's address, the content digest and an optional metadata
 * URI. The resulting Attested event is the permanent on-chain record.
 *
 * All calldata flows through the TaggedSender, so the ERC-8021 suffix is
 * appended here like everywhere else — there is no untagged path.
 *
 * @param {import('./agent-wallet.js').TaggedSender} sender
 * @param {{contractAddress: string, requester: string, digest: string, metadataURI?: string}} job
 * @returns the tagged transaction request { to, data, value, chainId }
 */
export function buildAttestTx(sender, { contractAddress, requester, digest, metadataURI = '' }) {
  if (!contractAddress || !ethers.isAddress(contractAddress)) {
    throw new Error('ATTESTATION_CONTRACT is not set to a valid address (run scripts/deploy-attestation.js first)');
  }
  if (!ethers.isAddress(requester)) throw new Error(`Invalid requester address: ${requester}`);
  if (!/^0x[0-9a-fA-F]{64}$/.test(digest)) throw new Error(`Invalid digest (want bytes32 hex): ${digest}`);
  const data = attestationInterface.encodeFunctionData('attestFor', [
    ethers.getAddress(requester),
    digest,
    metadataURI,
  ]);
  return sender.buildTransaction({ to: ethers.getAddress(contractAddress), data, value: 0n });
}
