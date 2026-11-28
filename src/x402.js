import { ethers } from 'ethers';
import { USDT_CELO } from './config.js';

/**
 * x402 stretch goal (Track 2 — Online & Onchain Checkouts).
 *
 * Status: SEAM ONLY. This module implements the part of x402 we can do
 * correctly today and documents the rest:
 *
 * - Implemented: the HTTP 402 "Payment Required" response for a paid job
 *   endpoint, following the x402 shape (x402Version, accepts[] with scheme /
 *   network / asset / payTo / amount), and — per RULES.md §3b — declaring our
 *   ERC-8021 code in the `builder-code` extension of the 402 response. x402
 *   settlements are submitted by the Celo facilitator, so they cannot carry
 *   our calldata tag; the builder-code declaration is the documented stopgap,
 *   and our PayTo address must be registered at Loops sign-up.
 *
 * - TODO (deployment phase, needs a facilitator account): verify the client's
 *   payment payload (EIP-3009 signature) and settle it through the Celo x402
 *   facilitator (https://api.x402.celo.org — new accounts get up to 100 free
 *   mainnet settlement credits; after that, gas at cost + 0.3%). Only after
 *   settlement should the job execute. See README "Stretch goal: x402".
 */

export function buildPaymentRequired({ config, resource, description }) {
  const amount = ethers.parseUnits(config.x402PriceUsdt, 6).toString(); // USD₮ has 6 decimals
  return {
    status: 402,
    body: {
      x402Version: 1,
      error: 'Payment required',
      resource,
      accepts: [
        {
          scheme: 'exact',
          network: 'celo',
          chainId: config.chainId,
          asset: USDT_CELO,
          payTo: config.x402PayTo ?? null, // registered at Loops sign-up; set X402_PAYTO
          maxAmountRequired: amount,
          description,
          mimeType: 'application/json',
        },
      ],
      extensions: {
        // ERC-8021 builder-code declaration — the documented stopgap until
        // facilitator settlements carry Schema 2 tags (RULES.md §3b).
        'builder-code': { code: config.attributionTag },
      },
    },
  };
}
