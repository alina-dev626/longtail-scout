# Longtail Scout ◎

**A Solana long-tail research agent.** It scans Solana DEX pools with CoinGecko
onchain data, scores every pool for opportunity quality vs. rug risk with a
fully explainable model, writes a plain-English agent brief, and — before you
trust any of it — verifies the token mint directly on Solana (mint/freeze
authority, supply, holder concentration) via read-only public RPC.

Built for the **Superteam × CoinGecko "Long Tail AI Agents"** hackathon
(December 2026).

![Longtail Scout desktop](docs/screenshot-desktop.png)

| Pool detail + score breakdown | Mobile |
|---|---|
| ![Drawer](docs/screenshot-drawer.png) | ![Mobile](docs/screenshot-mobile.png) |

## Live demo

**https://alina-dev626.github.io/longtail-scout/**

No key needed to look around: the app opens in **Demo Mode** with a bundled
snapshot of a real CoinGecko trending-pools response. Paste your own CoinGecko
API key (free Demo key works; Pro/Analyst unlocks the full onchain surface)
and every scan, chart and report goes live. Your key is stored only in your
browser's localStorage and sent only to CoinGecko.

## What it does

1. **Scan** — three CoinGecko onchain feeds for Solana: trending pools, new
   pools, and the megafilter (top 24h volume). Filter by liquidity floor,
   search by symbol/mint, sort by score/volume/liquidity/change/age.
2. **Score** — each pool gets a 0–100 *Scout score* from six explainable
   components (liquidity depth, volume turnover, trader breadth, buy
   pressure, momentum quality, pool maturity) minus explicit risk-flag
   penalties: thin liquidity, vertical moves, brand-new pools, sell-pressure
   dominance, extreme turnover, FDV resting on a puddle of liquidity.
   No black box — the drawer shows every component.
3. **Brief** — an agent-style summary of the scan: strongest structure,
   how many pools carry high-severity flags, aggregate volume vs. liquidity.
4. **Verify on Solana** — one click queries Solana mainnet (public RPC,
   read-only, no wallet): token program (SPL vs Token-2022), supply,
   decimals, whether mint authority and freeze authority are revoked, and
   the largest token account's share of supply.
5. **Report & watchlist** — export a Markdown research report per pool
   (copy or download), star pools into a persistent watchlist.

## How CoinGecko API is used

CoinGecko data is the product core — every number on screen comes from it:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | Trending scan |
| `GET /onchain/networks/solana/new_pools` | New-pool scan (rug-risk window) |
| `GET /onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc` | Top-volume scan |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?limit=24` | 24h price chart in the drawer |

Pool attributes used: reserve (liquidity), FDV/market cap, multi-window price
change (5m/1h/6h/24h), multi-window volume, 24h transactions (buys/sells/
buyers/sellers/unique traders), pool creation time, DEX and base-token mint.
Both key types are supported: Pro/Analyst (`pro-api.coingecko.com`,
`x-cg-pro-api-key`) and free Demo (`api.coingecko.com`, `x-cg-demo-api-key`).
Rate-limit (429), bad-key (401/403) and timeout states are handled with
explicit UI messages; Demo Mode keeps the app explorable with no key at all.

**Data by CoinGecko API** — attribution is shown in the header, status line,
chart caption, report footer and page footer.

## How Solana is used

Solana is the verification layer that market data alone can't provide.
For any pool, the app reads the base-token mint directly from Solana mainnet
via the public JSON-RPC endpoint (`https://api.mainnet-beta.solana.com`):

- `getAccountInfo` (jsonParsed) — token program owner (SPL Token vs
  Token-2022), decimals, **mint authority** and **freeze authority**
  (active = supply can be inflated / accounts can be frozen — flagged
  prominently; revoked = shown as a green badge).
- `getTokenSupply` — live supply cross-checked against CoinGecko FDV.
- `getTokenLargestAccounts` — largest holder concentration (gracefully
  degraded when the public RPC rate-limits this call).

Read-only by design: no wallet connection, no signing, no transactions,
no funds at risk. A Solscan link is provided for independent checking.

## Setup

Static site — no build step, no dependencies.

```bash
git clone https://github.com/alina-dev626/longtail-scout.git
cd longtail-scout
python3 -m http.server 8000
# open http://127.0.0.1:8000
```

Then either explore Demo Mode, or paste a CoinGecko API key in the header
(free Demo key: https://www.coingecko.com/en/api). See `.env.example` for
the optional environment variable used by the live test suite — the app
itself never reads a key from the repo.

## Tests

```bash
node tests/run-tests.mjs                       # 30 offline checks
CG_API_KEY=<your key> node tests/run-tests.mjs # + 5 live CoinGecko/Solana checks
node tests/browser-test.cjs                    # 16 real-browser checks (needs a local server + Chromium)
```

The scoring logic lives in `logic.js` (DOM-free, unit-tested in Node);
`app.js` is the UI/data layer; `sample-data.js` is the Demo Mode snapshot.

## Honest limitations

- Scores are a transparent heuristic over market structure, not a prediction.
  A high score means "structurally sturdy for a long-tail pool", not "safe".
- Public Solana RPC rate-limits `getTokenLargestAccounts`; concentration
  may occasionally be unavailable (the UI says so instead of guessing).
- Demo Mode data is a fixed snapshot and is labelled as such everywhere.

## Disclaimer

Research aid only — not financial advice. Long-tail tokens can go to zero.
Always verify the mint yourself before any decision.

## License

MIT
