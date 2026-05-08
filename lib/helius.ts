/**
 * Helius API wrapper for Solana transaction history.
 *
 * Follows the same Cited<T> contract as lib/goldrush.ts so the risk engine
 * can swap in these calls for the Solana path without touching rule logic.
 * Every function returns { data, evidence } — evidence is registered in the
 * dossier regardless of whether the downstream rule fires.
 *
 * Three functions:
 *   getHeliusTxHistory        — recent enhanced transactions (≈ getRecentTransactions)
 *   getHeliusEarliestTx       — oldest known transaction (≈ getEarliestTransactionDate)
 *   getHeliusCounterpartySet  — all unique wallet counterparties (≈ getDeepCounterpartySet)
 *
 * Address case: Solana base58 addresses are case-sensitive. We do NOT
 * lowercase them here. isSdnAddress() in lib/sdn.ts preserves non-0x
 * addresses as-is, so SDN matching works correctly.
 *
 * Free tier: 100,000 requests/month at https://dev.helius.xyz
 * Each Solana dossier costs 2–3 Helius calls (txHistory + earliestTx share
 * the same enhanced-tx page; counterpartySet reuses the same page).
 */

import { sha256Hex } from "./hash";
import { newEvidenceId, type ChainName, type Evidence } from "./types";
import type { Cited, DeepCounterpartySet, WalletTransaction } from "./goldrush";

export const HELIUS_API_VERSION = "v0";

/**
 * Combined result from a single Helius enhanced-transactions fetch.
 * Avoids a duplicate API call — getHeliusSolanaData fetches once and
 * derives both the WalletTransaction list and the counterparty set.
 */
export type HeliusSolanaData = {
  txHistory: Cited<WalletTransaction[]>;
  counterpartySet: Cited<DeepCounterpartySet>;
};

const HELIUS_REST = "https://api.helius.xyz";
const HELIUS_RPC = "https://mainnet.helius-rpc.com";

// Lamports per SOL. valueQuote on Solana transactions is returned in SOL
// (not USD) since we have no price oracle. Downstream rules that rely on
// USD thresholds (2-hop material gate, counterparty aggregates) are
// explicitly skipped for Solana in risk-engine.ts.
const LAMPORTS_PER_SOL = 1_000_000_000;

// ---- Internal Helius response shapes (minimal — only fields we consume) ----

type HeliusNativeTransfer = {
  fromUserAccount: string;
  toUserAccount: string;
  amount: number; // lamports
};

type HeliusTokenTransfer = {
  fromUserAccount: string;
  toUserAccount: string;
  tokenAmount: number;
  mint: string;
};

type HeliusEnrichedTx = {
  signature: string;
  slot: number;
  timestamp: number; // Unix seconds, may be null on very recent slots
  feePayer: string;
  type: string;
  nativeTransfers: HeliusNativeTransfer[] | null;
  tokenTransfers: HeliusTokenTransfer[] | null;
  transactionError: unknown; // null = success
};

type HeliusSignatureInfo = {
  signature: string;
  blockTime: number | null; // Unix seconds
};

// ---- Helpers ----------------------------------------------------------------

function apiKey(): string {
  const k = process.env.HELIUS_API_KEY;
  if (!k) {
    throw new Error(
      "HELIUS_API_KEY is not set. Get a free key (100k req/month) at https://dev.helius.xyz and add it to .env.local.",
    );
  }
  return k;
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildEvidence(args: {
  endpoint: string;
  endpoint_url: string;
  request_params: Record<string, unknown>;
  response_excerpt: unknown;
  tx_hashes: string[];
  block_heights: number[];
}): Evidence {
  const ev: Evidence = {
    id: newEvidenceId(),
    endpoint: args.endpoint,
    endpoint_url: args.endpoint_url,
    request_params: args.request_params,
    response_excerpt: args.response_excerpt,
    tx_hashes: args.tx_hashes,
    block_heights: args.block_heights,
    chain: "solana-mainnet" as ChainName,
    goldrush_api_version: `helius-${HELIUS_API_VERSION}`,
    fetched_at: nowIso(),
  };
  ev.payload_sha256 = sha256Hex(JSON.stringify(ev.response_excerpt));
  return ev;
}

// ---- Public API -------------------------------------------------------------

/**
 * Fetch recent Solana transactions once and derive both:
 *   1. WalletTransaction[] (same shape as GoldRush getRecentTransactions)
 *   2. DeepCounterpartySet (same shape as GoldRush getDeepCounterpartySet)
 *
 * Single API call — avoids the duplicate-fetch problem of calling
 * getHeliusTxHistory + getHeliusCounterpartySet in parallel.
 *
 * Field notes:
 * - `from`: feePayer (the wallet that signed and paid)
 * - `to`: primary recipient (first native or token transfer destination)
 * - `valueQuote`: 0 — no USD price oracle; downstream fields labeled _usd
 *   would be misleading if we put SOL amounts there
 * - `successful`: true when transactionError is null
 *
 * Counterparty set extracts addresses from BOTH native SOL transfers and
 * SPL token transfers (Helius resolves ATAs to owner wallets). Addresses
 * are stored in original base58 case — isSdnAddress() handles non-0x
 * addresses case-sensitively.
 *
 * Limit 100 — covers ~1 week of activity for typical wallets and stays
 * within free-tier budget.
 */
export async function getHeliusSolanaData(
  wallet: string,
): Promise<HeliusSolanaData> {
  const key = apiKey();
  const url =
    `${HELIUS_REST}/${HELIUS_API_VERSION}/addresses/${encodeURIComponent(wallet)}/transactions` +
    `?api-key=${key}&limit=100`;

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(
      `Helius getHeliusSolanaData: ${resp.status} ${await resp.text().catch(() => resp.statusText)}`,
    );
  }

  const raw: HeliusEnrichedTx[] = await resp.json();

  // ---- Derive WalletTransaction[] ----
  const txs: WalletTransaction[] = [];
  const txHashes: string[] = [];
  const blockHeights: number[] = [];

  // ---- Derive counterparty set in the same pass ----
  const cpSet = new Set<string>();
  let cpTxCount = 0;

  for (const t of raw) {
    if (!t?.signature) continue;

    // Primary recipient: first native transfer recipient, falling back to the
    // first token transfer recipient. Transactions with no transfers (e.g.
    // pure program invocations) will have an empty `to` — that's fine; the
    // feePayer still appears as a counterparty via the counterparty set.
    const nativeTo = t.nativeTransfers?.[0]?.toUserAccount ?? "";
    const tokenTo = t.tokenTransfers?.[0]?.toUserAccount ?? "";
    const to = nativeTo || tokenTo || "";

    txHashes.push(t.signature);
    if (t.slot) blockHeights.push(t.slot);

    txs.push({
      txHash: t.signature,
      blockHeight: t.slot ?? 0,
      blockSignedAt: t.timestamp ? new Date(t.timestamp * 1000).toISOString() : "",
      from: t.feePayer ?? "",
      to,
      valueQuote: 0, // no USD oracle — zero avoids misreading SOL as USD
      successful: t.transactionError == null,
    });

    // Counterparty extraction — all native + token transfer participants
    cpTxCount += 1;
    for (const n of t.nativeTransfers ?? []) {
      if (n.fromUserAccount && n.fromUserAccount !== wallet) {
        cpSet.add(n.fromUserAccount);
      }
      if (n.toUserAccount && n.toUserAccount !== wallet) {
        cpSet.add(n.toUserAccount);
      }
    }
    for (const tok of t.tokenTransfers ?? []) {
      if (tok.fromUserAccount && tok.fromUserAccount !== wallet) {
        cpSet.add(tok.fromUserAccount);
      }
      if (tok.toUserAccount && tok.toUserAccount !== wallet) {
        cpSet.add(tok.toUserAccount);
      }
    }
  }

  const endpointUrl = `${HELIUS_REST}/${HELIUS_API_VERSION}/addresses/${wallet}/transactions`;

  const txEvidence = buildEvidence({
    endpoint: "helius:EnhancedTransactionsAPI.getAddressTransactions",
    endpoint_url: endpointUrl,
    request_params: { wallet, limit: 100 },
    response_excerpt: {
      item_count: txs.length,
      first: txs.slice(0, 3),
      last: txs.slice(-3),
    },
    tx_hashes: txHashes.slice(0, 100),
    block_heights: blockHeights.slice(0, 100),
  });

  const cpEvidence = buildEvidence({
    endpoint: "helius:EnhancedTransactionsAPI.getAddressTransactions (counterparty sweep)",
    endpoint_url: endpointUrl,
    request_params: { wallet, limit: 100 },
    response_excerpt: {
      transactions_examined: cpTxCount,
      unique_counterparties: cpSet.size,
      has_more: raw.length === 100,
    },
    tx_hashes: txHashes.slice(0, 100),
    block_heights: [],
  });

  return {
    txHistory: { data: txs, evidence: txEvidence },
    counterpartySet: {
      data: {
        addresses: [...cpSet],
        pages_scanned: 1,
        transactions_examined: cpTxCount,
        has_more: raw.length === 100,
      },
      evidence: cpEvidence,
    },
  };
}

/**
 * Earliest known transaction for a Solana wallet.
 *
 * Uses the Helius RPC `getSignaturesForAddress` method (signatures are
 * returned newest-first; we paginate to the oldest page). Caps at 3 pages
 * × 1,000 signatures = 3,000 signatures — sufficient for the `fresh_wallet`
 * rule (7-day threshold) on all but the most active wallets.
 *
 * For wallets with > 3,000 transactions we report the oldest transaction in
 * the sample window, not the true genesis tx. The fresh_wallet rule fires
 * only if the wallet is < 7 days old; if the 3,000th tx was signed 8+ days
 * ago, the rule correctly does not fire.
 */
export async function getHeliusEarliestTx(
  wallet: string,
): Promise<Cited<{ earliestBlockSignedAt: string | null }>> {
  const key = apiKey();
  const rpcUrl = `${HELIUS_RPC}/?api-key=${key}`;

  const maxPages = 3;
  const pageSize = 1000;

  let cursor: string | undefined;
  let oldestBlockTime: number | null = null;
  let oldestSignature: string | null = null;
  let totalScanned = 0;

  for (let page = 0; page < maxPages; page++) {
    const params: [string, Record<string, unknown>] = [
      wallet,
      {
        limit: pageSize,
        commitment: "finalized",
        ...(cursor ? { before: cursor } : {}),
      },
    ];

    const rpcResp = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getSignaturesForAddress",
        params,
      }),
    });

    if (!rpcResp.ok) {
      throw new Error(`Helius RPC getSignaturesForAddress: ${rpcResp.status}`);
    }

    const json: { result: HeliusSignatureInfo[] } = await rpcResp.json();
    const sigs = json.result ?? [];

    if (sigs.length === 0) break;

    totalScanned += sigs.length;

    // Signatures come newest-first; the last item is the oldest in the page.
    const oldest = sigs[sigs.length - 1];
    if (oldest.blockTime != null) {
      oldestBlockTime = oldest.blockTime;
      oldestSignature = oldest.signature;
    }

    if (sigs.length < pageSize) break; // reached the beginning of history

    cursor = oldest.signature;
  }

  const earliestBlockSignedAt = oldestBlockTime
    ? new Date(oldestBlockTime * 1000).toISOString()
    : null;

  const evidence = buildEvidence({
    endpoint: "helius:RPC.getSignaturesForAddress (paginated, earliest-tx scan)",
    endpoint_url: `${HELIUS_RPC}/`,
    request_params: { wallet, max_pages: maxPages, page_size: pageSize },
    response_excerpt: {
      total_signatures_scanned: totalScanned,
      oldest_signature: oldestSignature,
      oldest_block_time_iso: earliestBlockSignedAt,
      capped: totalScanned >= maxPages * pageSize,
    },
    tx_hashes: oldestSignature ? [oldestSignature] : [],
    block_heights: [],
  });

  return { data: { earliestBlockSignedAt }, evidence };
}

