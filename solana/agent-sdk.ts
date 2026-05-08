/**
 * Sentry402 Agent SDK — zero-dependency compliance check for Solana agents.
 *
 * Implements the x402 protocol flow: fetch → 402 → sign → retry → dossier.
 * The caller provides a signPayment callback so the SDK stays framework-
 * agnostic — ElizaOS, Olas, and custom agents each bring their own signer.
 *
 * Usage:
 *
 *   import { Sentry402Client } from "./agent-sdk";
 *   import type { RiskDossier } from "../lib/types";
 *
 *   const client = new Sentry402Client({
 *     baseUrl: "https://sentry402.vercel.app",
 *     signPayment: async (paymentRequirements) => {
 *       // Sign with your agent's EVM wallet (Base Sepolia USDC).
 *       // Return the base64-encoded X-PAYMENT header value.
 *       return myWallet.signX402Payment(paymentRequirements);
 *     },
 *   });
 *
 *   // Pre-transfer compliance check
 *   const dossier = await client.checkWallet("solana-mainnet", destinationWallet);
 *   if (dossier.severity === "high" || dossier.severity === "critical") {
 *     console.log("BLOCKED:", dossier.headline);
 *     // Embed dossier in agent reasoning trace for auditability
 *   } else {
 *     await transfer(destinationWallet, amount);
 *   }
 */

export type ChainName =
  | "eth-mainnet"
  | "base-mainnet"
  | "matic-mainnet"
  | "bsc-mainnet"
  | "arbitrum-mainnet"
  | "optimism-mainnet"
  | "solana-mainnet";

export type Severity = "info" | "low" | "medium" | "high" | "critical";

export type PaymentRequirement = {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra?: Record<string, unknown>;
};

export type PaymentRequiredResponse = {
  x402Version: number;
  accepts: PaymentRequirement[];
  error: string;
};

export type RiskDossierSummary = {
  wallet: string;
  chain: ChainName;
  overall_score: number;
  severity: Severity;
  headline: string;
  signal_count: number;
  generation_id: string;
  generated_at: string;
};

export type Sentry402Config = {
  baseUrl: string;
  signPayment: (requirements: PaymentRequirement[]) => Promise<string>;
  maxRetries?: number;
  timeoutMs?: number;
};

export class Sentry402Error extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "Sentry402Error";
  }
}

export class Sentry402Client {
  private baseUrl: string;
  private signPayment: (reqs: PaymentRequirement[]) => Promise<string>;
  private maxRetries: number;
  private timeoutMs: number;

  constructor(config: Sentry402Config) {
    this.baseUrl = config.baseUrl.replace(/\/$/, "");
    this.signPayment = config.signPayment;
    this.maxRetries = config.maxRetries ?? 1;
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  /**
   * Full x402 flow: fetch → 402 → sign → retry → return dossier.
   * Throws Sentry402Error on non-recoverable failures.
   */
  async checkWallet(chain: ChainName, wallet: string): Promise<RiskDossierFull> {
    const url = `${this.baseUrl}/api/risk/paid?chain=${encodeURIComponent(chain)}&wallet=${encodeURIComponent(wallet)}`;

    const firstResp = await this.fetchWithTimeout(url, {});

    if (firstResp.status === 200) {
      return firstResp.json();
    }

    if (firstResp.status !== 402) {
      const body = await firstResp.text().catch(() => "");
      throw new Sentry402Error(
        `Unexpected status ${firstResp.status}: ${body}`,
        firstResp.status,
        body,
      );
    }

    const paymentRequired: PaymentRequiredResponse = await firstResp.json();
    if (!paymentRequired.accepts || paymentRequired.accepts.length === 0) {
      throw new Sentry402Error(
        "402 response missing payment requirements",
        402,
        paymentRequired,
      );
    }

    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const paymentHeader = await this.signPayment(paymentRequired.accepts);
        const paidResp = await this.fetchWithTimeout(url, {
          headers: { "x-payment": paymentHeader },
        });

        if (paidResp.status === 200) {
          return paidResp.json();
        }

        const body = await paidResp.text().catch(() => "");
        lastError = new Sentry402Error(
          `Payment rejected (${paidResp.status}): ${body}`,
          paidResp.status,
          body,
        );
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastError ?? new Sentry402Error("Payment failed after retries", 402);
  }

  /**
   * Convenience: check + return a compact summary suitable for embedding
   * in an agent reasoning trace without the full evidence payload.
   */
  async checkWalletSummary(
    chain: ChainName,
    wallet: string,
  ): Promise<RiskDossierSummary> {
    const dossier = await this.checkWallet(chain, wallet);
    return {
      wallet: dossier.subject.wallet,
      chain: dossier.subject.chain,
      overall_score: dossier.overall_score,
      severity: dossier.severity,
      headline: dossier.headline,
      signal_count: dossier.signals.length,
      generation_id: dossier.metadata.generation_id,
      generated_at: dossier.metadata.generated_at,
    };
  }

  /**
   * Check whether a transfer should proceed. Returns { allow, dossier }.
   * `allow` is false when severity is high or critical.
   */
  async preTransferCheck(
    chain: ChainName,
    wallet: string,
  ): Promise<{ allow: boolean; dossier: RiskDossierFull }> {
    const dossier = await this.checkWallet(chain, wallet);
    const blocked = dossier.severity === "high" || dossier.severity === "critical";
    return { allow: !blocked, dossier };
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

// Minimal dossier type — avoids importing from ../lib/types.ts so the SDK
// can be copied standalone into an agent project without the full sentry402
// dependency tree. Fields mirror RiskDossier from lib/types.ts.
export type RiskDossierFull = {
  subject: {
    wallet: string;
    chain: ChainName;
    queried_at: string;
    label?: string;
    first_seen_at?: string;
    holdings?: Array<{
      symbol: string;
      contract_address: string;
      balance_usd: number;
    }>;
    recent_activity?: Array<{
      tx_hash: string;
      block_signed_at: string;
      direction: "in" | "out" | "self";
      counterparty: string;
      counterparty_label?: string;
      value_usd: number;
    }>;
  };
  overall_score: number;
  severity: Severity;
  headline: string;
  signals: Array<{
    id: string;
    type: string;
    severity: Severity;
    title: string;
    rationale: string;
    evidence_ids: string[];
    score_contribution: number;
    metadata?: Record<string, unknown>;
  }>;
  evidence: Record<string, unknown>;
  metadata: {
    rule_pack_version: string;
    rule_pack_sha256: string;
    sdn_list_version: string;
    goldrush_api_version: string;
    generation_id: string;
    generated_at: string;
  };
};
