// Longtail Scout — pure scoring / verdict logic.
// Kept dependency-free and DOM-free so it can be unit-tested in Node
// (tests/run-tests.mjs) and loaded directly in the browser.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LongtailLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const num = (v) => {
    const n = typeof v === 'string' ? parseFloat(v) : v;
    return Number.isFinite(n) ? n : 0;
  };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // Normalise one CoinGecko onchain pool object into the shape the UI uses.
  function normalizePool(raw, nowMs) {
    const a = (raw && raw.attributes) || {};
    const rel = (raw && raw.relationships) || {};
    const mint = ((rel.base_token || {}).data || {}).id || '';
    const created = a.pool_created_at ? Date.parse(a.pool_created_at) : NaN;
    const tx = (a.transactions && a.transactions.h24) || {};
    return {
      poolAddress: a.address || '',
      name: a.name || 'Unknown pool',
      symbol: (a.name || '').split('/')[0].trim() || '?',
      quoteSymbol: (a.name || '').split('/')[1] ? a.name.split('/')[1].trim() : '',
      mint: mint.replace(/^solana_/, ''),
      dex: ((rel.dex || {}).data || {}).id || 'unknown',
      priceUsd: num(a.base_token_price_usd),
      fdvUsd: num(a.fdv_usd),
      marketCapUsd: num(a.market_cap_usd),
      liquidityUsd: num(a.reserve_in_usd),
      volume24hUsd: num(a.volume_usd && a.volume_usd.h24),
      volume1hUsd: num(a.volume_usd && a.volume_usd.h1),
      change5m: num(a.price_change_percentage && a.price_change_percentage.m5),
      change1h: num(a.price_change_percentage && a.price_change_percentage.h1),
      change6h: num(a.price_change_percentage && a.price_change_percentage.h6),
      change24h: num(a.price_change_percentage && a.price_change_percentage.h24),
      buys24h: num(tx.buys),
      sells24h: num(tx.sells),
      buyers24h: num(tx.buyers),
      sellers24h: num(tx.sellers),
      uniqueTraders24h: num(tx.unique_traders),
      poolAgeHours: Number.isFinite(created)
        ? Math.max(0, ((nowMs || Date.now()) - created) / 3600000)
        : null,
    };
  }

  // Agent scoring: 0-100 "scout score" (opportunity quality) plus risk flags.
  // Every component is explainable — the UI shows the breakdown, no black box.
  // onchain (optional): verified Solana mint facts {mintAuthority, freezeAuthority}.
  // Only pass it when RPC verification actually succeeded — a failed check
  // must never be scored as if an authority were active (or revoked).
  function scorePool(p, onchain) {
    const parts = [];
    const flags = [];

    // Liquidity depth (0-25): log scale, $1k -> ~0, $1M -> 25.
    const liq = clamp(((Math.log10(Math.max(p.liquidityUsd, 1)) - 3) / 3) * 25, 0, 25);
    parts.push({ label: 'Liquidity depth', points: round1(liq), max: 25 });
    if (p.liquidityUsd < 10000) flags.push({ level: 'high', text: 'Thin liquidity (<$10k) — exits can move the price hard.' });
    else if (p.liquidityUsd < 50000) flags.push({ level: 'med', text: 'Modest liquidity (<$50k) — size positions carefully.' });

    // Turnover (0-20): 24h volume / liquidity. Healthy churn peaks around 1-5x.
    const turnover = p.liquidityUsd > 0 ? p.volume24hUsd / p.liquidityUsd : 0;
    let turnPts;
    if (turnover <= 0) turnPts = 0;
    else if (turnover < 1) turnPts = turnover * 14;
    else if (turnover <= 5) turnPts = 14 + (turnover - 1) * 1.5;
    else turnPts = Math.max(8, 20 - (turnover - 5) * 1.2);
    parts.push({ label: 'Volume turnover', points: round1(clamp(turnPts, 0, 20)), max: 20 });
    if (turnover > 15) flags.push({ level: 'med', text: 'Extreme turnover (' + turnover.toFixed(1) + 'x liquidity/day) — churn or wash-trading risk.' });

    // Trader breadth (0-15): unique traders in 24h, log scale.
    const breadth = clamp((Math.log10(Math.max(p.uniqueTraders24h, 1)) / 4) * 15, 0, 15);
    parts.push({ label: 'Trader breadth', points: round1(breadth), max: 15 });
    if (p.uniqueTraders24h < 50)
      flags.push({ level: 'med', text: p.uniqueTraders24h === 0
        ? 'No unique traders recorded in 24h — either dead or the data is missing; treat breadth as zero.'
        : 'Very few unique traders in 24h — a handful of wallets drive this market.' });

    // Buy pressure (0-15): buys vs sells share, centred at 50%.
    const totalTx = p.buys24h + p.sells24h;
    const buyShare = totalTx > 0 ? p.buys24h / totalTx : 0.5;
    const pressure = clamp(7.5 + (buyShare - 0.5) * 30, 0, 15);
    parts.push({ label: 'Buy pressure', points: round1(pressure), max: 15 });
    if (totalTx > 100 && buyShare < 0.42)
      flags.push({ level: 'med', text: 'Sell pressure dominates (' + Math.round((1 - buyShare) * 100) + '% of 24h trades are sells).' });

    // Momentum quality (0-15): reward steady multi-window gains,
    // penalise vertical spikes that usually mean late entry.
    let mom = 7.5;
    mom += clamp(p.change1h, -20, 20) * 0.15;
    mom += clamp(p.change6h, -40, 40) * 0.075;
    mom += clamp(p.change24h, -60, 60) * 0.05;
    if (p.change1h > 60) { mom -= 4; flags.push({ level: 'high', text: 'Vertical move: +' + Math.round(p.change1h) + '% in 1h — chasing here is how exit liquidity is made.' }); }
    if (p.change24h < -50) flags.push({ level: 'high', text: 'Down ' + Math.round(Math.abs(p.change24h)) + '% in 24h — falling-knife territory.' });
    parts.push({ label: 'Momentum quality', points: round1(clamp(mom, 0, 15)), max: 15 });

    // Pool maturity (0-10): brand-new pools are where rugs live.
    // Unknown age scores below a known <24h pool: unverified is not mid-pack.
    let agePts = 1;
    if (p.poolAgeHours === null || p.poolAgeHours === undefined) {
      flags.push({ level: 'med', text: 'Pool age unknown — maturity is unverified, so it is scored conservatively.' });
    } else {
      if (p.poolAgeHours < 1) { agePts = 0; flags.push({ level: 'high', text: 'Pool is under 1 hour old — maximum rug risk window.' }); }
      else if (p.poolAgeHours < 24) { agePts = 3; flags.push({ level: 'med', text: 'Pool is under a day old — track record is still forming.' }); }
      else if (p.poolAgeHours < 24 * 7) agePts = 6;
      else if (p.poolAgeHours < 24 * 30) agePts = 8;
      else agePts = 10;
    }
    parts.push({ label: 'Pool maturity', points: agePts, max: 10 });

    // FDV vs liquidity: a huge valuation on a puddle of liquidity is fragile.
    if (p.fdvUsd > 0 && p.liquidityUsd > 0 && p.fdvUsd / p.liquidityUsd > 50)
      flags.push({ level: 'med', text: 'FDV is ' + Math.round(p.fdvUsd / p.liquidityUsd) + 'x the liquidity — valuation rests on very little real depth.' });

    // Verified on-chain authority risk (only when RPC check succeeded).
    if (onchain) {
      if (onchain.mintAuthority)
        flags.push({ level: 'high', text: 'Mint authority is ACTIVE on Solana — that wallet can still inflate supply.' });
      if (onchain.freezeAuthority)
        flags.push({ level: 'med', text: 'Freeze authority is ACTIVE on Solana — that wallet can freeze token accounts.' });
    }

    // Risk penalty: flags must actually move the score, not just decorate it.
    const penalty = flags.reduce((s, f) => s + (f.level === 'high' ? 7 : 2), 0);
    if (penalty > 0) parts.push({ label: 'Risk-flag penalty', points: -penalty, max: 0 });

    const score = Math.round(parts.reduce((s, x) => s + x.points, 0));
    return { score: clamp(score, 0, 100), parts, flags, turnover: round1(turnover), buyShare: round1(buyShare * 100) };
  }

  function verdict(p, s) {
    const name = p.symbol;
    if (s.score >= 70) return name + ' screens as a comparatively sturdy long-tail pool: real depth, broad trading and no single red flag dominating. Still a long-tail asset — verify the mint on-chain before any decision.';
    if (s.score >= 55) return name + ' is tradeable-looking but not clean: the score is carried by activity while ' + (s.flags.length ? 'the flags below need answers first.' : 'depth and breadth are only mid-pack.');
    if (s.score >= 40) return name + ' is speculative-grade. Something is moving here, but the structure (liquidity, breadth or age) is fragile — treat any interest as lottery-ticket sizing.';
    return name + ' screens poorly: thin, narrow or disorderly. The agent would pass unless you have information the market data does not show.';
  }

  function grade(score) {
    if (score >= 70) return 'A';
    if (score >= 55) return 'B';
    if (score >= 40) return 'C';
    return 'D';
  }

  function fmtUsd(v) {
    if (!Number.isFinite(v) || v === 0) return '$0';
    const sign = v < 0 ? '-' : '';
    const abs = Math.abs(v);
    if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return sign + '$' + (abs / 1e3).toFixed(1) + 'K';
    if (abs >= 1) return sign + '$' + abs.toFixed(2);
    if (abs >= 0.01) return sign + '$' + abs.toFixed(4);
    // Sub-cent long-tail prices: keep 3 significant figures, no exponent form.
    const decimals = Math.min(12, Math.ceil(-Math.log10(abs)) + 2);
    return sign + '$' + abs.toFixed(decimals);
  }

  function fmtPct(v) {
    if (!Number.isFinite(v)) return '—';
    return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
  }

  function fmtAge(hours) {
    if (hours === null || hours === undefined) return 'unknown age';
    if (hours < 1) return Math.max(1, Math.round(hours * 60)) + 'm old';
    if (hours < 48) return hours.toFixed(1) + 'h old';
    return Math.round(hours / 24) + 'd old';
  }

  function round1(v) { return Math.round(v * 10) / 10; }

  // Markdown research report for one pool (+ optional on-chain verification).
  function buildReport(p, s, onchain) {
    const lines = [];
    lines.push('# Longtail Scout report — ' + String(p.name).replace(/\|/g, '\\|'));
    lines.push('');
    lines.push('Scout score: **' + s.score + '/100 (grade ' + grade(s.score) + ')** · DEX: ' + p.dex + ' · Pool: `' + p.poolAddress + '`');
    lines.push('Mint: `' + p.mint + '`');
    lines.push('');
    lines.push(verdict(p, s));
    lines.push('');
    lines.push('| Metric | Value |');
    lines.push('|---|---|');
    lines.push('| Price | ' + fmtUsd(p.priceUsd) + ' |');
    lines.push('| Liquidity (reserve) | ' + fmtUsd(p.liquidityUsd) + ' |');
    lines.push('| 24h volume | ' + fmtUsd(p.volume24hUsd) + ' (' + s.turnover + 'x liquidity) |');
    lines.push('| FDV | ' + fmtUsd(p.fdvUsd) + ' |');
    lines.push('| Change 1h / 6h / 24h | ' + fmtPct(p.change1h) + ' / ' + fmtPct(p.change6h) + ' / ' + fmtPct(p.change24h) + ' |');
    lines.push('| Buys vs sells (24h) | ' + p.buys24h + ' / ' + p.sells24h + ' (' + s.buyShare + '% buys) |');
    lines.push('| Unique traders (24h) | ' + p.uniqueTraders24h + ' |');
    lines.push('| Pool age | ' + fmtAge(p.poolAgeHours) + ' |');
    lines.push('');
    lines.push('## Score breakdown');
    s.parts.forEach((x) => lines.push('- ' + x.label + ': ' + x.points + '/' + x.max));
    if (s.flags.length) {
      lines.push('');
      lines.push('## Risk flags');
      s.flags.forEach((f) => lines.push('- [' + f.level.toUpperCase() + '] ' + f.text));
    }
    if (onchain) {
      lines.push('');
      lines.push('## Solana on-chain verification (public RPC, read-only)');
      lines.push('- Token program: ' + onchain.program);
      lines.push('- Supply: ' + onchain.supplyUi + ' (decimals ' + onchain.decimals + ')');
      lines.push('- Mint authority: ' + (onchain.mintAuthority || 'revoked (null)'));
      lines.push('- Freeze authority: ' + (onchain.freezeAuthority || 'revoked (null)'));
      if (onchain.topHolderShare !== null && onchain.topHolderShare !== undefined)
        lines.push('- Largest token account share: ' + onchain.topHolderShare + '% of supply');
    }
    lines.push('');
    lines.push('_Data by CoinGecko API. On-chain facts via Solana public RPC. Research aid only — not financial advice._');
    return lines.join('\n');
  }

  return { normalizePool, scorePool, verdict, grade, fmtUsd, fmtPct, fmtAge, buildReport };
});
