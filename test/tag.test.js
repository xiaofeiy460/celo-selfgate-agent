import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { toDataSuffix, withTag, parseDataSuffix, hasTag, ERC8021_MARKER } from '../src/tag.js';
import { TaggedSender } from '../src/agent-wallet.js';
import { buildAttestTx } from '../src/attestation.js';

const CODE = 'celo_5c0c57b82ed7'; // issued at Loops enrollment (see attribution-tag.txt)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Exact expected suffix for our code, byte-for-byte per ERC-8021 Schema 0:
//   [ascii code][length=0x11][schema=0x00][marker ×1]
const EXPECTED_SUFFIX_HEX =
  Buffer.from(CODE, 'ascii').toString('hex') + '11' + '00' + ERC8021_MARKER;

test('toDataSuffix produces the exact ERC-8021 Schema 0 wire format', () => {
  const suffix = toDataSuffix(CODE);
  assert.equal(suffix, '0x' + EXPECTED_SUFFIX_HEX);
  // 17 code bytes + 1 length + 1 schema + 16 marker = 35 bytes
  assert.equal((suffix.length - 2) / 2, 35);
});

test('withTag appends the suffix and parseDataSuffix round-trips it', () => {
  const calldata = '0xa9059cbb' + '00'.repeat(64); // transfer(address,uint256) shape
  const tagged = withTag(calldata, CODE);
  assert.ok(tagged.endsWith(EXPECTED_SUFFIX_HEX));
  assert.equal(tagged.slice(0, calldata.length), calldata);
  assert.deepEqual(parseDataSuffix(tagged), { codes: [CODE], schemaId: 0 });
});

test('withTag on empty calldata yields the bare suffix (plain-transfer pattern)', () => {
  const tagged = withTag('0x', CODE);
  assert.equal(tagged, '0x' + EXPECTED_SUFFIX_HEX);
  assert.deepEqual(parseDataSuffix(tagged), { codes: [CODE], schemaId: 0 });
});

test('withTag refuses to double-tag', () => {
  const tagged = withTag('0x1234', CODE);
  assert.ok(hasTag(tagged));
  assert.throws(() => withTag(tagged, CODE), /already carries an ERC-8021 suffix/);
});

test('parseDataSuffix returns null for untagged calldata', () => {
  assert.equal(parseDataSuffix('0xa9059cbb' + '00'.repeat(64)), null);
  assert.equal(parseDataSuffix('0x'), null);
});

test('EVERY transaction path built by TaggedSender ends with the exact suffix', async () => {
  const wallet = ethers.Wallet.createRandom(); // offline, no provider
  const sender = new TaggedSender(wallet, CODE, { broadcast: false, chainId: 42220 });

  const paths = {};

  // 1. ERC-8004 register(string)
  const registryIface = new ethers.Interface(['function register(string agentURI) returns (uint256)']);
  paths.register = sender.buildTransaction({
    to: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
    data: registryIface.encodeFunctionData('register', ['data:application/json;base64,e30=']),
  });

  // 2. ERC-8004 setAgentURI(uint256,string)
  const registryIface2 = new ethers.Interface(['function setAgentURI(uint256 agentId, string newURI)']);
  paths.setAgentURI = sender.buildTransaction({
    to: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
    data: registryIface2.encodeFunctionData('setAgentURI', [1n, 'data:application/json;base64,e30=']),
  });

  // 3. Attestation job (AttestationLog.attestFor)
  paths.attest = buildAttestTx(sender, {
    contractAddress: '0x000000000000000000000000000000000000dEaD',
    requester: wallet.address,
    digest: ethers.keccak256(ethers.toUtf8Bytes('hello')),
    metadataURI: '',
  });

  // 4. Contract deployment (init code as calldata, to = null)
  const { bytecode } = JSON.parse(readFileSync(resolve(ROOT, 'contracts', 'AttestationLog.bytecode.json'), 'utf8'));
  paths.deploy = sender.buildTransaction({ to: null, data: bytecode });

  // 5. Plain value transfer (no calldata)
  paths.transfer = sender.buildTransaction({ to: wallet.address, value: 1n });

  for (const [name, tx] of Object.entries(paths)) {
    assert.ok(tx.data.endsWith(EXPECTED_SUFFIX_HEX), `${name}: calldata must end with the exact ERC-8021 suffix`);
    assert.deepEqual(parseDataSuffix(tx.data), { codes: [CODE], schemaId: 0 }, `${name}: suffix must decode to our code`);
    // And a dry-run send (offline signing) must succeed for each path.
    const sent = await sender.send(tx);
    assert.equal(sent.mode, 'dry-run', `${name}: dry-run send`);
    assert.match(sent.hash, /^0x[0-9a-f]{64}$/);
  }
});

test('TaggedSender refuses to sign an untagged transaction', async () => {
  const wallet = ethers.Wallet.createRandom();
  const sender = new TaggedSender(wallet, CODE, {});
  await assert.rejects(
    () => sender.send({ to: wallet.address, data: '0x1234', value: 0n, chainId: 42220 }),
    /Refusing to send untagged transaction/,
  );
});
