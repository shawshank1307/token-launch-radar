// Offline interactive dashboard for Token Launch Radar.
// Reads window.RADAR generated from /input/snapshot.json; supports live sandbox recalibration,
// filtering, sorting, live-token peer comps, and concrete per-protocol farm playbooks.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;

  var state = {
    tab: 'all', // 'all' | 'watchlist' | 'early' | 'live'
    q: '',
    cat: 'all',
    chain: 'all',
    minTvl: 0,
    sortKey: 'implied_value_usd',
    sortDir: -1,
    selectedSlug: DATA.rows[0] ? DATA.rows[0].slug : null,
    growthWeight: DATA.config.growth_weight,
    multichainBoost: DATA.config.multichain_boost,
    maturityFloor: DATA.config.maturity_floor,
  };

  var usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usdFmt.format(n);
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function recalcRow(r) {
    var boundedGrowth = clamp(r.change_7d === null ? 0 : r.change_7d, -45, 120);
    var mom = 1 + (boundedGrowth / 100) * state.growthWeight;
    var effAge = r.age_days === null ? DATA.config.unknown_age_days : r.age_days;
    var span = 1 - state.maturityFloor;
    var mat = state.maturityFloor + (clamp(effAge, 0, DATA.config.maturity_cap_days) / DATA.config.maturity_cap_days) * span;
    var ch = 1 + Math.min(Math.max(r.chains.length - 1, 0), 8) * state.multichainBoost;
    var implied = Math.max(1, Math.round(r.tvl_usd * r.peer_multiple * mom * mat * ch));
    return Object.assign({}, r, {
      momentum_mult: Math.round(mom * 1000) / 1000,
      maturity_mult: Math.round(mat * 1000) / 1000,
      chain_mult: Math.round(ch * 1000) / 1000,
      implied_value_usd: implied,
      band_low_usd: Math.max(1, Math.round(implied * 0.65)),
      band_high_usd: Math.max(2, Math.round(implied * 1.45)),
    });
  }

  function getPreTokenRows() {
    return DATA.rows.map(recalcRow);
  }

  function populateDropdowns() {
    var cats = new Set();
    var chains = new Set();
    DATA.rows.forEach(function (r) {
      cats.add(r.category);
      r.chains.forEach(function (c) { chains.add(c); });
    });
    var catSel = document.getElementById('catFilter');
    Array.from(cats).sort().forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      catSel.appendChild(opt);
    });
    var chainSel = document.getElementById('chainFilter');
    Array.from(chains).sort().forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      chainSel.appendChild(opt);
    });
  }

  function renderMetaAndKpis(rows) {
    document.getElementById('metaPills').innerHTML =
      '<span class="pill">Snapshot: ' + esc(DATA.as_of) + '</span>' +
      '<span class="pill">Watchlist Floor: ' + fmtUsd(DATA.floor_usd) + '</span>' +
      '<span class="pill">Global Peer Median: ' + DATA.global_median_multiple.toFixed(2) + 'x TVL</span>';

    var totalImplied = rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var totalTvl = rows.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
    var top = rows.slice().sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd; })[0];

    document.getElementById('kpiStrip').innerHTML =
      '<div class="kpi-card"><div class="kpi-label">Filtered Protocols</div><div class="kpi-value">' + rows.length + '</div><div class="kpi-sub">' + DATA.watchlist_count + ' watchlist · ' + DATA.early_count + ' early</div></div>' +
      '<div class="kpi-card amber"><div class="kpi-label">Top Implied Launch</div><div class="kpi-value">' + (top ? fmtUsd(top.implied_value_usd) : 'n/a') + '</div><div class="kpi-sub">' + (top ? esc(top.name) : '') + '</div></div>' +
      '<div class="kpi-card emerald"><div class="kpi-label">Combined Implied Cap</div><div class="kpi-value">' + fmtUsd(totalImplied) + '</div><div class="kpi-sub">Across displayed pre-token set</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">Tracked Pre-Token TVL</div><div class="kpi-value">' + fmtUsd(totalTvl) + '</div><div class="kpi-sub">No token recorded on DefiLlama</div></div>' +
      '<div class="kpi-card purple"><div class="kpi-label">Live Token Comps</div><div class="kpi-value">' + DATA.live_count + '</div><div class="kpi-sub">Calibrating sector multiples</div></div>';
  }

  function renderTabs() {
    var tabs = [
      ['all', 'All Pre-Token (' + DATA.rows.length + ')'],
      ['watchlist', 'Watchlist ≥$50M (' + DATA.watchlist_count + ')'],
      ['early', 'Early Radar <$50M (' + DATA.early_count + ')'],
      ['live', 'Live Token Comps (' + DATA.live_count + ')'],
    ];
    var wrap = document.getElementById('scopeTabs');
    wrap.innerHTML = '';
    tabs.forEach(function (t) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'tab-btn' + (state.tab === t[0] ? ' active' : '');
      b.textContent = t[1];
      b.onclick = function () {
        state.tab = t[0];
        render();
      };
      wrap.appendChild(b);
    });
  }

  function getFilteredRows() {
    var q = state.q.trim().toLowerCase();
    if (state.tab === 'live') {
      return DATA.live.filter(function (r) {
        if (state.cat !== 'all' && (r.category || 'Uncategorized') !== state.cat) return false;
        if (state.chain !== 'all' && r.chains.indexOf(state.chain) === -1) return false;
        if (r.tvl_usd < state.minTvl) return false;
        if (q && (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) === -1) return false;
        return true;
      });
    }

    return getPreTokenRows().filter(function (r) {
      if (state.tab === 'watchlist' && !r.watchlist) return false;
      if (state.tab === 'early' && r.watchlist) return false;
      if (state.cat !== 'all' && r.category !== state.cat) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) === -1) return false;
      if (r.tvl_usd < state.minTvl) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) === -1) return false;
      return true;
    }).sort(function (a, b) {
      var k = state.sortKey;
      var va = a[k] === null || a[k] === undefined ? -1e18 : a[k];
      var vb = b[k] === null || b[k] === undefined ? -1e18 : b[k];
      if (typeof va === 'string') return va.localeCompare(vb) * state.sortDir;
      return (va - vb) * state.sortDir || a.rank - b.rank;
    });
  }

  function renderTable(rows) {
    var thead = document.getElementById('tableHead');
    var tbody = document.getElementById('tableBody');

    if (state.tab === 'live') {
      thead.innerHTML = '<tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market Cap</th><th class="num">MCAP/TVL</th><th class="num">7d TVL</th></tr>';
      tbody.innerHTML = rows.slice(0, 30).map(function (r) {
        var cls = (r.change_7d || 0) >= 0 ? 'pos' : 'neg';
        return '<tr>' +
          '<td><div class="proto-name">' + esc(r.name) + ' <span class="badge badge-live">LIVE TOKEN</span></div><div class="proto-sub">' + esc(r.chains.slice(0, 3).join(', ')) + '</div></td>' +
          '<td>' + esc(r.category || 'Uncategorized') + '</td>' +
          '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
          '<td class="num">' + fmtUsd(r.mcap_usd) + '</td>' +
          '<td class="num">' + r.mcap_tvl_ratio.toFixed(2) + 'x</td>' +
          '<td class="num ' + cls + '">' + fmtPct(r.change_7d) + '</td>' +
          '</tr>';
      }).join('');
      return;
    }

    var cols = [
      ['rank', '#', false],
      ['name', 'Protocol', false],
      ['category', 'Sector', false],
      ['tvl_usd', 'TVL', true],
      ['change_7d', '7d', true],
      ['peer_multiple', 'Peer Mult', true],
      ['implied_value_usd', 'Implied Val', true],
      ['opportunity_score', 'Score', true],
    ];
    thead.innerHTML = '<tr>' + cols.map(function (c) {
      var arrow = state.sortKey === c[0] ? (state.sortDir === -1 ? ' ▼' : ' ▲') : '';
      return '<th data-sort="' + c[0] + '"' + (c[2] ? ' class="num"' : '') + '>' + c[1] + arrow + '</th>';
    }).join('') + '</tr>';

    Array.from(thead.querySelectorAll('th')).forEach(function (th) {
      th.onclick = function () {
        var key = th.getAttribute('data-sort');
        if (state.sortKey === key) state.sortDir *= -1;
        else { state.sortKey = key; state.sortDir = key === 'rank' || key === 'name' || key === 'category' ? 1 : -1; }
        render();
      };
    });

    var visible = rows.slice(0, 18);
    if (visible.length > 0 && !visible.some(function (r) { return r.slug === state.selectedSlug; })) {
      state.selectedSlug = visible[0].slug;
    }

    tbody.innerHTML = visible.map(function (r) {
      var sel = r.slug === state.selectedSlug ? ' selected' : '';
      var badge = r.watchlist ? '<span class="badge badge-wl">WATCHLIST</span>' : '<span class="badge badge-early">EARLY</span>';
      var chgCls = (r.change_7d || 0) >= 0 ? 'pos' : 'neg';
      return '<tr class="' + sel + '" data-slug="' + esc(r.slug) + '">' +
        '<td>' + r.rank + '</td>' +
        '<td><div class="proto-name">' + esc(r.name) + ' ' + badge + '</div><div class="proto-sub">' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>' +
        '<td>' + esc(r.category) + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num ' + chgCls + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num">' + r.peer_multiple.toFixed(2) + 'x</td>' +
        '<td class="num"><strong>' + fmtUsd(r.implied_value_usd) + '</strong></td>' +
        '<td class="num"><span class="badge badge-early">' + r.opportunity_score + '</span></td>' +
        '</tr>';
    }).join('');

    Array.from(tbody.querySelectorAll('tr')).forEach(function (tr) {
      tr.onclick = function () {
        state.selectedSlug = tr.getAttribute('data-slug');
        render();
      };
    });
  }

  function parseStep(text) {
    var m = text.match(/^(.*?)\s*Cost:\s*([^.]*)\.\s*Time:\s*([^.]*)\.?$/);
    if (!m) return { body: text, cost: null, time: null };
    return { body: m[1], cost: m[2], time: m[3] };
  }

  function renderDetail(rows) {
    var pane = document.getElementById('detailPane');
    if (state.tab === 'live') {
      pane.innerHTML = '<div class="d-head"><div><h2>Live Token Benchmarks</h2><div class="d-note">These protocols already trade and calibrate sector MCAP/TVL multiples. Switch back to Pre-Token tabs to inspect farm plans.</div></div></div>';
      return;
    }

    var row = rows.find(function (r) { return r.slug === state.selectedSlug; }) || rows[0];
    if (!row) {
      pane.innerHTML = '<div class="d-note">No protocols match the current filters.</div>';
      return;
    }

    var peer = DATA.peers[row.category];
    var peerHtml = peer && peer.top_peers.length > 0
      ? peer.top_peers.map(function (p) {
          return '<div class="peer-row"><span>' + esc(p.name) + ' (TVL ' + fmtUsd(p.tvl_usd) + ')</span><strong>MCAP ' + fmtUsd(p.mcap_usd) + ' (' + p.ratio.toFixed(2) + 'x)</strong></div>';
        }).join('')
      : '<div class="d-note">Using global median multiple (' + DATA.global_median_multiple.toFixed(2) + 'x) due to sparse sector peers.</div>';

    var stepsHtml = row.farm_steps.map(function (s, idx) {
      var parsed = parseStep(s);
      return '<li><span class="step-num">' + (idx + 1) + '.</span>' + esc(parsed.body) +
        (parsed.cost || parsed.time
          ? '<div class="step-tags">' + (parsed.cost ? '<span class="tag">Cost: ' + esc(parsed.cost) + '</span>' : '') + (parsed.time ? '<span class="tag">Time: ' + esc(parsed.time) + '</span>' : '') + '</div>'
          : '') +
        '</li>';
    }).join('');

    pane.innerHTML =
      '<div class="d-head">' +
        '<div><h2>' + esc(row.name) + '</h2><div class="d-note">' + esc(row.category) + ' · ' + esc(row.chains.join(', ')) + ' · Listed ' + esc(row.listed_at || 'unknown') + '</div></div>' +
        '<span class="badge ' + (row.watchlist ? 'badge-wl' : 'badge-early') + '">' + (row.watchlist ? 'WATCHLIST ≥$50M' : 'EARLY RADAR') + '</span>' +
      '</div>' +
      '<div class="val-box">' +
        '<div class="kpi-label">Implied Launch Valuation &amp; Range (No Token Recorded on DefiLlama)</div>' +
        '<div class="val-grid">' +
          '<div class="val-stat"><span>Bear (0.65x)</span><strong>' + fmtUsd(row.band_low_usd) + '</strong></div>' +
          '<div class="val-stat"><span>Base Model</span><strong style="color:#38bdf8">' + fmtUsd(row.implied_value_usd) + '</strong></div>' +
          '<div class="val-stat"><span>Bull (1.45x)</span><strong>' + fmtUsd(row.band_high_usd) + '</strong></div>' +
        '</div>' +
        '<div class="formula-line">TVL ' + fmtUsd(row.tvl_usd) + ' × Peer ' + row.peer_multiple.toFixed(2) + 'x × Mom ' + row.momentum_mult.toFixed(2) + ' × Mat ' + row.maturity_mult.toFixed(2) + ' × Chain ' + row.chain_mult.toFixed(2) + '</div>' +
      '</div>' +
      '<div><div class="kpi-label" style="margin-bottom:6px">Sector Live-Token Peer Comps (' + esc(row.category) + ')</div><div class="peer-list">' + peerHtml + '</div></div>' +
      '<div><div class="kpi-label" style="margin-bottom:6px">Actionable Farm Playbook (Cost &amp; Time Per Step)</div><ol class="steps-list">' + stepsHtml + '</ol></div>';
  }

  function render() {
    renderTabs();
    var filtered = getFilteredRows();
    renderMetaAndKpis(state.tab === 'live' ? getPreTokenRows() : filtered);
    renderTable(filtered);
    renderDetail(filtered);
  }

  function wireControls() {
    document.getElementById('searchBox').addEventListener('input', function (e) { state.q = e.target.value; render(); });
    document.getElementById('catFilter').addEventListener('change', function (e) { state.cat = e.target.value; render(); });
    document.getElementById('chainFilter').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
    document.getElementById('minTvlFilter').addEventListener('change', function (e) { state.minTvl = Number(e.target.value) || 0; render(); });

    document.getElementById('rngGrowth').addEventListener('input', function (e) {
      state.growthWeight = Number(e.target.value);
      document.getElementById('lblGrowth').textContent = state.growthWeight.toFixed(2);
      render();
    });
    document.getElementById('rngChain').addEventListener('input', function (e) {
      state.multichainBoost = Number(e.target.value);
      document.getElementById('lblChain').textContent = (state.multichainBoost * 100).toFixed(1) + '%';
      render();
    });
    document.getElementById('rngMat').addEventListener('input', function (e) {
      state.maturityFloor = Number(e.target.value);
      document.getElementById('lblMat').textContent = state.maturityFloor.toFixed(2);
      render();
    });
    document.getElementById('btnResetModel').addEventListener('click', function () {
      state.growthWeight = DATA.config.growth_weight;
      state.multichainBoost = DATA.config.multichain_boost;
      state.maturityFloor = DATA.config.maturity_floor;
      document.getElementById('rngGrowth').value = String(state.growthWeight);
      document.getElementById('rngChain').value = String(state.multichainBoost);
      document.getElementById('rngMat').value = String(state.maturityFloor);
      document.getElementById('lblGrowth').textContent = state.growthWeight.toFixed(2);
      document.getElementById('lblChain').textContent = (state.multichainBoost * 100).toFixed(1) + '%';
      document.getElementById('lblMat').textContent = state.maturityFloor.toFixed(2);
      render();
    });
  }

  function applyQueryShot() {
    var p = new URLSearchParams(window.location.search);
    var shot = p.get('shot');
    if (!shot) return;
    if (shot === 'detail') {
      state.selectedSlug = p.get('slug') || 'gauntlet';
      var ws = document.querySelector('.workspace');
      if (ws) ws.classList.add('detail-focus');
    } else if (shot === 'filtered') {
      state.tab = p.get('tab') || 'early';
      if (p.get('cat')) {
        state.cat = p.get('cat');
        document.getElementById('catFilter').value = state.cat;
      }
      if (p.get('chain')) {
        state.chain = p.get('chain');
        document.getElementById('chainFilter').value = state.chain;
      }
    }
  }

  populateDropdowns();
  wireControls();
  applyQueryShot();
  render();
})();
