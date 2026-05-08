# Sentry402

[![Powered by GoldRush](https://img.shields.io/badge/powered%20by-GoldRush-d4a017?style=flat-square)](https://goldrush.dev)
[![Solana via Helius](https://img.shields.io/badge/Solana-Helius-9945FF?style=flat-square)](https://helius.dev)
[![x402 Protocol](https://img.shields.io/badge/x402-Base%20Sepolia-0052FF?style=flat-square)](https://x402.org)
[![Built for compliance](https://img.shields.io/badge/built%20for-compliance-3a4658?style=flat-square)](#why-this-exists)

**Audit-grade wallet risk and counterparty due-diligence — every score citation-bound to a GoldRush API call, transaction hash, and dataset version. Pay-per-call via x402 so AI agents can buy compliance data without a $30K seat.**

Built for the [Covalent GoldRush hackathon](https://earn.superteam.fun/listing/build-with-goldrush-track-powered-by-covalent) — Compliance & Risk track. May 2026.

**Live demo:** <https://sentry402.vercel.app>
**Repo:** <https://github.com/vallhalorz/sentry402>

Try the OFAC SDN demo immediately — paste `0xcB74874f1e06Fcf80A306e06e5379A44B488bA2D` (Amnokgang Technology Development Company, DPRK, OFAC-designated 2026-03-12) on Ethereum chain. Score returns 100/100 critical with two cited indicators and a regulator-defensible evidence appendix.

## What it is, in one screenshot's worth

Paste a wallet → get a deterministic, regulator-defensible risk dossier:

- **Score 0–100** with severity (info / low / medium / high / critical)
- **Itemized signals** — each carries SAR vocabulary (structuring, layering, indicia of ML), FATF Recommendation references, FinCEN SAR Form 111 type codes
- **Evidence appendix** — every signal cites the exact GoldRush API endpoint, request, response excerpt, tx hashes, block heights, dataset version, and timestamp that produced it
- **Reproducibility metadata** mirroring FCA 2024 documentation requirements: rule pack version + sha256, OFAC SDN list version, GoldRush API version, generation ULID
- **Two formats** — JSON (machine-readable, agent / SAR exhibit attachment) and SAR-style HTML/PDF mirroring FinCEN Form 111 sectioning

## Why this exists

Compliance teams have two problems:

1. **The $30K problem.** Chainalysis, TRM, Elliptic start at $20K–$100K/yr. Solo crypto firms, OTC desks, MiCA-CASPs, and small MSBs can't justify the spend, so they fall back to manual blockchain-explorer triage and copy/paste workflows ("Frankenstein tooling," per KYC-Chain 2025).
2. **The defensibility problem.** Even enterprise tools score wallets opaquely. The Chainalysis Reactor lead testified in court they were "unaware of formal scientific error-rate studies" for their tool. The FCA in 2024 told regulated firms they must document which platform version + entity attribution database version produced each compliance decision. No major vendor ships that primitive.

Sentry402 ships both: pay-per-call (via GoldRush x402) so the price floor isn't $30K, and **citation-bound by construction** so every flag survives a SAR exhibit review.

## How it works

1. **You paste a wallet.** Or your AI agent calls `GET /api/risk?chain=base-mainnet&wallet=0x…` (with x402 payment if mainnet path).
2. **Sentry402 runs a deterministic rule pack** against GoldRush's Foundational and Streaming APIs. Every rule that fires emits a Signal that cites Evidence — the exact endpoint, request, response excerpt, tx hashes, and dataset version that produced the finding.
3. **You get a RiskDossier.** Score (0–100), severity (low/medium/high/critical), itemized signals with FATF / FinCEN / MiCA references where applicable, and the full evidence ledger. Exportable as JSON (machine-readable) or SAR-style PDF (regulator-readable).

The deliberate constraint: **no LLM-generated facts in the dossier.** The deterministic rule layer is the source of truth. Any LLM narration sits on top and must cite Evidence ids verbatim — never introduce a fact.

## Stack

- Next.js 15 + TypeScript + Tailwind
- `@covalenthq/client-sdk` for GoldRush Foundational API (EVM chains)
- Helius Enhanced Transactions API + RPC (`lib/helius.ts`) for Solana decoded tx history, counterparty sweep, and wallet age
- GoldRush Streaming API for real-time drainer detection (Telegram bot)
- Hand-rolled x402 payment gate for `/api/risk/paid` (matches the protocol spec; we tried `x402-next` first but hit Next 15 ESM resolution issues)
- Local OFAC SDN feed (refreshed daily from Treasury)

## Data sources and endpoints

### GoldRush (EVM chains)

| Use case | Endpoint |
|---|---|
| Token balances (all chains incl. Solana) | `BalanceService.getTokenBalancesForWalletAddress` |
| Approvals + USD value-at-risk | `SecurityService.getApprovals` |
| Earliest tx (true wallet age) | `TransactionService.getEarliestTransactionsForAddress` |
| Recent transaction history | `TransactionService.getAllTransactionsForAddressByPage` |
| Deep counterparty sweep (up to 500 tx) | `TransactionService.getAllTransactionsForAddress` (paginated) |
| ERC-20 transfer counterparty sweep | `BalanceService.getErc20TransfersForWalletAddress` |
| Live drainer detection (planned) | Streaming API (token-transfer + approval log subscription) |

### Helius (Solana)

| Use case | Endpoint |
|---|---|
| Decoded tx history + counterparty sweep | Enhanced Transactions API: `GET /v0/addresses/{wallet}/transactions` |
| Earliest tx (wallet age for `fresh_wallet` rule) | RPC: `getSignaturesForAddress` (paginated, up to 3,000 sigs) |

## Two endpoints, two price tiers

Sentry402 exposes the same dossier through two paths:

- **`GET /api/risk?chain=…&wallet=…`** — free, used by the dashboard at `/`. For compliance officers evaluating the product. No payment, no API key.
- **`GET /api/risk/paid?chain=…&wallet=…`** — x402-gated at **$0.05 per dossier** on Base Sepolia. For AI agents and production integrations. No signup, no monthly contract — agents pay from a wallet, get a deterministic cited dossier back.

```bash
# Without payment — 402 Payment Required + x402 payment instructions
curl -i 'http://localhost:3000/api/risk/paid?chain=eth-mainnet&wallet=0xcB74874f1e06Fcf80A306e06e5379A44B488bA2D'

# With x402 payment header — 200 OK + cited RiskDossier
curl -i -H 'X-PAYMENT: <signed-payment-payload>' \
  'http://localhost:3000/api/risk/paid?chain=eth-mainnet&wallet=0xcB74874f1e06Fcf80A306e06e5379A44B488bA2D'
```

The x402 wrapper is hand-rolled in `app/api/risk/paid/route.ts` — the same approach AgentGuard402 uses. We initially tried [`x402-next`](https://www.npmjs.com/package/x402-next) but hit Next 15 ESM resolution issues; the protocol is small enough that 60 lines of Next route handler covers the 402-with-`accepts`-body and the 200-with-`x-payment-response`-header round-trip. Settlement runs on Base Sepolia testnet — GoldRush's own x402 service is also testnet-only today, with mainnet "coming soon" per their docs. We don't pretend testnet USDC is real settlement; the demo is testnet-honest.

To configure your own receiving wallet, set `X402_PAY_TO_ADDRESS=0x…` in `.env.local`. Without it the endpoint pays to the zero address (demo placeholder).

## Stablecoin compliance signals

Sentry402 carries a curated stablecoin issuer registry and a publicly-disclosed issuer-freeze list. Six cited rules surface signals that compliance officers actually need:

1. **`stablecoin_issuer_compliance`** — informational profile of the wallet's stablecoin holdings broken down by issuer freeze-cooperation policy (Tether, Circle, Paxos, MakerDAO, etc.). Pulls from each issuer's quarterly transparency report.
2. **`stablecoin_non_cooperative_issuer`** — critical-severity flag if the wallet holds A7A5 or any sanctions-evasion-vehicle stablecoin per CSIS December 2025 FPSI gap analysis.
3. **`stablecoin_mica_emt_non_compliant`** — medium-severity for EU CASPs: holdings in stablecoins whose issuers have not obtained MiCA EMT authorization (USDT, FDUSD, BUSD, etc.). Effective 2026-07-01, EU CASPs cannot facilitate trades of non-EMT stablecoins for EU customers.
4. **`stablecoin_issuer_frozen_match`** — high-severity: counterparty has been publicly frozen by Tether / Circle / Paxos via on-chain freeze authority. Distinct from OFAC SDN — issuer freezes indicate the issuer's own AML team determined the address risky enough to lock the asset.
5. **`stablecoin_velocity_typology`** — medium-severity: high stablecoin transactional velocity in the last 24 hours. Typology element of DPRK IT-worker laundering networks (ZachXBT July 2025 documentation, FATF Targeted Update June 2025 §IT-worker schemes) and Asian scam-center funnel patterns (Chainalysis Crypto Crime Report 2026).
6. **`stablecoin_dprk_cluster_proximity`** — critical-severity: subject has direct interaction with the 21 stablecoin (USDT) addresses designated by OFAC SB0416 on 2026-03-12 as part of the DPRK IT-worker network. Complements `sanctions_adjacency` by citing the stablecoin-laundering typology, not just the SDN match.

Every signal is citation-bound to its source: Tether/Circle/Paxos transparency reports, ESMA MiCA EMT register, CSIS GENIUS Act FPSI report, FATF Targeted Update, Treasury press release SB0416, ZachXBT public research thread.

The dossier metadata pins `stablecoin_registry_version` and `issuer_frozen_list_version` alongside the rule pack version and OFAC SDN list version. Re-running the same wallet against the same versions returns a deterministic dossier — FCA 2024 reproducibility extended to stablecoin compliance.

## Solana coverage

Solana dossiers use two data sources in combination:

- **GoldRush** — token balances (SPL assets, USD valuation)
- **Helius Enhanced Transactions API** (`lib/helius.ts`) — decoded transaction history, counterparty sweep (native SOL + SPL token transfers resolved to owner wallets via ATAs), wallet age

**Rules active on Solana:** `ofac_direct_match`, `fresh_wallet`, `high_velocity`, `sanctions_adjacency_hop1`, `stablecoin_dprk_cluster_proximity`, `stablecoin_issuer_frozen_match`

**Known gaps** (documented in every Solana dossier's `coverage_advisory` signal):
- No SPL token approval inventory — Solana has no ERC-20 approval analogue, so `approval_value_at_risk`, `unlimited_approval`, and `drainer_pattern` don't apply
- No 2-hop counterparty walk — requires a USD price oracle to evaluate material-flow thresholds
- No stablecoin velocity rule — SPL mint addresses aren't present as `from`/`to` counterparties in the tx shape
- `value_usd` fields in the dossier are zero for Solana — no price oracle

EVM chains (Ethereum, Base, Polygon, BNB, Arbitrum, Optimism) have full coverage.

**Requires `HELIUS_API_KEY`** — free tier (100k req/month) at [dev.helius.xyz](https://dev.helius.xyz). Without it, Solana dossiers fall back to balance-only mode.

**Solana SDN entries:** 1 real OFAC address (Rolan Sokolovski, EO 14059 narcotics, 2025-11-19) + 3 DPRK Lazarus cluster demo placeholders (OSINT attribution, marked for replacement with verified addresses). The cluster entries carry `cluster: "SB0416_DPRK"` and trigger `stablecoin_dprk_cluster_proximity`.

## The watchdog agent

`agent/sentry402-agent.mjs` is a read-only Node.js script that calls `/api/risk/paid` for one or more wallets, pays per request via x402 (testnet for now), and posts a cited evidence packet to Telegram (or stdout) when severity ≥ high. The brief's exact phrase: "deploy persistent monitors that watch for drainer approvals, sudden LP pulls, or phishing airdrops and alert your agent in real time." The agent never holds, signs, or moves funds.

```bash
# Single scan, alerts to stdout if severity >= high
npm run agent -- 0xcB74874f1e06Fcf80A306e06e5379A44B488bA2D

# Watch mode — poll every 60s
npm run agent:watch -- 0xcB74... 0x9Be5... 0x76EA...

# With Telegram (set TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID in .env.local)
TELEGRAM_BOT_TOKEN=… TELEGRAM_CHAT_ID=… npm run agent -- 0xcB74…
```

## Agent SDK (`solana/agent-sdk.ts`)

`solana/agent-sdk.ts` is a zero-dependency, callback-based SDK for embedding compliance checks into AI agents (ElizaOS, Olas, or custom agents). The caller supplies an EVM signer via `signPayment`; the SDK handles the x402 round-trip internally.

```typescript
import { Sentry402Client } from "./solana/agent-sdk";

const client = new Sentry402Client({
  baseUrl: "https://sentry402.vercel.app",
  signPayment: async (requirements) => {
    return myWallet.signX402Payment(requirements); // caller supplies EVM signer
  },
});

// Pre-transfer compliance check
const { allow, dossier } = await client.preTransferCheck("solana-mainnet", destination);
if (!allow) {
  console.log("Transfer blocked:", dossier.headline);
  // Embed dossier in agent reasoning trace for auditability
}
```

No credentials in the SDK. Payment is on Base Sepolia testnet. Settlement is EVM-only; compliance checks run on any chain including Solana. The SDK mirrors types from `lib/types.ts` so dossiers are consistent between the dashboard API and agent integrations.

## Coverage matrix

`scripts/test-coverage.mjs` runs every entry in our SDN seed list plus a curated set of clean wallets through the engine and writes a markdown report to [`TESTING.md`](./TESTING.md). Cohorts:

- **Active OFAC SDN** — DPRK SB0416 (2026-03-12) + Lazarus (ByBit 2025-02, Ronin Bridge 2022-04). Expected verdict: `block`.
- **Tornado Cash historic** — original 2022-08-08 OFAC EO 13694 designation, delisted 2025-03-21 per Texas Federal Court permanent injunction. Expected: `tornado_cash_historic_exposure` signal (informational), verdict stays `allow`.
- **Clean wallets** — high-profile named addresses; any non-`allow` verdict is recorded as a false positive.

```bash
npm run test:coverage              # against production
npm run test:coverage:local        # against http://localhost:3000
```

Exit code is non-zero if any active SDN was missed or any clean wallet false-positived — suitable for CI gating.

## Reproducibility

Every dossier carries:
- `rule_pack_version` + sha256 of compiled rules
- `sdn_list_version` (OFAC SDN snapshot date)
- `goldrush_api_version`
- `generation_id` (ULID)
- `generated_at` (ISO 8601 UTC)

Solana dossiers additionally record the Helius API version in each Evidence record (`goldrush_api_version: "helius-v0"`), maintaining the same citation-bound reproducibility guarantee.

Re-running the same wallet against the same versions returns the same dossier.

## Local setup

```bash
cp .env.example .env.local
# Required: GOLDRUSH_API_KEY — Vibe Coding plan, $10/mo at goldrush.dev
# For Solana: HELIUS_API_KEY — free tier (100k req/month) at dev.helius.xyz
#   Without it, Solana dossiers fall back to balance-only mode
npm install
npm run dev
```

Then open <http://localhost:3000>.

## Status

Post-hackathon active development. Live at [sentry402.vercel.app](https://sentry402.vercel.app).

## Future plans

### Social-signal threat intelligence (X / Twitter investigator feed)

On-chain investigators — ZachXBT, Tanuki42, and the SEAL emergency response group — routinely flag addresses publicly on X before any formal OFAC designation or exchange delist. Sentry402 will ingest a curated feed of these posts and cross-reference flagged addresses against every dossier in real time.

**How it will work:**

TBC

**Scope and caveats:** Investigator flags are *not* legal designations. The signal will be labelled explicitly as "community-sourced intelligence, unverified by a regulatory authority" and will never independently push a verdict to `block`. It raises the score and surfaces the citation so a human compliance reviewer can make the call — consistent with Sentry402's principle that the tool augments, not replaces, human judgment.


## License

MIT 
