// Longtail Scout test suite — run: node tests/run-tests.mjs
// Covers scoring logic, normalisation, report building, and (if
// CG_API_KEY is set in the environment) live CoinGecko + Solana checks.
// The key is read from the environment only and never printed.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const L = require('../logic.js');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

const NOW = Date.parse('2026-12-12T12:00:00Z');
function pool(over = {}) {
  return Object.assign({
    poolAddress: 'Pool111', name: 'TEST / SOL', symbol: 'TEST', quoteSymbol: 'SOL',
    mint: 'Mint111', dex: 'raydium', priceUsd: 0.01, fdvUsd: 5e6, marketCapUsd: 5e6,
    liquidityUsd: 500000, volume24hUsd: 1000000, volume1hUsd: 50000,
    change5m: 0.5, change1h: 3, change6h: 8, change24h: 15,
    buys24h: 600, sells24h: 400, buyers24h: 400, sellers24h: 300,
    uniqueTraders24h: 700, poolAgeHours: 24 * 60,
  }, over);
}

console.log('— normalizePool —');
const raw = {
  attributes: {
    address: 'ABC', name: 'Punch / SOL', base_token_price_usd: '0.0025',
    fdv_usd: '2526667', market_cap_usd: '2526667', reserve_in_usd: '346423',
    pool_created_at: '2026-12-11T12:00:00Z',
    price_change_percentage: { m5: '-1.2', h1: '6.3', h6: '-6.0', h24: '-53.0' },
    volume_usd: { h1: '36945', h24: '7478676' },
    transactions: { h24: { buys: 46431, sells: 34510, buyers: 10839, sellers: 10126, unique_traders: 14703 } },
  },
  relationships: { base_token: { data: { id: 'solana_NV2RYH' } }, dex: { data: { id: 'pumpswap' } } },
};
const n = L.normalizePool(raw, NOW);
check('mint prefix stripped', n.mint === 'NV2RYH');
check('symbol parsed', n.symbol === 'Punch' && n.quoteSymbol === 'SOL');
check('numeric strings parsed', n.liquidityUsd === 346423 && n.change24h === -53);
check('pool age computed', Math.abs(n.poolAgeHours - 24) < 0.01, String(n.poolAgeHours));
check('empty raw does not throw', L.normalizePool({}, NOW).symbol === '?');
check('null raw does not throw', L.normalizePool(null, NOW).liquidityUsd === 0);

console.log('— scorePool —');
const healthy = L.scorePool(pool());
check('healthy pool scores >= 65', healthy.score >= 65, 'got ' + healthy.score);
check('healthy pool has no high flags', !healthy.flags.some((f) => f.level === 'high'));
check('six score components', healthy.parts.length === 6);
check('components sum to score (±1)', Math.abs(healthy.parts.reduce((s, x) => s + x.points, 0) - healthy.score) <= 1);

const thin = L.scorePool(pool({ liquidityUsd: 2000, volume24hUsd: 5000, uniqueTraders24h: 12, poolAgeHours: 0.5 }));
check('thin/new pool scores < 40', thin.score < 40, 'got ' + thin.score);
check('thin liquidity flagged high', thin.flags.some((f) => f.level === 'high' && /liquidity/i.test(f.text)));
check('brand-new pool flagged high', thin.flags.some((f) => /under 1 hour/.test(f.text)));

const vertical = L.scorePool(pool({ change1h: 180, change24h: 400 }));
check('vertical move flagged high', vertical.flags.some((f) => /Vertical/.test(f.text)));
check('vertical scores below healthy', vertical.score < healthy.score);

const crashing = L.scorePool(pool({ change24h: -72, buys24h: 200, sells24h: 900 }));
check('crash flagged', crashing.flags.some((f) => /falling-knife/.test(f.text)));
check('sell pressure flagged', crashing.flags.some((f) => /Sell pressure/.test(f.text)));
check('buyShare computed', crashing.buyShare === 18.2, String(crashing.buyShare));

const zero = L.scorePool(pool({ liquidityUsd: 0, volume24hUsd: 0, buys24h: 0, sells24h: 0, uniqueTraders24h: 0, fdvUsd: 0, poolAgeHours: null }));
check('all-zero pool does not NaN', Number.isFinite(zero.score) && zero.score >= 0 && zero.score <= 100, String(zero.score));
check('score always within 0..100', [healthy, thin, vertical, crashing, zero].every((s) => s.score >= 0 && s.score <= 100));

console.log('— Gemini-review fixes —');
const unknownAge = L.scorePool(pool({ poolAgeHours: null }));
const knownOld = L.scorePool(pool());
check('unknown pool age flagged', unknownAge.flags.some((f) => /age unknown/i.test(f.text)));
check('unknown age maturity points below <24h pool (3)',
  unknownAge.parts.find((x) => x.label === 'Pool maturity').points < 3);
check('unknown age scores below known-old pool', unknownAge.score < knownOld.score);
const zeroTraders = L.scorePool(pool({ uniqueTraders24h: 0 }));
check('zero traders flagged', zeroTraders.flags.some((f) => /No unique traders/.test(f.text)));
const authActive = L.scorePool(pool(), { mintAuthority: 'MintAuth111', freezeAuthority: 'Freeze111' });
check('active mint authority flagged high', authActive.flags.some((f) => f.level === 'high' && /Mint authority is ACTIVE/.test(f.text)));
check('active freeze authority flagged', authActive.flags.some((f) => /Freeze authority is ACTIVE/.test(f.text)));
check('authority risk lowers score', authActive.score < knownOld.score, authActive.score + ' vs ' + knownOld.score);
const authRevoked = L.scorePool(pool(), { mintAuthority: null, freezeAuthority: null });
check('revoked authorities add no flag/score change', authRevoked.score === knownOld.score && !authRevoked.flags.some((f) => /authority is ACTIVE/.test(f.text)));
check('no onchain data adds no authority flag', !knownOld.flags.some((f) => /authority is ACTIVE/.test(f.text)));
check('fmtUsd negative', L.fmtUsd(-2526667) === '-$2.53M' && L.fmtUsd(-0.5) === '-$0.5000', L.fmtUsd(-2526667) + ' ' + L.fmtUsd(-0.5));
check('report escapes pipe in pool name', L.buildReport(pool({ name: 'A|B / SOL' }), healthy, null).includes('A\\|B'));

console.log('— formatting & report —');
check('fmtUsd millions', L.fmtUsd(2526667) === '$2.53M');
check('fmtUsd thousands', L.fmtUsd(346423) === '$346.4K');
check('fmtUsd tiny price', L.fmtUsd(0.00000225) === '$0.00000225', L.fmtUsd(0.00000225));
check('fmtPct sign', L.fmtPct(6.3) === '+6.3%' && L.fmtPct(-53) === '-53.0%');
check('fmtAge days', L.fmtAge(24 * 60) === '60d old');
check('grade boundaries', L.grade(70) === 'A' && L.grade(55) === 'B' && L.grade(40) === 'C' && L.grade(39) === 'D');
const report = L.buildReport(pool(), healthy, { program: 'SPL Token', supplyUi: '1,000,000', decimals: 6, mintAuthority: null, freezeAuthority: 'Freeze111', topHolderShare: 12.3 });
check('report has score + attribution', report.includes('/100') && report.includes('Data by CoinGecko API'));
check('report shows revoked mint authority', report.includes('Mint authority: revoked'));
check('report shows active freeze authority', report.includes('Freeze authority: Freeze111'));
check('report without onchain still builds', L.buildReport(pool(), healthy, null).includes('Scout score'));

console.log('— live checks (optional) —');
const key = process.env.CG_API_KEY;
if (!key) {
  console.log('  skip live CoinGecko checks (set CG_API_KEY to run them)');
} else {
  const res = await fetch('https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools', {
    headers: { 'x-cg-pro-api-key': key, accept: 'application/json' },
  });
  check('CoinGecko trending_pools HTTP 200', res.status === 200, 'HTTP ' + res.status);
  const j = await res.json();
  check('trending returns pools', Array.isArray(j.data) && j.data.length >= 5);
  const first = L.normalizePool(j.data[0], Date.now());
  check('live pool normalises with mint', first.mint.length >= 32, first.mint);
  const sc = L.scorePool(first);
  check('live pool scores in range', sc.score >= 0 && sc.score <= 100, String(sc.score));

  const rpc = await fetch('https://api.mainnet-beta.solana.com', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenSupply', params: [first.mint] }),
  });
  const rj = await rpc.json();
  check('Solana RPC getTokenSupply works', !!(rj.result && rj.result.value && rj.result.value.decimals !== undefined));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
