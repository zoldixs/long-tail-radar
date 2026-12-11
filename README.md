# Long Tail Radar — What survives on Solana, and what's rotating?

**Track:** Analytics, Data & Media · CoinGecko API × Superteam "Long Tail" Hackathon
**Built during the hackathon window, 1–15 Dec 2026** (this project was built 11 Dec 2026).

Solana launches thousands of pools. Most die quietly. Long Tail Radar samples real
CoinGecko onchain data to answer two questions with numbers instead of vibes:

1. **Survival Index** — how much of Solana's long tail is still alive, by pool age
   (<48h, 2–7d, 7–30d, >30d) and by DEX? A pool counts as *alive* if it still holds
   ≥ $1,000 reserve and traded ≥ $100 in 24h.
2. **Narrative Rotation** — where market cap sits across Solana-relevant categories
   (AI, DePIN, RWA, tokenized stocks, Solana meme, payments, gaming, DeFi…) and how
   it moved in 24h.

Plus a **tokenized-stocks-on-Solana panel** (xStocks pools: TSLAx, NVDAx, AAPLx, SPYx)
and an **auto-generated weekly note** — a shareable markdown data story written by the
dashboard from whatever dataset is loaded.

## Role of the CoinGecko API (endpoint per panel)

All endpoints below were verified with real requests on 11 Dec 2026.

| Panel | Endpoint(s) | Key needed |
|---|---|---|
| Survival Index (snapshot + live w/ key) | `GET pro-api.coingecko.com/api/v3/onchain/pools/megafilter?networks=solana&sort=pool_created_at_desc&pool_created_hour_min/max=…` (true age cohorts) | Yes (Analyst) |
| Survival Index (live keyless fallback) | `GET api.geckoterminal.com/api/v2/networks/solana/new_pools` · `/pools?sort=h24_volume_usd_desc` · `/trending_pools` · `/dexes/{dex}/pools` | No (keyless public) |
| Narrative Rotation | `GET api.coingecko.com/api/v3/coins/categories` (filtered to Solana-relevant categories) | No (public) |
| Tokenized Stocks | `GET api.geckoterminal.com/api/v2/search/pools?query={TSLAx\|NVDAx\|AAPLx\|SPYx}&network=solana` | No (keyless public) |
| Weekly Note | Generated client-side from the three panels above | — |
| Live + Analyst key | `pro-api.coingecko.com/api/v3/coins/categories` with `x-cg-pro-api-key`; megafilter cohorts as above | Yes |

Notes from verification (real requests, 11 Dec 2026, Analyst key):

- **Megafilter parameters that work:** `networks=solana`,
  `pool_created_hour_min` / `pool_created_hour_max` (pool age in hours — cohort
  boundaries landed exactly on the requested hour), `sort=pool_created_at_desc`,
  `sort=h24_volume_usd_desc`, `reserve_in_usd_min`, `h24_volume_usd_min`, and deep
  `page=` pagination (page 3600 verified).
- **Names that are silently ignored** (verified no effect): `pool_age_min/max`,
  `reserve_usd_min`, `volume_24h_usd_min`. `sort=pool_created_at_asc` returns no rows.
- Keyless GeckoTerminal pagination is **capped at page 10** (page 20 returns HTTP 401
  "exceeds the allowed max number for page (10)"). That cap is why the keyless live
  fallback sample is volume/activity-ranked — see Limitations.

## How it uses Solana

Every pool, DEX, reserve, volume and tokenized-stock figure in the dashboard is Solana
onchain data (`networks/solana/...` on the CoinGecko onchain API): pool creation times,
reserves, 24h volumes and DEX identity for Raydium, Orca, Meteora, PumpSwap, pump.fun
and others, plus xStocks tokenized-stock pools trading on Solana.

## Run it locally

No build step, no framework — vanilla HTML/CSS/JS + Python stdlib for the fetcher.

```bash
cd long-tail
python3 -m http.server 8765
# open http://127.0.0.1:8765
```

Refresh the bundled snapshot with fresh real data (respects rate limits, ~2 min):

```bash
python3 fetch_snapshot.py            # keyless snapshot (volume-ranked sample)
python3 fetch_snapshot_analyst.py    # Analyst megafilter true-cohort snapshot
                                     # (key via the custom CoinGecko connector helper,
                                     #  never written to disk or printed)
```

## Snapshot vs live — labeled honestly

- **SNAPSHOT mode (default):** the bundled `snapshot.json` is *real data fetched at
  build time*, and the UI badge shows its UTC timestamp. It exists so the demo always
  works without a key or rate-limit luck. It is never mock data dressed as live.
- **LIVE mode (keyless):** the browser calls the same public endpoints directly,
  sequentially with delays, and the badge switches to LIVE with the fetch time.
- **LIVE + Analyst key:** paste your key (stored only in your browser's localStorage,
  never committed, never sent anywhere except CoinGecko). Categories switch to the Pro
  API base; survival cohorts are sampled via megafilter true age cohorts, with keyless
  fallback (labeled) if megafilter fails.

## What the megafilter cohort snapshot found (11 Dec 2026 09:13 UTC, 468 pools)

True age cohorts change the story completely versus the first volume-ranked sample
(which said 38.3% of <48h pools alive and 87–93% for older buckets — survivorship
bias in action):

- **<48h: 27.5% alive** (33/120). Most new pools are born illiquid.
- **2–7d: 0.0% alive** (0/123). **7–30d: 5.6%** (6/108). **>30d: 7.7%** (9/117).
  In a cohort sample the long tail is almost entirely dead within a week; the
  survivors on volume-ranked leaderboards are the exception, not the rule.
- By DEX (cohort sample, n≥10): pump-fun 11.9% alive (36/302), PumpSwap 5.6%
  (6/108), Meteora DAMM v2 3.7% (1/27) — launchpad flow dominates pool creation,
  so it dominates the sample too.
- Sampled xStocks pools held **~$16.5M reserve** and traded **~$21.2M in 24h**
  (panel carried from the 09:06 UTC snapshot, labeled in the data) —
  tokenized stocks on Solana are real liquidity, not a demo.

## Limitations (honest)

- **Sampling:** the bundled snapshot is a systematic megafilter cohort sample —
  per age cohort, pages 1/50/150/300/600/1000/1500/2200/3000/3600 sorted by
  `pool_created_at_desc` (7–30d cohort ends near page ~1400; extra pages 1100–1400
  sampled), ~11 pools parsed per page through the connector's output cap, deduped
  by pool address. It is not volume-ranked, but it is still a sample, not a census;
  the UI shows `n` next to every percentage. The keyless live fallback remains
  volume/activity-ranked, so its rates are an upper bound — the UI labels which
  method produced the numbers on screen.
- **Categories/tokenized-stock panels** in the bundled snapshot were carried from
  the previous snapshot (09:06 UTC) with their original timestamp recorded in the
  data (`categories_as_of_utc`), not silently re-dated.
- **Category data is global**, not Solana-only, and 24h category changes can include
  CoinGecko reclassification — the UI and weekly note flag very large jumps.
- **Tokenized-stock totals** aggregate the pools returned by search per ticker (first
  page); they are a sampled floor, not an exhaustive total.
- Live mode from the browser depends on the public endpoints' CORS/rate limits; on
  failure the app keeps showing the labeled snapshot and reports the error.

## Files

- `index.html` / `style.css` / `app.js` — the dashboard (vanilla, no build step)
- `fetch_snapshot.py` — stdlib-only keyless snapshot fetcher with rate-limit delays
- `fetch_snapshot_analyst.py` — Analyst megafilter true-cohort snapshot fetcher
  (key via connector helper, never on disk)
- `snapshot.json` — bundled real-data snapshot (UTC-labeled in the UI)
- `screenshot.png` — dashboard screenshot

Not financial advice.
