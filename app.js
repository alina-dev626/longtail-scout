/* Longtail Scout — UI + data layer.
   CoinGecko onchain data is the product core; Solana public RPC (read-only)
   verifies mint facts. The user's API key never leaves this browser
   (localStorage only, sent only to CoinGecko). */
(function () {
  'use strict';
  const L = window.LongtailLogic;
  const $ = (id) => document.getElementById(id);
  const SOLANA_RPC = 'https://api.mainnet-beta.solana.com';

  const state = {
    mode: 'trending',
    pools: [],          // normalised + scored
    source: 'demo',     // 'demo' | 'live'
    watchlist: load('ls_watchlist', []),
    // Full pool objects for watched pools, so the watchlist survives tab
    // switches / rescans that no longer contain the pool.
    watchCache: load('ls_watch_cache', {}),
    current: null,      // pool open in drawer
    onchain: null,
  };

  function load(k, dflt) { try { const v = JSON.parse(localStorage.getItem(k)); return v === null ? dflt : v; } catch (e) { return dflt; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function apiConfig() {
    const key = (localStorage.getItem('ls_cg_key') || '').trim();
    const type = localStorage.getItem('ls_cg_key_type') || 'pro';
    if (!key) return null;
    return type === 'demo'
      ? { base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key', key }
      : { base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key', key };
  }

  async function cgFetch(path) {
    const cfg = apiConfig();
    if (!cfg) throw new Error('no-key');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(cfg.base + path, { headers: { [cfg.header]: cfg.key, accept: 'application/json' }, signal: ctrl.signal });
      if (res.status === 401 || res.status === 403) throw new Error('CoinGecko rejected that key (HTTP ' + res.status + '). Check the key and its type (Pro/Analyst vs Demo).');
      if (res.status === 429) throw new Error('CoinGecko rate limit hit (HTTP 429). Wait a minute and rescan — Demo keys are much tighter than Analyst.');
      if (!res.ok) throw new Error('CoinGecko HTTP ' + res.status + ' on ' + path);
      return await res.json();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('CoinGecko request timed out after 20s. Check your connection and rescan.');
      if (e instanceof TypeError) throw new Error('Could not reach CoinGecko from this browser (network or CORS block). Check your connection/VPN and rescan — Demo Mode still works without a key.');
      throw e;
    } finally { clearTimeout(timer); }
  }

  const MODE_PATHS = {
    trending: '/onchain/networks/solana/trending_pools',
    new: '/onchain/networks/solana/new_pools',
    megafilter: '/onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc',
  };

  function cacheWatched(pools) {
    let changed = false;
    pools.forEach((p) => {
      if (!state.watchlist.includes(p.poolAddress)) return;
      const copy = Object.assign({}, p); delete copy._score;
      copy._savedAt = Date.now();
      state.watchCache[p.poolAddress] = copy; changed = true;
    });
    if (changed) save('ls_watch_cache', state.watchCache);
  }

  function watchedPools() {
    const byAddr = {};
    state.pools.forEach((p) => { byAddr[p.poolAddress] = p; });
    return state.watchlist.map((addr) => {
      if (byAddr[addr]) return byAddr[addr];
      const cached = state.watchCache[addr];
      if (!cached) return null;
      const p = Object.assign({}, cached);
      // Age the cached snapshot so maturity does not freeze at save time.
      if (p.poolAgeHours !== null && p.poolAgeHours !== undefined && p._savedAt)
        p.poolAgeHours += Math.max(0, (Date.now() - p._savedAt) / 3600000);
      delete p._savedAt;
      p._score = L.scorePool(p);
      return p;
    }).filter(Boolean);
  }

  function loadDemoPools() {
    const raw = window.SAMPLE_POOLS || { data: [] };
    const now = Date.now();
    state.pools = (raw.data || []).map((r) => {
      const p = L.normalizePool(r, now);
      p._score = L.scorePool(p);
      return p;
    });
    state.source = 'demo';
    cacheWatched(state.pools);
  }

  async function scan() {
    setStatus('Scanning Solana pools…');
    try {
      if (state.mode === 'watchlist') {
        // Legacy watchlists (addresses only, no cache) get one demo/live
        // scan to populate the cache; afterwards the cache is the source.
        if (!state.pools.length && !Object.keys(state.watchCache).length) loadDemoPools();
        render(); setStatus(watchStatus()); return;
      }
      if (apiConfig()) {
        const raw = await cgFetch(MODE_PATHS[state.mode]);
        const now = Date.now();
        state.pools = (raw.data || []).map((r) => {
          const p = L.normalizePool(r, now);
          p._score = L.scorePool(p);
          return p;
        });
        state.source = 'live';
        cacheWatched(state.pools);
      } else {
        loadDemoPools();
      }
      render();
      setStatus(state.source === 'live'
        ? 'Live scan · ' + state.pools.length + ' Solana pools · Data by CoinGecko API · ' + new Date().toLocaleTimeString()
        : 'Demo Mode · bundled CoinGecko snapshot (' + state.pools.length + ' pools). Paste your API key above for live scans.');
    } catch (e) {
      if (!state.pools.length) {
        // Wrong key / 429 / unreachable on first scan: fall back to the
        // Demo snapshot instead of an empty page, error stays visible.
        loadDemoPools();
        render();
        setStatus(e.message + ' Showing the Demo Mode snapshot meanwhile — fix the key and rescan for live data.', true);
      } else {
        setStatus(e.message, true);
      }
    }
  }

  function watchStatus() {
    return state.watchlist.length
      ? 'Watchlist · ' + state.watchlist.length + ' saved pool(s). Scores refresh on the next live scan.'
      : 'Watchlist is empty — star a pool to track it here.';
  }

  function setStatus(msg, isError) {
    const el = $('status');
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
  }

  function visiblePools() {
    let list = state.mode === 'watchlist' ? watchedPools() : state.pools.slice();
    const minLiq = Number($('minLiq').value || 0);
    list = list.filter((p) => p.liquidityUsd >= minLiq);
    const q = $('search').value.trim().toLowerCase();
    if (q) list = list.filter((p) => (p.name + ' ' + p.mint + ' ' + p.poolAddress).toLowerCase().includes(q));
    const by = $('sortBy').value;
    const key = {
      score: (p) => -p._score.score,
      volume: (p) => -p.volume24hUsd,
      liquidity: (p) => -p.liquidityUsd,
      change24h: (p) => -p.change24h,
      age: (p) => (p.poolAgeHours === null ? 1e9 : p.poolAgeHours),
    }[by];
    return list.sort((a, b) => key(a) - key(b));
  }

  function renderBrief(list) {
    const el = $('brief');
    if (!list.length) { el.innerHTML = '<h2>Agent brief</h2><p>No pools pass the current filters, so there is nothing honest to brief. Loosen the filters.</p>'; return; }
    const top = list.slice().sort((a, b) => b._score.score - a._score.score)[0];
    const risky = list.filter((p) => p._score.flags.some((f) => f.level === 'high')).length;
    const totalVol = list.reduce((s, p) => s + p.volume24hUsd, 0);
    const totalLiq = list.reduce((s, p) => s + p.liquidityUsd, 0);
    el.innerHTML =
      '<h2>🤖 Agent brief — ' + esc(modeLabel()) + '</h2>' +
      '<p>Scanned <strong>' + list.length + ' Solana long-tail pools</strong> (' + L.fmtUsd(totalVol) + ' 24h volume on ' + L.fmtUsd(totalLiq) + ' liquidity). ' +
      'Strongest structure: <strong>' + esc(top.name) + '</strong> at ' + top._score.score + '/100 — ' + esc(L.verdict(top, top._score)) + '</p>' +
      '<p class="muted">' + risky + ' of ' + list.length + ' pools carry at least one high-severity flag (thin liquidity, vertical move, brand-new pool or a 50%+ daily drop). ' +
      'Scores are fully explainable — open any pool to see the six components and verify its mint on Solana before trusting it.</p>';
  }

  function modeLabel() {
    return { trending: 'trending pools', new: 'new pools', megafilter: 'top-volume pools', watchlist: 'your watchlist' }[state.mode];
  }

  function render() {
    const list = visiblePools();
    renderBrief(list);
    $('watchCount').textContent = state.watchlist.length ? '(' + state.watchlist.length + ')' : '';
    $('empty').hidden = list.length > 0;
    $('results').innerHTML = list.map(cardHtml).join('');
    list.forEach((p) => {
      const card = document.querySelector('[data-pool="' + CSS.escape(p.poolAddress) + '"]');
      if (!card) return;
      card.querySelector('.open-btn').addEventListener('click', () => openDrawer(p));
      card.querySelector('.watch-btn').addEventListener('click', () => toggleWatch(p));
    });
  }

  function pctHtml(v) { return '<span class="' + (v >= 0 ? 'pos' : 'neg') + '">' + L.fmtPct(v) + '</span>'; }

  function cardHtml(p) {
    const s = p._score;
    const watched = state.watchlist.includes(p.poolAddress);
    return '<article class="pool" data-pool="' + esc(p.poolAddress) + '">' +
      '<div class="pool-head"><div><h3>' + esc(p.name) + '</h3>' +
      '<div class="sub">' + esc(p.dex) + ' · ' + L.fmtAge(p.poolAgeHours) + ' · ' + L.fmtUsd(p.priceUsd) + '</div></div>' +
      '<div class="score ' + L.grade(s.score) + '"><div class="n">' + s.score + '</div><div class="g">grade ' + L.grade(s.score) + '</div></div></div>' +
      '<div class="metrics">' +
      '<div><span>Liquidity</span>' + L.fmtUsd(p.liquidityUsd) + '</div>' +
      '<div><span>24h volume</span>' + L.fmtUsd(p.volume24hUsd) + '</div>' +
      '<div><span>FDV</span>' + L.fmtUsd(p.fdvUsd) + '</div>' +
      '<div><span>1h</span>' + pctHtml(p.change1h) + '</div>' +
      '<div><span>24h</span>' + pctHtml(p.change24h) + '</div>' +
      '<div><span>Traders 24h</span>' + p.uniqueTraders24h.toLocaleString() + '</div>' +
      '</div>' +
      '<p class="verdict">' + esc(L.verdict(p, s)) + '</p>' +
      (s.flags.length ? '<ul class="flags">' + s.flags.slice(0, 3).map((f) => '<li class="' + f.level + '">' + (f.level === 'high' ? '🚩 ' : '⚠️ ') + esc(f.text) + '</li>').join('') + '</ul>' : '') +
      '<div class="pool-actions"><button class="btn primary open-btn">Verify on Solana →</button>' +
      '<button class="btn watch-btn">' + (watched ? '★ Watching' : '☆ Watch') + '</button></div>' +
      '</article>';
  }

  function toggleWatch(p) {
    const i = state.watchlist.indexOf(p.poolAddress);
    if (i >= 0) { state.watchlist.splice(i, 1); delete state.watchCache[p.poolAddress]; }
    else {
      state.watchlist.push(p.poolAddress);
      const copy = Object.assign({}, p); delete copy._score;
      copy._savedAt = Date.now();
      state.watchCache[p.poolAddress] = copy;
    }
    save('ls_watchlist', state.watchlist);
    save('ls_watch_cache', state.watchCache);
    render();
  }

  /* ---------- Drawer: CoinGecko detail + Solana verification ---------- */

  async function rpc(method, params) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(SOLANA_RPC, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('Solana RPC HTTP ' + res.status);
      const j = await res.json();
      if (j.error) throw new Error('Solana RPC: ' + (j.error.message || j.error.code));
      return j.result;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Solana RPC timed out after 15s (' + method + ')');
      throw e;
    } finally { clearTimeout(timer); }
  }

  async function verifyOnSolana(p) {
    const out = { program: 'unknown', supplyUi: '—', decimals: '—', mintAuthority: null, freezeAuthority: null, topHolderShare: null, notes: [] };
    const info = await rpc('getAccountInfo', [p.mint, { encoding: 'jsonParsed' }]);
    if (!info || !info.value) throw new Error('Mint account not found on Solana mainnet: ' + p.mint);
    out.program = info.value.owner === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' ? 'Token-2022' : 'SPL Token';
    const parsed = (((info.value.data || {}).parsed) || {}).info || {};
    out.decimals = parsed.decimals;
    out.mintAuthority = parsed.mintAuthority || null;
    out.freezeAuthority = parsed.freezeAuthority || null;
    const supply = await rpc('getTokenSupply', [p.mint]);
    const ui = supply && supply.value ? supply.value.uiAmount : null;
    out.supplyUi = (ui === null || ui === undefined)
      ? '—' : Number(ui).toLocaleString(undefined, { maximumFractionDigits: 0 });
    try {
      const largest = await rpc('getTokenLargestAccounts', [p.mint]);
      const top = largest && largest.value && largest.value[0];
      if (top && ui) out.topHolderShare = Math.round((top.uiAmount / ui) * 1000) / 10;
    } catch (e) {
      out.notes.push('Largest-accounts check unavailable right now (' + e.message + ') — public RPC rate-limits this call; the mint facts above are unaffected.');
    }
    return out;
  }

  function drawChart(canvas, ohlcv) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width = canvas.clientWidth * 2;
    const h = canvas.height = 280;
    const closes = ohlcv.map((c) => c[4]).filter((v) => Number.isFinite(v) && v > 0);
    if (closes.length < 2) { ctx.fillStyle = '#9aa7d0'; ctx.font = '24px system-ui'; ctx.fillText('Not enough OHLCV data to chart.', 16, 40); return; }
    const min = Math.min.apply(null, closes), max = Math.max.apply(null, closes);
    const pad = (max - min) * 0.1 || max * 0.1 || 1;
    ctx.strokeStyle = closes[closes.length - 1] >= closes[0] ? '#14f195' : '#ff5470';
    ctx.lineWidth = 3; ctx.beginPath();
    closes.forEach((v, i) => {
      const x = (i / (closes.length - 1)) * (w - 24) + 12;
      const y = h - 16 - ((v - (min - pad)) / ((max + pad) - (min - pad))) * (h - 32);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  function scoreBoxHtml(s) {
    return '<h3>Scout score ' + s.score + '/100 — breakdown</h3>' +
      s.parts.map((x) => '<div class="part"><span>' + esc(x.label) + '</span><div class="bar"><i style="width:' + (x.max > 0 ? Math.max(0, Math.round((x.points / x.max) * 100)) : 0) + '%"></i></div><span>' + x.points + '/' + x.max + '</span></div>').join('') +
      (s.flags.length ? '<h3>Risk flags</h3><ul class="flags">' + s.flags.map((f) => '<li class="' + f.level + '">' + esc(f.text) + '</li>').join('') + '</ul>' : '<h3>Risk flags</h3><p>None triggered.</p>');
  }

  async function openDrawer(p) {
    state.current = p; state.onchain = null;
    const s = p._score;
    $('drawer').hidden = false;
    $('drawerBody').innerHTML =
      '<h2 id="drawerTitle">' + esc(p.name) + '</h2>' +
      '<p class="mono">pool ' + esc(p.poolAddress) + '<br>mint ' + esc(p.mint) + '</p>' +
      '<p class="verdict">' + esc(L.verdict(p, s)) + '</p>' +
      '<div id="scoreBox">' + scoreBoxHtml(s) + '</div>' +
      '<h3>Market (CoinGecko onchain)</h3><table>' +
      row('Price', L.fmtUsd(p.priceUsd)) + row('Liquidity', L.fmtUsd(p.liquidityUsd)) +
      row('24h volume', L.fmtUsd(p.volume24hUsd) + ' (' + s.turnover + 'x liquidity)') +
      row('FDV', L.fmtUsd(p.fdvUsd)) +
      row('Change 5m / 1h / 6h / 24h', [p.change5m, p.change1h, p.change6h, p.change24h].map(L.fmtPct).join(' / ')) +
      row('Buys / sells 24h', p.buys24h.toLocaleString() + ' / ' + p.sells24h.toLocaleString() + ' (' + s.buyShare + '% buys)') +
      row('Unique traders 24h', p.uniqueTraders24h.toLocaleString()) +
      row('Pool age', L.fmtAge(p.poolAgeHours)) + '</table>' +
      '<h3>24h price (CoinGecko OHLCV)</h3><div id="chartBox"><p class="muted">' + (apiConfig() ? 'Loading OHLCV…' : 'Connect a CoinGecko key to load the live OHLCV chart.') + '</p></div>' +
      '<h3>Solana verification (read-only RPC)</h3><div id="chainBox"><p class="muted">Querying Solana mainnet…</p></div>' +
      '<h3>Shareable research report</h3>' +
      '<textarea class="report" id="reportBox" readonly>' + esc(L.buildReport(p, s, null)) + '</textarea>' +
      '<div class="pool-actions" style="margin-top:10px"><button class="btn" id="copyReport">Copy report</button>' +
      '<button class="btn" id="downloadReport">Download .md</button>' +
      '<a class="btn" target="_blank" rel="noopener" href="https://solscan.io/token/' + encodeURIComponent(p.mint) + '">Solscan ↗</a>' +
      '<a class="btn" target="_blank" rel="noopener" href="https://www.geckoterminal.com/solana/pools/' + encodeURIComponent(p.poolAddress) + '">GeckoTerminal ↗</a>' +
      '<a class="btn" target="_blank" rel="noopener" href="https://jup.ag/tokens/' + encodeURIComponent(p.mint) + '">Jupiter ↗</a></div>';

    $('copyReport').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('reportBox').value); $('copyReport').textContent = 'Copied ✓'; }
      catch (e) { $('reportBox').select(); document.execCommand('copy'); $('copyReport').textContent = 'Copied ✓'; }
    });
    $('downloadReport').addEventListener('click', () => {
      const blob = new Blob([$('reportBox').value], { type: 'text/markdown' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'longtail-scout-' + (p.symbol.replace(/[^\w-]+/g, '') || 'pool') + '.md';
      a.click(); URL.revokeObjectURL(a.href);
    });

    // OHLCV (CoinGecko) — only with a key; demo mode explains instead of failing.
    if (apiConfig()) {
      cgFetch('/onchain/networks/solana/pools/' + encodeURIComponent(p.poolAddress) + '/ohlcv/hour?limit=24')
        .then((j) => {
          if (state.current !== p) return; // drawer moved on; drop stale result
          const list = (((j.data || {}).attributes) || {}).ohlcv_list || [];
          $('chartBox').innerHTML = '<canvas class="chart" id="ohlcvChart"></canvas><p class="muted">Hourly closes, last 24h · Data by CoinGecko API</p>';
          drawChart($('ohlcvChart'), list.slice().reverse());
        })
        .catch((e) => { if (state.current === p) $('chartBox').innerHTML = '<p class="muted">OHLCV unavailable: ' + esc(e.message) + '</p>'; });
    }

    // Solana verification always runs (public RPC, no key, no wallet).
    try {
      const oc = await verifyOnSolana(p);
      if (state.current !== p) return; // drawer moved on; drop stale result
      state.onchain = oc;
      // Fold verified authority risk into the score/flags/report. This only
      // runs on a successful RPC check, so a failed check never misjudges.
      const s2 = L.scorePool(p, oc);
      p._score = s2;
      $('scoreBox').innerHTML = scoreBoxHtml(s2) +
        '<p class="muted">Score updated with the on-chain authority check below.</p>';
      $('chainBox').innerHTML =
        '<p>' +
        '<span class="badge ok">' + esc(oc.program) + '</span>' +
        '<span class="badge ' + (oc.mintAuthority ? 'warn' : 'ok') + '">mint authority: ' + (oc.mintAuthority ? 'ACTIVE ⚠️' : 'revoked ✓') + '</span>' +
        '<span class="badge ' + (oc.freezeAuthority ? 'warn' : 'ok') + '">freeze authority: ' + (oc.freezeAuthority ? 'ACTIVE ⚠️' : 'revoked ✓') + '</span></p>' +
        '<table>' + row('Supply', oc.supplyUi) + row('Decimals', String(oc.decimals)) +
        (oc.topHolderShare !== null ? row('Largest account share', oc.topHolderShare + '% of supply') : '') +
        (oc.mintAuthority ? row('Mint authority', oc.mintAuthority) : '') +
        (oc.freezeAuthority ? row('Freeze authority', oc.freezeAuthority) : '') + '</table>' +
        (oc.mintAuthority ? '<p class="muted">An active mint authority means supply can still be inflated by that wallet — a classic long-tail rug vector.</p>' : '') +
        (oc.freezeAuthority ? '<p class="muted">An active freeze authority means that wallet can freeze token accounts.</p>' : '') +
        oc.notes.map((n) => '<p class="muted">' + esc(n) + '</p>').join('');
      $('reportBox').value = L.buildReport(p, s2, oc);
    } catch (e) {
      if (state.current === p)
        $('chainBox').innerHTML = '<p class="muted">Solana verification failed: ' + esc(e.message) + ' Market data and score above are unaffected (authority risk not scored without a successful check).</p>';
    }
  }

  function row(k, v) { return '<tr><td>' + esc(k) + '</td><td>' + esc(v) + '</td></tr>'; }

  /* ---------- wiring ---------- */
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
    t.classList.add('active');
    state.mode = t.dataset.mode;
    scan();
  }));
  ['minLiq', 'sortBy', 'search'].forEach((id) => $(id).addEventListener('input', render));
  $('rescan').addEventListener('click', scan);
  function closeDrawer() { $('drawer').hidden = true; state.current = null; }
  $('drawerClose').addEventListener('click', closeDrawer);
  $('drawer').addEventListener('click', (e) => { if (e.target === $('drawer')) closeDrawer(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  $('saveKey').addEventListener('click', () => {
    const key = $('apiKey').value.trim();
    if (key) {
      localStorage.setItem('ls_cg_key', key);
      localStorage.setItem('ls_cg_key_type', $('keyType').value);
      $('apiKey').value = '';
      $('keyHint').innerHTML = 'Key saved in this browser only. Scanning live Solana pools — <strong>Data by CoinGecko API</strong>. Clear it by connecting an empty key.';
    } else {
      localStorage.removeItem('ls_cg_key');
      $('keyHint').innerHTML = 'Key cleared. Back to <strong>Demo Mode</strong> snapshot.';
    }
    scan();
  });

  // Restore the saved key type so a Demo key is never re-saved as Pro.
  const savedKeyType = localStorage.getItem('ls_cg_key_type');
  if (savedKeyType === 'demo' || savedKeyType === 'pro') $('keyType').value = savedKeyType;
  if (apiConfig()) $('keyHint').innerHTML = 'A CoinGecko key is saved in this browser. Live scans are on — <strong>Data by CoinGecko API</strong>.';
  scan();
})();
