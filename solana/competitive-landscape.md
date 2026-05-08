# Solana Onchain Compliance Tool — Research & Competitive Landscape

_Date: 2026-05-08 | Frontier Hackathon closes 2026-05-11_
---

## Competitive Landscape

### Enterprise tier — expensive, not agent-native

| Player | Solana | Agent-native | Price signal |
|---|---|---|---|
| **Chainalysis** | Yes | No (dashboard + REST) | Enterprise contract |
| **Elliptic** | Yes | No | Enterprise contract |
| **TRM Labs** | Yes | Closest of the big players — markets "Agents and intelligence to fight crime" | Enterprise |
| **Scorechain** | Yes (full AML) | No (dashboard-first) | SMB-ish |

### Emerging / direct competitors

| Player | What it is | Gap |
|---|---|---|
| **ChainAware.ai** | Most direct competitor. MCP-integrated AI orchestrator running specialist sub-agents for OFAC/EU/UN sanctions, mixer/tumbler history, and darknet exposure. 14M+ wallets across 8 chains including Solana. Pay-per-use, free tier 1,000 tx/month. Explicitly markets to AI agent builders. | Requires a Web2 API key — agents can call it via MCP but cannot pay onchain. No x402. No citation trail. |
| **SolCert.xyz** | Solana-only OFAC SDN screener. Simple, focused on preventing CEX deposit freezes. | No DPRK heuristics, no behavioral signals, no agent SDK. |

### Nobody has built this yet

The DPRK IT worker angle is brand new. OFAC's **March 12, 2026** designation sanctioned 6 individuals and 2 entities, flagging **21 cryptocurrency addresses across ETH, TRON, and Bitcoin — not Solana**. The underlying IT worker clusters operate across chains. Chainalysis published research on the designations but no tool exposes DPRK cluster proximity as a callable API for onchain agents.

---

## Existing moat in this codebase (sentry402)

The hard parts are already built:

| What | Where | Why it matters |
|---|---|---|
| **DPRK cluster-field rule** | `lib/rule-pack.ts` (landed in commit `0c047a8`) | Proximity scoring to DPRK-linked clusters, not just direct SDN address match |
| **Citation-bound evidence invariant** | `lib/risk-engine.ts`, `lib/goldrush.ts` | Every Signal cites an Evidence id — FCA 2024 reproducibility requirement |
| **x402 payment gate** | `app/api/risk/paid/route.ts` | Agents pay per-call with a signed payment header; no Web2 API key needed |
| **Coverage advisory for Solana** | `lib/risk-engine.ts` | Dossier always discloses the Solana coverage gap explicitly |
| **Rule pack versioning + SHA256 stamp** | `lib/rule-pack.ts` | Every dossier carries an audit trail of the exact rule version that produced it |

---

## Proposed architecture for a Solana-native agent compliance tool

```
Onchain AI agent (ElizaOS / Olas / custom)
   → pre-send: calls /api/risk/paid?chain=solana-mainnet&wallet=<destination>
   → sends X-PAYMENT header (signed, per x402 spec)
   → receives RiskDossier { severity, signals[], evidence{} }
   → if severity >= HIGH → abort transfer(), log evidence in agent reasoning trace
   → if severity < HIGH → proceed
```

### Key differentiators vs. all competitors

1. **Onchain-payable** — agents pay with a wallet signature, not a Web2 API key. This is the only tool in the space with x402 support.
2. **Citation receipt** — the dossier the agent receives is fully auditable (rule_pack_sha256, evidence[], signal citations). The agent can embed this in its own reasoning log.
3. **DPRK cluster heuristics** — beyond direct SDN address match, proximity scoring to known IT worker clusters.
4. **Solana-native framing** — purpose-built for the pre-transfer hook pattern that Solana AI agents need.

---

## Engineering notes for Solana extension

### Current Solana state (verified against source)

In `lib/risk-engine.ts` (lines 173–201), when `chain === "solana-mainnet"`, the engine calls **only** `getTokenBalances` and passes `null` for every other data source:

```
approvalsRes  → null  (skipped)
txsRes        → null  (skipped)  ← blocks 6 rules
earliestRes   → null  (skipped)
deepCpRes     → null  (skipped)
erc20CpResults → []   (skipped)
```

Rules that fire today on Solana: `ofac_direct_match`, token balance stablecoin rules, `coverage_advisory`.  
Rules that are silently skipped: `fresh_wallet`, `high_velocity`, `sanctions_adjacency_hop1`, `stablecoin_dprk_cluster_proximity`, `stablecoin_issuer_frozen_match`, `stablecoin_velocity_typology`, `sanctions_indirect_exposure`.

### Fastest thing to build: add Helius for Solana tx history

The existing rules already consume `txsRes` and `earliestRes` — they produce `null` on Solana today, not because the rules don't apply but because the data source is missing. Wire in Helius and **6 rules activate without touching rule logic**.

**New file: `lib/helius.ts`**

Follow the same `Cited<T>` contract as `lib/goldrush.ts`. Two endpoints needed:

| Helius endpoint | Replaces |
|---|---|
| `GET /v0/addresses/{address}/transactions` | `getRecentTransactions` + `getDeepCounterpartySet` |
| First transaction timestamp from signatures | `getEarliestTransactionDate` |

Returns `Cited<WalletTransaction[]>` — same type shape as the GoldRush wrapper so `risk-engine.ts` changes are minimal.

**Change in `lib/risk-engine.ts`**

```ts
// Before (Solana path — both null):
isSolana ? Promise.resolve(null) : safe(() => getRecentTransactions(chain, wallet)),
isSolana ? Promise.resolve(null) : safe(() => getEarliestTransactionDate(chain, wallet)),

// After:
isSolana ? safe(() => getHeliusTxHistory(wallet)) : safe(() => getRecentTransactions(chain, wallet)),
isSolana ? safe(() => getHeliusEarliestTx(wallet)) : safe(() => getEarliestTransactionDate(chain, wallet)),
```

That's the entire risk-engine change. The rest propagates automatically.

**DPRK cluster on Solana**

`stablecoin_dprk_cluster_proximity` checks counterparties against `cluster === "SB0416_DPRK"` in `lib/sdn.ts`. The OFAC March 2026 designation addresses are on ETH/TRON/BTC — add any known Solana-side cluster addresses to `lib/sdn.ts` under the same cluster key. Zero rule-logic change needed.

**New env var**

```
HELIUS_API_KEY   # get free key at helius.dev (100k requests/month on free tier)
```

### x402 settlement — NOT a simple env var change

> **Important:** The existing x402 implementation (`app/api/risk/paid/route.ts`) is EVM-specific:
> - `PAY_TO_ADDRESS` is an `0x...` Ethereum address (line 49)
> - Settlement network hardcoded as `"base-sepolia"` (line 87)
> - Asset is ERC-20 USDC on Base Sepolia (line 95)
>
> The CLAUDE.md note "mainnet is a single env var change" refers to **Base Sepolia → Base mainnet**, not Base → Solana.
>
> **For the hackathon: keep x402 on Base.** The compliance check runs on any chain including Solana; only the payment settlement is on Base. This is already how the endpoint works — `chain=solana-mainnet` is a valid query param today, payment is always in USDC on Base Sepolia. This is acceptable for a demo and avoids a Solana x402 implementation (different address format, SPL USDC, different tooling).

### Minimal viable path (3 days to May 11)

| Day | Work | Unlocks |
|---|---|---|
| **Day 1** | Build `lib/helius.ts` with `getHeliusTxHistory()` + `getHeliusEarliestTx()`. Wire into `risk-engine.ts` for the Solana path. | 6 rules now fire on Solana: `fresh_wallet`, `high_velocity`, `sanctions_adjacency_hop1`, DPRK cluster, issuer-frozen, stablecoin velocity |
| **Day 2** | Add known Solana-side DPRK/SDN addresses to `lib/sdn.ts`. Build agent SDK wrapper (`solana/agent-sdk.ts`) — thin TS module that does `fetch → 402 → pay → retry` loop, usable by ElizaOS/Olas. | Richer Solana scoring; any Solana agent can call the compliance check in 5 lines |
| **Day 3** | Demo: ElizaOS plugin or standalone agent that calls the SDK before every `transfer()`, halts on HIGH/CRITICAL, embeds dossier in agent reasoning log. | Hackathon submission demo |

---

## Sources

- [ChainAware.ai — MiCA Compliance at 1% of Chainalysis cost](https://chainaware.ai/blog/mica-compliance-defi-screener-chainaware/)
- [ChainAware.ai — 12 Blockchain Capabilities for AI Agents (MCP)](https://chainaware.ai/blog/12-blockchain-capabilities-any-ai-agent-can-use/)
- [SolCert — OFAC-Compliant Solana Wallet Screening](https://solcert.xyz/compliance/ofac-solana-screening)
- [Chainalysis — OFAC Targets DPRK IT Workers Using Crypto (March 2026)](https://www.chainalysis.com/blog/ofac-targets-north-korean-it-workers-crypto-march-2026/)
- [OFAC Sanctions DPRK IT Worker Network — The Hacker News](https://thehackernews.com/2026/03/ofac-sanctions-dprk-it-worker-network.html)
- [Holland & Knight — AI and Cyber-Enabled Tools Changing Sanctions Compliance](https://www.hklaw.com/en/insights/publications/2026/04/ai-and-cyber-enabled-tools-are-changing)
- [Elliptic — 2026 Sanctions Enforcement Outlook](https://www.elliptic.co/blog/elliptics-2026-regulatory-and-policy-outlook-sanctions-enforcement-will-intensify)
- [Colosseum Codex — Frontier Hackathon, Copilot, Constellation MCP](https://blog.colosseum.com/frontier-hackathon-colosseum-copilot-constellation-mcp/)
- [Colosseum Frontier Hackathon](https://colosseum.com/frontier)
- [Scorechain — AML for Solana](https://www.scorechain.com/resources/crypto-glossary/aml-solana)
- [Chainalysis — OFAC Sanctions Tracker](https://www.chainalysis.com/blog/ofac-sanctions/)
