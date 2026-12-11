#!/usr/bin/env python3
"""Refresh snapshot.json survival cohorts via CoinGecko Analyst megafilter.

API access goes ONLY through the custom CoinGecko connector helper, which
holds the Analyst key in the Secure Vault (never printed, never written here):
    python3 ~/workspace/custom-connectors/custom.coingecko/bin/coingecko.py get "<path>"

Verified megafilter parameters (real requests, 11 Dec 2026):
  networks=solana, sort=pool_created_at_desc, page=N (deep pagination works),
  pool_created_hour_min / pool_created_hour_max (pool age in hours),
  reserve_in_usd_min, h24_volume_usd_min.
Ignored/unknown names (verified no effect): pool_age_min/max, reserve_usd_min,
  volume_24h_usd_min. sort=pool_created_at_asc returns no rows.

Sampling: per age cohort, pages spread across the cohort window
(sort=pool_created_at_desc), ~11 pools parsed per page. The connector helper
truncates stdout at 20,000 chars, so each page's complete pool objects are
salvaged from the partial JSON; that is disclosed in snapshot sample_note.

Categories + tokenized-stock panels are carried over from the previous
snapshot with their original timestamp recorded (categories_as_of_utc /
tokenized_stocks_as_of_utc) instead of being silently re-dated.
"""
import json
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

HELPER = [
    "python3",
    str(Path.home() / "workspace/custom-connectors/custom.coingecko/bin/coingecko.py"),
    "get",
]
HERE = Path(__file__).resolve().parent
ALIVE_RESERVE_MIN = 1000.0
ALIVE_VOLUME_MIN = 100.0

COHORTS = {
    "<48h": "pool_created_hour_max=48",
    "2-7d": "pool_created_hour_min=48&pool_created_hour_max=168",
    "7-30d": "pool_created_hour_min=168&pool_created_hour_max=720",
    ">30d": "pool_created_hour_min=720",
}
PAGES = [1, 50, 150, 300, 600, 1000, 1500, 2200, 3000, 3600]
# The 7-30d cohort ends near page ~1400 (deeper pages return empty), so sample
# its older edge explicitly instead of wasting requests past the end.
EXTRA_PAGES = {"7-30d": [1100, 1200, 1300, 1400]}


def get_rows(path):
    r = subprocess.run(HELPER + [path], capture_output=True, text=True, timeout=90)
    s = r.stdout
    dec = json.JSONDecoder()
    rows = []
    i = s.find('"data": [')
    if i < 0:
        return rows
    pos = s.find("{", i)
    while pos >= 0:
        try:
            obj, end = dec.raw_decode(s[pos:])
        except Exception:
            break
        if obj.get("type") != "pool":
            break
        rows.append(obj)
        pos = s.find("{", pos + end)
    return rows


def trim(row):
    a = row.get("attributes", {})
    rel = row.get("relationships", {})
    tx = (a.get("transactions") or {}).get("h24") or {}
    f = lambda v: None if v is None else float(v)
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


def bucket(created_at, now):
    t = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    days = (now - t).total_seconds() / 86400
    if days < 2:
        return "<48h"
    if days < 7:
        return "2-7d"
    if days < 30:
        return "7-30d"
    return ">30d"


def main():
    now = datetime.now(timezone.utc)
    pools = {}
    sources = []
    for cohort, age in COHORTS.items():
        got = 0
        for page in PAGES + EXTRA_PAGES.get(cohort, []):
            path = (
                "onchain/pools/megafilter?networks=solana"
                f"&sort=pool_created_at_desc&page={page}&{age}"
            )
            rows = get_rows(path)
            kept = 0
            for row in rows:
                p = trim(row)
                if p["address"] and p["created_at"] and p["address"] not in pools:
                    pools[p["address"]] = p
                    kept += 1
            got += kept
            sources.append({"cohort": cohort, "page": page, "rows_parsed": len(rows), "rows_kept": kept})
            print(f"{cohort} page {page}: parsed {len(rows)}, kept {kept}")
            time.sleep(1.0)
        print(f"== {cohort}: {got} pools")

    pool_list = sorted(pools.values(), key=lambda p: p["created_at"], reverse=True)

    def alive(p):
        return (p["reserve_usd"] or 0) >= ALIVE_RESERVE_MIN and (p["volume_h24_usd"] or 0) >= ALIVE_VOLUME_MIN

    buckets = {b: {"n": 0, "alive": 0, "reserve_usd": 0.0, "volume_h24_usd": 0.0} for b in COHORTS}
    dex_map = {}
    for p in pool_list:
        b = bucket(p["created_at"], now)
        buckets[b]["n"] += 1
        buckets[b]["alive"] += 1 if alive(p) else 0
        buckets[b]["reserve_usd"] += p["reserve_usd"] or 0
        buckets[b]["volume_h24_usd"] += p["volume_h24_usd"] or 0
        d = dex_map.setdefault(p["dex"] or "unknown", {"dex": p["dex"] or "unknown", "n": 0, "alive": 0})
        d["n"] += 1
        d["alive"] += 1 if alive(p) else 0
    for b in buckets.values():
        b["alive_pct"] = round(100 * b["alive"] / b["n"], 1) if b["n"] else None
    dexes = sorted(
        [{**d, "alive_pct": round(100 * d["alive"] / d["n"], 1)} for d in dex_map.values() if d["n"] >= 10],
        key=lambda d: -d["n"],
    )

    old = json.loads((HERE / "snapshot.json").read_text())
    generated = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    snapshot = {
        "generated_at_utc": generated,
        "mode": "snapshot",
        "cohort_mode": "megafilter",
        "sample_note": (
            "Analyst megafilter true age cohorts: per cohort (pool_created_hour_min/max), "
            "pages " + "/".join(str(p) for p in PAGES) + " sorted by pool_created_at_desc, "
            "~11 pools parsed per page (connector output cap), deduped by pool address. "
            "Pages are spread across each cohort window, so this is a systematic sample of "
            "each cohort — not volume-ranked — but still a sample, not a census. "
            "Categories/tokenized-stock panels carried from the previous snapshot "
            f"({old['generated_at_utc']})."
        ),
        "alive_definition": {"reserve_min_usd": ALIVE_RESERVE_MIN, "volume_h24_min_usd": ALIVE_VOLUME_MIN},
        "sample_size": len(pool_list),
        "sources": sources,
        "stats": {"buckets": buckets, "dexes": dexes},
        "categories": old.get("categories", []),
        "categories_as_of_utc": old["generated_at_utc"],
        "tokenized_stocks": old.get("tokenized_stocks", {}),
        "tokenized_stocks_as_of_utc": old["generated_at_utc"],
        "pools": pool_list,
    }
    (HERE / "snapshot.json").write_text(json.dumps(snapshot))
    print(json.dumps({"generated_at_utc": generated, "sample_size": len(pool_list),
                      "buckets": buckets, "dexes": dexes}, indent=1))


if __name__ == "__main__":
    main()
