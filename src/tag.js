/**
 * ERC-8021 attribution tag helper — the single place where calldata gets tagged.
 *
 * Wire format (Schema 0, per ERC-8021 and celo-org/attribution-tags INDEXERS.md):
 *
 *   [...calldata...] [code bytes : L] [length byte : L] [schema byte : 0x00] [marker : 16 bytes]
 *
 *   marker = 0x80218021802180218021802180218021  (the 4 bytes 0x80218021 repeated 8 times)
 *
 * The suffix is trailing metadata: the EVM ignores it when executing, indexers
 * read it from the tail of tx.input. Our program-assigned code (issued by
 * Loops House at enrollment) MUST be the code in the suffix — a self-derived
 * code would silently never be credited (see RULES.md §3b).
 *
 * Every transaction this project builds goes through `withTag()` (enforced by
 * the choke point in agent-wallet.js, and covered by test/tag.test.js).
 */

export const ERC8021_MARKER = '80218021802180218021802180218021'; // 16 bytes, hex, no 0x
export const ERC8021_SCHEMA_0 = 0x00;

/** Codes are [a-z0-9_], 1–32 chars (SDK encode-layer rule). */
const CODE_RE = /^[a-z0-9_]{1,32}$/;

export function assertValidCode(code) {
  if (typeof code !== 'string' || !CODE_RE.test(code)) {
    throw new Error(`Invalid ERC-8021 code: ${JSON.stringify(code)} (must match [a-z0-9_]{1,32})`);
  }
  return code;
}

function strip0x(hex) {
  return hex.startsWith('0x') ? hex.slice(2) : hex;
}

/**
 * Encode the ERC-8021 Schema 0 data suffix for a single code (or a list of
 * codes, comma-joined in one code field, per the spec).
 * Returns a 0x-prefixed hex string.
 */
export function toDataSuffix(codeOrCodes) {
  const codes = Array.isArray(codeOrCodes) ? codeOrCodes : [codeOrCodes];
  codes.forEach(assertValidCode);
  const field = Buffer.from(codes.join(','), 'ascii');
  if (field.length === 0 || field.length > 255) {
    throw new Error(`ERC-8021 code field length out of range: ${field.length}`);
  }
  const suffix = Buffer.concat([
    field,
    Buffer.from([field.length, ERC8021_SCHEMA_0]),
    Buffer.from(ERC8021_MARKER, 'hex'),
  ]);
  return '0x' + suffix.toString('hex');
}

/** True if the calldata already ends with any ERC-8021 marker. */
export function hasTag(calldata) {
  const hex = strip0x(calldata).toLowerCase();
  return hex.length >= 32 && hex.endsWith(ERC8021_MARKER);
}

/**
 * Append the attribution suffix for `code` to `calldata`.
 * Throws if the calldata is already tagged — double-tagging is a bug, and the
 * official SDK merges codes instead; we only ever carry our one assigned code.
 */
export function withTag(calldata, code) {
  if (typeof calldata !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(calldata)) {
    throw new Error('withTag: calldata must be a 0x-prefixed even-length hex string');
  }
  if (hasTag(calldata)) {
    throw new Error('withTag: calldata already carries an ERC-8021 suffix; refusing to double-tag');
  }
  return calldata + toDataSuffix(code).slice(2);
}

/**
 * Decode an ERC-8021 suffix from the tail of full calldata.
 * Mirrors the reference parser in celo-org/attribution-tags INDEXERS.md.
 * Returns { codes: string[], schemaId: number } or null.
 */
export function parseDataSuffix(calldata) {
  const bytes = Buffer.from(strip0x(calldata), 'hex');
  if (bytes.length < 19) return null;
  if (!bytes.subarray(bytes.length - 16).equals(Buffer.from(ERC8021_MARKER, 'hex'))) return null;
  const schemaId = bytes[bytes.length - 17];
  if (schemaId === 0) {
    const len = bytes[bytes.length - 18];
    if (len === 0 || bytes.length < 18 + len) return null;
    const field = bytes.subarray(bytes.length - 18 - len, bytes.length - 18).toString('ascii');
    return { codes: field.split(','), schemaId };
  }
  // Schema 2 (facilitator role-based CBOR) is not produced by this app.
  return null;
}
