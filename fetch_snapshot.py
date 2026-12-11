#!/usr/bin/env python3
"""Long Tail Radar — snapshot fetcher (Python stdlib only).

Fetches REAL data from keyless public endpoints and writes snapshot.json
next to this script. The dashboard ships with this snapshot so the demo
always works without an API key or rate-limit luck. The UI labels the
snapshot date/time honestly; live mode is separate.

Endpoints (verified live 11 Dec 2026):
  GeckoTerminal keyless (CoinGecko onchain, public):
    GET https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=N
    GET https://api.geckoterminal.com/api/v2/networks/solana/pools?sort=h24_volume_usd_desc&page=N
    GET https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=N
    GET https://api.geckoterminal.com/api/v2/networks/solana/dexes/{dex}/pools?page=N
    GET https://api.geckoterminal.com/api/v2/search/pools?query={q}&network=solana
    (keyless pagination is capped at page 10 — verified: page 20 returns 401)
  CoinGecko public:
    GET https://api.coingecko.com/api/v3/coins/categories

Rate limits are respected with a delay between requests and one retry
after a longer wait on HTTP 429.
"""
import json
import os
import time
import urllib.request
import urllib.error
from datetime import datetime, timezone

GT = "https://api.geckoterminal.com/api/v2"
CG = "https://api.coingecko.com/api/v3"
DELAY = 2.4  # seconds between requests (keyless rate limit ~30/min)
HERE = os.path.dirname(os.path.abspath(__file__))

CATEGORY_IDS = [
    "artificial-intelligence",
    "depin",
    "real-world-assets-rwa",
    "tokenized-stock",
    "xstocks-ecosystem",
    "solana-meme-coins",
    "meme-token",
    "payment-solutions",
    "gaming",
    "decentralized-finance-defi",
]
STOCK_QUERIES = ["TSLAx", "NVDAx", "AAPLx", "SPYx"]
DEXES = ["raydium", "orca", "meteora", "pumpswap"]

# Survival definition (also shown in the UI):
ALIVE_RESERVE_MIN = 1000.0   # USD reserve still in the pool
ALIVE_VOLUME_MIN = 100.0     # USD traded in the last 24h


def fetch_json(url):
    req = urllib.request.Request(url, headers={
        "Accept": "application/json",
        "User-Agent": "long-tail-radar/1.0 (hackathon snapshot fetcher)",
    })
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt == 0:
                print(f"  429 rate-limited, waiting 25s: {url}")
                time.sleep(25)
                continue
            print(f"  HTTP {e.code}: {url}")
            return None
        except Exception as e:  # network hiccup etc.
            print(f"  error {e}: {url}")
            return None
    return None


def get(url):
    time.sleep(DELAY)
    print(f"GET {url}")
    return fetch_json(url)


def trim_pool(row):
    a = row.get("attributes", {})
    rel = row.get("relationships", {})
    tx = (a.get("transactions") or {}).get("h24") or {}
    def f(v):
        try:
            return float(v) if v is not None else None
        except (TypeError, ValueError):
            return None
    return {
        "address": a.get("address"),
        "name": a.get("name"),
        "dex": ((rel.get("dex") or {}).get("data") or {}).get("id"),
        "created_at": a.get("pool_created_at"),
        "reserve_usd": f(a.get("reserve_in_usd")),
        "volume_h24_usd": f((a.get("volume_usd") or {}).get("h24")),
        "fdv_usd": f(a.get("fdv_usd")),
        "tx_h24": (tx.get("buys") or 0) + (tx.get("sells") or 0),
    }


def collect_pools():
    pools = {}
    sources = []
    plan = (
        [f"{GT}/networks/solana/new_pools?page={p}" for p in range(1, 6)]
        + [f"{GT}/networks/solana/pools?sort=h24_volume_usd_desc&page={p}" for p in range(1, 11)]
        + [f"{GT}/networks/solana/trending_pools?page={p}" for p in range(1, 3)]
        + [f"{GT}/networks/solana/dexes/{d}/pools?page={p}" for d in DEXES for p in range(1, 4)]
    )
    for url in plan:
        data = get(url)
        rows = (data or {}).get("data") or []
        sources.append({"url": url, "rows": len(rows)})
        for row in rows:
            p = trim_pool(row)
            if p["address"] and p["created_at"]:
                pools[p["address"]] = p
    return list(pools.values()), sources


def age_bucket(created_at, now):
    try:
        created = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    age_days = (now - created).total_seconds() / 86400
    if age_days < 2:
        return "<48h"
    if age_days < 7:
        return "2-7d"
    if age_days < 30:
        return "7-30d"
    return ">30d"


def is_alive(p):
    return (p["reserve_usd"] or 0) >= ALIVE_RESERVE_MIN and (p["volume_h24_usd"] or 0) >= ALIVE_VOLUME_MIN


def compute_stats(pools, now):
    buckets = {}
    for label in ["<48h", "2-7d", "7-30d", ">30d"]:
        buckets[label] = {"n": 0, "alive": 0, "reserve_usd": 0.0, "volume_h24_usd": 0.0}
    dexes = {}
    for p in pools:
        b = age_bucket(p["created_at"], now)
        if b:
            buckets[b]["n"] += 1
            buckets[b]["alive"] += 1 if is_alive(p) else 0
            buckets[b]["reserve_usd"] += p["reserve_usd"] or 0
            buckets[b]["volume_h24_usd"] += p["volume_h24_usd"] or 0
        d = dexes.setdefault(p["dex"] or "unknown", {"n": 0, "alive": 0})
        d["n"] += 1
        d["alive"] += 1 if is_alive(p) else 0
    for b in buckets.values():
        b["alive_pct"] = round(100 * b["alive"] / b["n"], 1) if b["n"] else None
    dex_rows = [
        {"dex": k, "n": v["n"], "alive": v["alive"],
         "alive_pct": round(100 * v["alive"] / v["n"], 1) if v["n"] else None}
        for k, v in dexes.items() if v["n"] >= 10
    ]
    dex_rows.sort(key=lambda r: -r["n"])
    return {"buckets": buckets, "dexes": dex_rows}


def collect_categories():
    data = get(f"{CG}/coins/categories")
    out = []
    for c in data or []:
        if c.get("id") in CATEGORY_IDS and c.get("market_cap"):
            out.append({
                "id": c["id"],
                "name": c["name"],
                "market_cap_usd": c["market_cap"],
                "market_cap_change_24h_pct": c.get("market_cap_change_24h"),
                "volume_24h_usd": c.get("volume_24h"),
            })
    total = sum(c["market_cap_usd"] for c in out) or 1
    for c in out:
        c["share_pct"] = round(100 * c["market_cap_usd"] / total, 2)
    out.sort(key=lambda c: -c["market_cap_usd"])
    return out


def collect_stocks():
    tickers = []
    seen = {}
    for q in STOCK_QUERIES:
        data = get(f"{GT}/search/pools?query={q}&network=solana&page=1")
        rows = [trim_pool(r) for r in (data or {}).get("data") or []]
        rows = [r for r in rows if r["name"] and q.lower() in r["name"].lower()]
        rows.sort(key=lambda r: -(r["reserve_usd"] or 0))
        for r in rows:
            if r["address"]:
                seen[r["address"]] = r
        tickers.append({
            "ticker": q,
            "pools_found": len(rows),
            "reserve_usd": round(sum(r["reserve_usd"] or 0 for r in rows), 2),
            "volume_h24_usd": round(sum(r["volume_h24_usd"] or 0 for r in rows), 2),
            "top_pool": rows[0]["name"] if rows else None,
        })
    return {
        "tickers": tickers,
        "unique_pools": len(seen),
        "total_reserve_usd": round(sum(r["reserve_usd"] or 0 for r in seen.values()), 2),
        "total_volume_h24_usd": round(sum(r["volume_h24_usd"] or 0 for r in seen.values()), 2),
    }


def main():
    now = datetime.now(timezone.utc)
    pools, sources = collect_pools()
    categories = collect_categories()
    stocks = collect_stocks()
    snapshot = {
        "generated_at_utc": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mode": "snapshot",
        "sample_note": (
            "Keyless sample: newest pools + top-volume pools + trending + per-DEX pools "
            "(pagination capped at page 10 without an API key). Volume/activity-ranked, "
            "so survival rates are an upper bound, not a full-cohort census. "
            "With a CoinGecko Analyst key the app can query true age cohorts via megafilter."
        ),
        "alive_definition": {
            "reserve_min_usd": ALIVE_RESERVE_MIN,
            "volume_h24_min_usd": ALIVE_VOLUME_MIN,
        },
        "sample_size": len(pools),
        "sources": sources,
        "stats": compute_stats(pools, now),
        "categories": categories,
        "tokenized_stocks": stocks,
        "pools": pools,
    }
    out = os.path.join(HERE, "snapshot.json")
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(snapshot, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"\nWrote {out}")
    print(f"sample={len(pools)} pools, categories={len(categories)}, "
          f"stock pools={stocks['unique_pools']}")
    for label, b in snapshot["stats"]["buckets"].items():
        print(f"  {label}: n={b['n']} alive={b['alive']} ({b['alive_pct']}%)")


if __name__ == "__main__":
    main()
