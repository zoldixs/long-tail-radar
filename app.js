"use strict";
/* Long Tail Radar — vanilla JS, no build step.
   Data modes:
   - SNAPSHOT: bundled snapshot.json (real fetched data, UTC-labeled).
   - LIVE (keyless): GeckoTerminal-compatible public endpoints + CoinGecko public categories.
   - LIVE (Analyst key): Pro API base for categories + true age cohorts via megafilter
     (pool_created_hour_min/max, verified 11 Dec 2026), falling back to keyless
     pool sampling if megafilter is unavailable.
   The API key is kept in localStorage only and never sent anywhere except CoinGecko. */

const GT = "https://api.geckoterminal.com/api/v2";
const CG_PUBLIC = "https://api.coingecko.com/api/v3";
const CG_PRO = "https://pro-api.coingecko.com/api/v3";
const ALIVE_RESERVE_MIN = 1000;
const ALIVE_VOLUME_MIN = 100;
const CATEGORY_IDS = [
  "artificial-intelligence", "depin", "real-world-assets-rwa", "tokenized-stock",
  "xstocks-ecosystem", "solana-meme-coins", "meme-token", "payment-solutions",
  "gaming", "decentralized-finance-defi",
];
const STOCK_QUERIES = ["TSLAx", "NVDAx", "AAPLx", "SPYx"];
const DEXES = ["raydium", "orca", "meteora", "pumpswap"];
const BUCKETS = ["<48h", "2-7d", "7-30d", ">30d"];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtUsd = (v) => {
  if (v == null || !isFinite(v)) return "—";
  if (Math.abs(v) >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (Math.abs(v) >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
  if (Math.abs(v) >= 1e3) return "$" + (v / 1e3).toFixed(1) + "k";
  return "$" + v.toFixed(0);
};
const fmtPct = (v) => (v == null || !isFinite(v) ? "—" : v.toFixed(1) + "%");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ageBucket(createdAt, now) {
  const t = Date.parse(createdAt);
  if (!isFinite(t)) return null;
  const days = (now - t) / 86400000;
  if (days < 2) return "<48h";
  if (days < 7) return "2-7d";
  if (days < 30) return "7-30d";
  return ">30d";
}
const isAlive = (p) =>
  (p.reserve_usd || 0) >= ALIVE_RESERVE_MIN && (p.volume_h24_usd || 0) >= ALIVE_VOLUME_MIN;

function computeStats(pools, now) {
  const buckets = {};
  for (const b of BUCKETS) buckets[b] = { n: 0, alive: 0, reserve_usd: 0, volume_h24_usd: 0 };
  const dexMap = new Map();
  for (const p of pools) {
    const b = ageBucket(p.created_at, now);
    if (b) {
      buckets[b].n += 1;
      buckets[b].alive += isAlive(p) ? 1 : 0;
      buckets[b].reserve_usd += p.reserve_usd || 0;
      buckets[b].volume_h24_usd += p.volume_h24_usd || 0;
    }
    const d = dexMap.get(p.dex || "unknown") || { dex: p.dex || "unknown", n: 0, alive: 0 };
    d.n += 1; d.alive += isAlive(p) ? 1 : 0;
    dexMap.set(d.dex, d);
  }
  for (const b of Object.values(buckets)) b.alive_pct = b.n ? (100 * b.alive) / b.n : null;
  const dexes = [...dexMap.values()]
    .filter((d) => d.n >= 10)
    .map((d) => ({ ...d, alive_pct: d.n ? (100 * d.alive) / d.n : null }))
    .sort((a, b) => b.n - a.n);
  return { buckets, dexes };
}

function barRow(label, pct, valueText, extraHtml = "") {
  const w = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const low = pct != null && pct < 50 ? " low" : "";
  return `<div class="bar-row">
    <div class="label">${esc(label)}${extraHtml}</div>
    <div class="bar-track"><div class="bar-fill${low}" style="width:${w.toFixed(1)}%"></div></div>
    <div class="bar-val">${esc(valueText)}</div>
  </div>`;
}

function renderKpis(data, stats) {
  const young = stats.buckets["<48h"];
  const cats = data.categories || [];
  const top = cats[0];
  const stocks = data.tokenized_stocks || {};
  const cards = [
    { v: String(data.sample_size ?? (data.pools || []).length), k: "Solana pools sampled (deduped)" },
    { v: fmtPct(young.alive_pct), k: `of pools <48h old are alive (n=${young.n})` },
    { v: fmtUsd(stocks.total_reserve_usd), k: "reserve in sampled tokenized-stock pools on Solana" },
    { v: top ? fmtPct(top.share_pct) : "—", k: top ? `of tracked narrative mcap sits in ${top.name}` : "narrative share" },
  ];
  $("kpis").innerHTML = cards
    .map((c) => `<div class="kpi"><div class="v">${esc(c.v)}</div><div class="k">${esc(c.k)}</div></div>`)
    .join("");
}

function renderSurvival(stats) {
  $("chart-buckets").innerHTML = BUCKETS.map((b) => {
    const s = stats.buckets[b];
    return barRow(b, s.alive_pct, `${fmtPct(s.alive_pct)} · n=${s.n}`);
  }).join("");
  $("chart-dexes").innerHTML = stats.dexes.length
    ? stats.dexes.map((d) => barRow(d.dex, d.alive_pct, `${fmtPct(d.alive_pct)} · n=${d.n}`)).join("")
    : "<p class='caveat'>No DEX reached n≥10 in this sample.</p>";
}

function renderCategories(categories) {
  if (!categories || !categories.length) {
    $("chart-categories").innerHTML = "<p class='caveat'>Category data unavailable in this dataset.</p>";
    return;
  }
  const maxShare = Math.max(...categories.map((c) => c.share_pct || 0), 1);
  $("chart-categories").innerHTML = categories.map((c) => {
    const chg = c.market_cap_change_24h_pct;
    const chip = chg == null ? "" :
      `<span class="chip ${chg >= 0 ? "up" : "down"}">${chg >= 0 ? "+" : ""}${chg.toFixed(1)}% 24h</span>`;
    const widthPct = (100 * (c.share_pct || 0)) / maxShare;
    return `<div class="bar-row">
      <div class="label">${esc(c.name)}${chip}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${widthPct.toFixed(1)}%"></div></div>
      <div class="bar-val">${fmtUsd(c.market_cap_usd)} · ${fmtPct(c.share_pct)}</div>
    </div>`;
  }).join("");
}

function renderStocks(stocks) {
  if (!stocks || !stocks.tickers || !stocks.tickers.length) {
    $("stocks-table").innerHTML = "<p class='caveat'>Tokenized-stock pool data unavailable in this dataset.</p>";
    return;
  }
  const rows = stocks.tickers.map((t) => `<tr>
      <td><strong>${esc(t.ticker)}</strong></td>
      <td>${t.pools_found}</td>
      <td>${fmtUsd(t.reserve_usd)}</td>
      <td>${fmtUsd(t.volume_h24_usd)}</td>
      <td>${esc(t.top_pool || "—")}</td>
    </tr>`).join("");
  $("stocks-table").innerHTML = `<table>
    <thead><tr><th>Ticker</th><th>Pools found</th><th>Reserve</th><th>Volume 24h</th><th>Top pool</th></tr></thead>
    <tbody>${rows}
      <tr><td><strong>Total (unique pools: ${stocks.unique_pools})</strong></td><td></td>
      <td><strong>${fmtUsd(stocks.total_reserve_usd)}</strong></td>
      <td><strong>${fmtUsd(stocks.total_volume_h24_usd)}</strong></td><td></td></tr>
    </tbody></table>`;
}

function weeklyNote(data, stats, modeLabel) {
  const b = stats.buckets;
  const cats = data.categories || [];
  const sortedByChange = [...cats]
    .filter((c) => c.market_cap_change_24h_pct != null)
    .sort((a, c) => c.market_cap_change_24h_pct - a.market_cap_change_24h_pct);
  const riser = sortedByChange[0];
  const faller = sortedByChange[sortedByChange.length - 1];
  const stocks = data.tokenized_stocks || {};
  const bestDex = [...stats.dexes].sort((a, c) => (c.alive_pct || 0) - (a.alive_pct || 0))[0];
  const worstDex = [...stats.dexes].sort((a, c) => (a.alive_pct || 0) - (c.alive_pct || 0))[0];
  const date = (data.generated_at_utc || new Date().toISOString()).slice(0, 10);
  const cohort = data.cohort_mode === "megafilter";
  const methodLine = cohort
    ? `True age cohorts via CoinGecko megafilter (pool_created_hour_min/max), pages spread ` +
      `across each cohort window — a systematic sample, not volume-ranked, and not a census.*`
    : `Sampling is volume/activity-ranked, so survival rates are an upper bound, not a census.*`;
  const lines = [
    `# Long Tail Radar — weekly note (${date})`,
    ``,
    `*${modeLabel}. Sample: ${data.sample_size ?? (data.pools || []).length} Solana pools. ` +
      `Alive = ≥$1,000 reserve and ≥$100 traded in 24h. ${methodLine}`,
    ``,
    `## What survives`,
    ``,
    `- Pools younger than 48h: **${fmtPct(b["<48h"].alive_pct)} alive** (${b["<48h"].alive}/${b["<48h"].n}). ` +
      `Most new pools are born illiquid — the long tail dies at birth more than it dies of old age.`,
    cohort
      ? `- It gets worse, not better: 2–7d pools **${fmtPct(b["2-7d"].alive_pct)} alive** ` +
        `(${b["2-7d"].alive}/${b["2-7d"].n}), 7–30d **${fmtPct(b["7-30d"].alive_pct)}** ` +
        `(${b["7-30d"].alive}/${b["7-30d"].n}), >30d **${fmtPct(b[">30d"].alive_pct)}** ` +
        `(${b[">30d"].alive}/${b[">30d"].n}). In a true cohort sample the long tail is ` +
        `almost entirely dead within a week; the survivors you see on volume-ranked ` +
        `leaderboards are the exception, not the rule.`
      : `- 7–30d pools: **${fmtPct(b["7-30d"].alive_pct)} alive** (${b["7-30d"].alive}/${b["7-30d"].n}); ` +
        `>30d pools: **${fmtPct(b[">30d"].alive_pct)} alive** (${b[">30d"].alive}/${b[">30d"].n}). ` +
        `Surviving the first week is the hard part; after that, sampled pools mostly persist.`,
  ];
  if (bestDex && worstDex && bestDex.dex !== worstDex.dex) {
    lines.push(
      `- By DEX, sampled survival runs from **${fmtPct(worstDex.alive_pct)} on ${worstDex.dex}** ` +
      `(n=${worstDex.n}) to **${fmtPct(bestDex.alive_pct)} on ${bestDex.dex}** (n=${bestDex.n}). ` +
      (cohort
        ? `Launchpad flow dominates pool creation, so it dominates the cohort sample too.`
        : `Launchpad-born pools churn far faster than blue-chip DEX pools.`));
  }
  lines.push(``, `## What's rotating`, ``);
  if (cats[0]) {
    lines.push(`- Largest tracked narrative: **${cats[0].name}** at ${fmtUsd(cats[0].market_cap_usd)} ` +
      `(${fmtPct(cats[0].share_pct)} of the tracked set).`);
  }
  if (riser && faller && riser.id !== faller.id) {
    lines.push(`- 24h movers: **${riser.name} ${riser.market_cap_change_24h_pct >= 0 ? "+" : ""}` +
      `${riser.market_cap_change_24h_pct.toFixed(1)}%** vs **${faller.name} ` +
      `${faller.market_cap_change_24h_pct.toFixed(1)}%**. Very large category jumps can reflect ` +
      `CoinGecko reclassification — check before calling it rotation.`);
  }
  const solMeme = cats.find((c) => c.id === "solana-meme-coins");
  const tokStock = cats.find((c) => c.id === "tokenized-stock");
  if (solMeme && tokStock) {
    lines.push(`- Solana Meme sits at ${fmtUsd(solMeme.market_cap_usd)} while Tokenized Stocks ` +
      `globally are ${fmtUsd(tokStock.market_cap_usd)} — the casino still outweighs the stock ` +
      `exchange, but the stock side is the one compounding quietly.`);
  }
  lines.push(``, `## Tokenized stocks on Solana`, ``);
  lines.push(`- Sampled xStocks pools (TSLAx/NVDAx/AAPLx/SPYx): **${fmtUsd(stocks.total_reserve_usd)} ` +
    `reserve** across ${stocks.unique_pools ?? "—"} unique pools, ` +
    `**${fmtUsd(stocks.total_volume_h24_usd)} traded in 24h**. Real liquidity, not a demo.`);
  lines.push(``, `---`, `Data: CoinGecko API (onchain pools + categories). Not financial advice.`);
  return lines.join("\n");
}

function render(data, modeLabel) {
  const now = Date.parse(data.generated_at_utc) || Date.now();
  const stats = computeStats(data.pools || [], now);
  renderKpis(data, stats);
  renderSurvival(stats);
  renderCategories(data.categories);
  renderStocks(data.tokenized_stocks);
  $("weekly-note").textContent = weeklyNote(data, stats, modeLabel);
  $("survival-caveat").textContent = data.sample_note ||
    "Sampled pools are volume/activity-ranked; survival rates are an upper bound, not a full-cohort census.";
}

/* ---------- live fetching ---------- */

function trimPool(row) {
  const a = row.attributes || {};
  const rel = row.relationships || {};
  const tx = (a.transactions || {}).h24 || {};
  const f = (v) => (v == null ? null : Number(v));
  return {
    address: a.address,
    name: a.name,
    dex: ((rel.dex || {}).data || {}).id,
    created_at: a.pool_created_at,
    reserve_usd: f(a.reserve_in_usd),
    volume_h24_usd: f((a.volume_usd || {}).h24),
    fdv_usd: f(a.fdv_usd),
    tx_h24: (tx.buys || 0) + (tx.sells || 0),
  };
}

async function fetchJson(url, headers = {}) {
  const resp = await fetch(url, { headers: { Accept: "application/json", ...headers } });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url.split("?")[0]}`);
  return resp.json();
}

async function collectLivePools(onProgress) {
  const plan = [
    ...[1, 2, 3].map((p) => `${GT}/networks/solana/new_pools?page=${p}`),
    ...[1, 2, 3, 4, 5].map((p) => `${GT}/networks/solana/pools?sort=h24_volume_usd_desc&page=${p}`),
    `${GT}/networks/solana/trending_pools?page=1`,
    ...DEXES.flatMap((d) => [1, 2].map((p) => `${GT}/networks/solana/dexes/${d}/pools?page=${p}`)),
  ];
  const pools = new Map();
  for (let i = 0; i < plan.length; i++) {
    onProgress(`Fetching pools ${i + 1}/${plan.length}…`);
    try {
      const data = await fetchJson(plan[i]);
      for (const row of data.data || []) {
        const p = trimPool(row);
        if (p.address && p.created_at) pools.set(p.address, p);
      }
    } catch (e) {
      console.warn(e);
    }
    await sleep(1100);
  }
  return [...pools.values()];
}

async function collectCategories(apiKey) {
  const url = apiKey ? `${CG_PRO}/coins/categories` : `${CG_PUBLIC}/coins/categories`;
  const headers = apiKey ? { "x-cg-pro-api-key": apiKey } : {};
  const data = await fetchJson(url, headers);
  const out = (data || [])
    .filter((c) => CATEGORY_IDS.includes(c.id) && c.market_cap)
    .map((c) => ({
      id: c.id, name: c.name, market_cap_usd: c.market_cap,
      market_cap_change_24h_pct: c.market_cap_change_24h, volume_24h_usd: c.volume_24h,
    }));
  const total = out.reduce((s, c) => s + c.market_cap_usd, 0) || 1;
  for (const c of out) c.share_pct = (100 * c.market_cap_usd) / total;
  return out.sort((a, b) => b.market_cap_usd - a.market_cap_usd);
}

async function collectStocks(onProgress) {
  const tickers = [];
  const seen = new Map();
  for (const q of STOCK_QUERIES) {
    onProgress(`Fetching ${q} pools…`);
    try {
      const data = await fetchJson(`${GT}/search/pools?query=${q}&network=solana&page=1`);
      const rows = (data.data || []).map(trimPool)
        .filter((r) => r.name && r.name.toLowerCase().includes(q.toLowerCase()))
        .sort((a, b) => (b.reserve_usd || 0) - (a.reserve_usd || 0));
      for (const r of rows) if (r.address) seen.set(r.address, r);
      tickers.push({
        ticker: q, pools_found: rows.length,
        reserve_usd: rows.reduce((s, r) => s + (r.reserve_usd || 0), 0),
        volume_h24_usd: rows.reduce((s, r) => s + (r.volume_h24_usd || 0), 0),
        top_pool: rows[0] ? rows[0].name : null,
      });
    } catch (e) {
      console.warn(e);
      tickers.push({ ticker: q, pools_found: 0, reserve_usd: 0, volume_h24_usd: 0, top_pool: null });
    }
    await sleep(1100);
  }
  const uniq = [...seen.values()];
  return {
    tickers, unique_pools: uniq.length,
    total_reserve_usd: uniq.reduce((s, r) => s + (r.reserve_usd || 0), 0),
    total_volume_h24_usd: uniq.reduce((s, r) => s + (r.volume_h24_usd || 0), 0),
  };
}

/* True age cohorts via CoinGecko megafilter (Analyst key, verified 11 Dec 2026
   with real requests): pool_created_hour_min/max filter pool age in hours,
   sort=pool_created_at_desc + deep pagination spread the sample across each
   cohort window. Any failure falls back to keyless sampling and says so. */
const COHORT_QUERIES = [
  "pool_created_hour_max=48",
  "pool_created_hour_min=48&pool_created_hour_max=168",
  "pool_created_hour_min=168&pool_created_hour_max=720",
  "pool_created_hour_min=720",
];
const COHORT_PAGES = [1, 100, 500, 1500];

async function collectMegafilterPools(apiKey, onProgress) {
  const pools = new Map();
  let step = 0;
  const total = COHORT_QUERIES.length * COHORT_PAGES.length;
  for (const age of COHORT_QUERIES) {
    for (const page of COHORT_PAGES) {
      step += 1;
      onProgress(`Fetching megafilter cohorts ${step}/${total}…`);
      const url = `${CG_PRO}/onchain/pools/megafilter?networks=solana` +
        `&sort=pool_created_at_desc&page=${page}&${age}`;
      const data = await fetchJson(url, { "x-cg-pro-api-key": apiKey });
      for (const row of data.data || []) {
        const p = trimPool(row);
        if (p.address && p.created_at) pools.set(p.address, p);
      }
      await sleep(350);
    }
  }
  const rows = [...pools.values()];
  if (!rows.length) throw new Error("megafilter returned no pools");
  return rows;
}

async function loadLive(apiKey) {
  const status = $("status");
  const onProgress = (msg) => { status.textContent = msg; };
  $("btn-live").disabled = true;
  $("btn-key").disabled = true;
  try {
    let pools = null;
    let cohortMode = "keyless";
    let cohortNote = "Keyless sample: newest + top-volume + trending + per-DEX pools " +
      "(pagination capped at page 10 without a key). Volume/activity-ranked, so survival " +
      "rates are an upper bound, not a full-cohort census.";
    if (apiKey) {
      try {
        pools = await collectMegafilterPools(apiKey, onProgress);
        cohortMode = "megafilter";
        cohortNote = "Analyst megafilter true age cohorts (pool_created_hour_min/max), " +
          "pages 1/100/500/1500 per cohort sorted by pool_created_at_desc — a systematic " +
          "sample of each cohort, not volume-ranked, and not a census.";
      } catch (e) {
        console.warn("megafilter unavailable, falling back:", e);
        onProgress("Megafilter unavailable — falling back to keyless sampling…");
        pools = null;
      }
    }
    if (!pools) pools = await collectLivePools(onProgress);
    onProgress("Fetching categories…");
    let categories = [];
    try { categories = await collectCategories(apiKey); }
    catch (e) { console.warn(e); onProgress("Categories failed (rate limit?) — continuing without them…"); }
    const stocks = await collectStocks(onProgress);
    const nowIso = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    const data = {
      generated_at_utc: nowIso, mode: "live", cohort_mode: cohortMode,
      sample_size: pools.length,
      sample_note: cohortNote, pools, categories, tokenized_stocks: stocks,
    };
    render(data, `Live data fetched ${nowIso} UTC`);
    $("mode-badge").textContent = "LIVE";
    $("mode-badge").className = "badge badge-live";
    $("mode-detail").textContent =
      `Live fetch ${nowIso} UTC · ${pools.length} pools sampled` +
      (apiKey ? " · Analyst key in use" : " · keyless public endpoints");
    status.textContent = "Live data loaded.";
  } catch (e) {
    console.error(e);
    status.textContent = "Live fetch failed (" + e.message + "). Snapshot data is still shown.";
  } finally {
    $("btn-live").disabled = false;
    $("btn-key").disabled = false;
  }
}

/* ---------- init ---------- */

async function init() {
  const savedKey = localStorage.getItem("cg_api_key") || "";
  if (savedKey) $("api-key").value = savedKey;
  try {
    const resp = await fetch("snapshot.json");
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();
    render(data, `Snapshot data fetched ${data.generated_at_utc} UTC`);
    $("mode-badge").textContent = "SNAPSHOT";
    $("mode-badge").className = "badge badge-snapshot";
    $("mode-detail").textContent =
      `Bundled snapshot fetched ${data.generated_at_utc} UTC · ${data.sample_size} pools sampled · ` +
      `real data, not live — use the buttons above for a fresh fetch`;
  } catch (e) {
    $("mode-detail").textContent =
      "Could not load snapshot.json (" + e.message + "). Serve this folder over HTTP " +
      "(python3 -m http.server) or use live mode.";
  }
  $("btn-live").addEventListener("click", () => loadLive(""));
  $("btn-key").addEventListener("click", () => {
    const key = $("api-key").value.trim();
    if (key) localStorage.setItem("cg_api_key", key);
    else localStorage.removeItem("cg_api_key");
    loadLive(key);
  });
  $("btn-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("weekly-note").textContent);
      $("copy-status").textContent = "Copied.";
    } catch (e) {
      $("copy-status").textContent = "Copy failed — select the text manually.";
    }
  });
}

document.addEventListener("DOMContentLoaded", init);
