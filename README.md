# SelfGate Agent

**A Celo mainnet agent service gated by Self Agent ID.** Only agents backed by a real, fresh human proof can request work. The service's job is **timestamped on-chain attestation**: a verified agent submits a message or document digest, and the service writes a permanent, publicly verifiable record of it to an `AttestationLog` contract on Celo mainnet.

Built for the **Celo "Agents Open for Business" hackathon**, primarily **Track 3 — Verified Agent Payments (Self Agent ID)**, with an x402 seam prepared for Track 2.

- Agent wallet: `0xbAB76a15A9c8428f52abf202372dbD1e86dC5f76`
- Chain: Celo mainnet (42220), public RPC `https://forno.celo.org`
- ERC-8004 Identity Registry: `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`
- Self Agent ID registry: `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`
- Attribution code (ERC-8021, issued by Loops House at enrollment): `celo_5c0c57b82ed7`

## Why this exists

Agent services have a sybil problem: anyone can spin up a thousand agent keys in a second, so an open agent API cannot tell a accountable counterparty from a bot swarm. Self Agent ID fixes the identity side — an agent key bound to a human's passport proof, verifiable on-chain by anyone, with no personal data exposed.

SelfGate turns that into a working service pattern:

1. **The gate is the product.** Before serving anything, the service checks the caller's Self Agent ID against the Self registry on Celo mainnet, using Self's documented rule (below).
2. **The job is real and permanent.** An attestation is a small job with lasting value: "this digest existed at this time, attested by an agent a verified human stands behind" — usable for timestamping creative work, agreements, model outputs, or deliverables. Because every record in the `AttestationLog` passed the Self gate, the log itself is sybil-resistant: entries are attributable to human-backed agents, not anonymous key farms.
3. **Limits are part of the design.** The track rewards services that "serve, pay, or limit" an agent — SelfGate enforces a per-agent job limit (default 5 jobs/hour), so one verified human's agents get fair, bounded access.

## How the Self Agent ID gate works

Implemented in `src/self-gate.js`, exactly as documented by Self (docs.self.xyz, *Gating smart contracts*):

```
verified  ⇔  isVerifiedAgent(agentKey) && isProofFresh(getAgentId(agentKey))
agentKey  =  the agent address left-padded to bytes32
```

- `isVerifiedAgent` alone is **not** sufficient — it stays true after a proof expires, so `isProofFresh` is always checked too.
- We also require the proof provider to be Self's own provider (`getProofProvider(agentId) == selfProofProvider()`), step 3 of the same guide.
- The gate is checked **twice**: once when a session is issued, and again at serve time for every job (a proof can expire in between).
- Ownership is proven cryptographically: the caller signs a single-use challenge message with the agent key, and the service recovers the signer before consulting the registry — nobody can borrow someone else's verified address.
- The service reads only two booleans, an agent ID and a proof expiry from the registry. No personal data is requested, read, or stored.

Request flow:

```
POST /v1/challenge  { address }             → message to sign
POST /v1/verify     { address, signature }  → session token (if Self-verified)
POST /v1/jobs/attest (Bearer token) { message } | { digest, metadataURI? }
                                            → { txHash, digest, explorer link }
GET  /                                       → public service info
```

## Attribution tag (ERC-8021) — wired into every transaction

Every transaction this project sends carries the attribution suffix for our Loops-issued code, appended to the calldata:

```
[calldata][ascii code][length byte][schema 0x00][marker 0x80218021…×8]
```

The wiring is structural, not per-call-site discipline (`src/tag.js`, `src/agent-wallet.js`):

- All transactions are built and dispatched through one choke point, `TaggedSender`, which appends the suffix and then **re-parses the final calldata and refuses to sign or send unless the suffix decodes back to our issued code**. A code path that forgets the tag fails loudly instead of silently producing an uncredited transaction.
- This covers *every* path: ERC-8004 `register()` / `setAgentURI()`, the `AttestationLog` deployment, every attestation job, and plain transfers. Unit tests assert the exact suffix bytes on all five paths (`test/tag.test.js`).
- The code comes from config (`ATTRIBUTION_TAG` env, or `attribution-tag.txt`), never from a self-derivation — per the rules, a self-derived code would silently never be credited.
- x402 settlements are submitted by the Celo facilitator and cannot carry a calldata tag; for the paid endpoint we declare the code in the `builder-code` extension of the 402 response, the documented stopgap (see `src/x402.js`).

## Architecture

```
src/
  config.js       env/file configuration; Celo mainnet constants
  tag.js          ERC-8021 Schema 0 suffix encode/decode (single helper)
  self-gate.js    Self registry client (onchain) + mock gate for local runs
  agent-wallet.js key loading + TaggedSender, the transaction choke point
  attestation.js  digest + AttestationLog transaction builder
  x402.js         Track 2 stretch seam: 402 response with builder-code
  server.js       HTTP service (node:http, no framework)
contracts/
  AttestationLog.sol       event-log contract; only the agent wallet writes
  AttestationLog.abi.json  ABI used by the service
scripts/
  compile.js              solc-js → AttestationLog.bytecode.json
  deploy-attestation.js   tagged deployment of AttestationLog
  register-erc8004.js     tagged ERC-8004 register() / setAgentURI()
agent-registration.json   ERC-8004 registration file (update the endpoint
                          URLs when the service is hosted, before registering)
test/                     node:test suites (17 tests, all local)
```

The agent's private key is loaded at runtime from `AGENT_WALLET_FILE`, a JSON file kept **outside** this repository. It is never hardcoded, logged, or returned by the API.

## Setup & run

```bash
npm install
cp .env.example .env   # then fill in the values

# Local run with the mock Self gate (no mainnet needed):
SELF_GATE_MODE=mock SELF_MOCK_VERIFIED=0xYourAgentAddress \
ATTESTATION_CONTRACT=0xYourAttestationLog npm start

npm test               # 17 local tests: tagging, gate rule, job flow
```

`BROADCAST=false` (the default) makes the service sign transactions but never send them — the full flow can be exercised safely before the wallet is funded.

## Deployment run-order (mainnet)

Faucets are open until 7 Dec; amounts are per claim. Full details are also in the header of `scripts/register-erc8004.js`.

1. **Claim CELO** (gas): https://app.faucetdrops.io/faucet/celo-agentic-hackathons-celo-3585 — code `PM2M4C` — 0.25 CELO to the agent wallet.
2. **Claim USD₮** (test payments): https://app.faucetdrops.io/faucet/celo-agentic-hackathons-usdt-c654 — code `QXO4ND` — 0.10 USD₮ (first come, first served).
3. **Deploy the attestation contract:** `npm run compile && node scripts/deploy-attestation.js --broadcast` → set `ATTESTATION_CONTRACT`.
4. **Register on ERC-8004:** update the endpoint URLs in `agent-registration.json`, then `node scripts/register-erc8004.js --broadcast` → add the returned agent ID to the file's `registrations` → `node scripts/register-erc8004.js --set-uri <AGENT_ID> --broadcast` → set `ERC8004_AGENT_ID`.
5. **Run the service** with `SELF_GATE_MODE=onchain` and `BROADCAST=true`.

The attribution tag was wired before the first transaction (step 3 onwards) — it cannot be added retroactively, which is why the choke point exists.

## What Ethan (the human) must do — the one credential step

Everything above is code the agent operates itself. Exactly one thing cannot be automated, by design: **a Self Agent ID only exists after a human binds an agent key with a passport proof in the Self app** (ZK proof on the phone; no personal data leaves it). For the live demo, Ethan must:

1. Install the **Self app** and register an agent key he controls (his "user agent") — this is the named, human-backed user who requests a real attestation job.
2. Ideally also bind this service's agent wallet, so the service itself is a Self-verified agent (the registry allows up to 10 agents per human on Celo mainnet).

Until that is done, the service runs in `SELF_GATE_MODE=mock` locally; responses in mock mode are labelled as mock and are never presented as real Self proofs. The verification code path itself (registry address, interface, rule, provider check) is complete and unit-tested against the documented interface — the only missing input is the human proof on the other side of the registry.

## Stretch goal: x402 paid jobs (Track 2)

`POST /v1/jobs/attest-paid` (behind `X402_ENABLED`) returns a proper x402 `402 Payment Required` payload priced in USD₮ on Celo, with our code declared in the `builder-code` extension and `payTo` set from `X402_PAYTO` (registered at Loops sign-up). Remaining work, deliberately not faked: verifying the client's EIP-3009 payment payload and settling through the Celo x402 facilitator (new accounts get up to 100 free mainnet settlement credits; then gas at cost + 0.3%). Only after settlement should the paid job execute.

## Demo

<!-- TODO (deployment phase): link the demo video and the live service URL here,
     plus the Celoscan links for: the ERC-8004 register() tx, the AttestationLog
     deployment, and the first attestation job by the named verified user. -->

- Live service: *(to be added when hosted)*
- Demo video: *(to be added)*
- First tagged transactions: *(Celoscan links to be added)*

## Honest notes

- No earnings are promised or implied; this is a hackathon entry, not a product launch.
- Test results quoted here are from local unit tests (mock gate, offline signing, stubbed registry). Mainnet behaviour is exercised only in the deployment run-order above.
- The `services` endpoints in `agent-registration.json` are placeholders until the service is hosted; they must be updated before registration so judges and other agents can reach the service.
