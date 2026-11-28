/**
 * Compile contracts/AttestationLog.sol with solc-js (devDependency) and write
 * the creation bytecode to contracts/AttestationLog.bytecode.json.
 * Run: npm run compile
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(resolve(ROOT, 'contracts', 'AttestationLog.sol'), 'utf8');

const input = {
  language: 'Solidity',
  sources: { 'AttestationLog.sol': { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter((e) => e.severity === 'error');
if (errors.length > 0) {
  for (const e of errors) console.error(e.formattedMessage);
  process.exit(1);
}
const compiled = output.contracts['AttestationLog.sol'].AttestationLog;
const bytecode = '0x' + compiled.evm.bytecode.object;
writeFileSync(
  resolve(ROOT, 'contracts', 'AttestationLog.bytecode.json'),
  JSON.stringify({ bytecode }, null, 2) + '\n',
);
console.log(`Compiled AttestationLog: ${(bytecode.length - 2) / 2} bytes of init code`);
console.log('Wrote contracts/AttestationLog.bytecode.json');
