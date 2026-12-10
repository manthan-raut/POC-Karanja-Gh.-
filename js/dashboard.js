// js/dashboard.js
//
// Dashboard computed entirely from the register and the survey media index - no
// hard-coded figures. The ward filter scopes the KPIs, donuts, gauge and top list;
// the per-ward charts always compare all wards.

(function () {
  let charts = [];
  const PALETTE = ['#0A4259', '#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#14b8a6', '#64748b', '#ec4899'];

  /** Aggregate active (non-deleted) units, optionally for one ward. */
  function stats(ward) {
    const all = window.TaxDataService.getAll();
    const units = ward && ward !== 'All' ? all.filter(u => u.wardNo === ward) : all;
    const active = units.filter(u => u.status !== 'Deleted');
    const s = {
      units: active.length, deleted: units.length - active.length,
      demand: 0, alv: 0, rv: 0, paid: 0, builtUp: 0,
      status: { Assessed: 0, Unassessed: 0, Exempt: 0 },
      withPhoto: 0, withPlan: 0,
      taxes: Object.fromEntries(TAX_HEADS.map(h => [h.key, 0])),
      category: {}, zone: {}, construction: {}
    };
    active.forEach(u => {
      s.demand += u.totalTax; s.alv += u.alv; s.rv += u.rv; s.paid += u.paidAmount; s.builtUp += u.builtUpAreaSqFt;
      s.status[u.status] = (s.status[u.status] || 0) + 1;
      if (u.photos.length) s.withPhoto++;
      if (u.plans.length) s.withPlan++;
      TAX_HEADS.forEach(h => { s.taxes[h.key] += u.taxes[h.key] || 0; });
      const cat = u.category || 'Not recorded';
      s.category[cat] = (s.category[cat] || 0) + 1;
      const zone = u.zone ? `Zone ${u.zone}` : 'Not recorded';
      s.zone[zone] = (s.zone[zone] || 0) + 1;
      u.floors.forEach(f => { if (!f.openLand) s.construction[f.construction] = (s.construction[f.construction] || 0) + f.areaSqFt; });
    });
    s.top = active.slice().sort((a, b) => b.totalTax - a.totalTax).slice(0, 6);
    const notInRegister = (window.SUMMARY_STATS || {}).surveyedNotInRegister || [];
    s.notInRegister = ward && ward !== 'All' ? notInRegister.filter(x => x.wardNo === ward).length : notInRegister.length;
    return s;
  }

  const infrastructure = () => (window.SUMMARY_STATS || {}).infrastructure || {};
  const hasInfrastructure = () => Boolean(infrastructure().electricPoles);

  const currentWard = () => (document.getElementById('db-ward-filter') || {}).value || 'All';

  /** Top-n entries of a {label: value} map, the rest merged into "Other". */
  function topN(map, n) {
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
    const top = entries.slice(0, n);
    const rest = entries.slice(n).reduce((t, [, v]) => t + v, 0);
    if (rest) top.push(['Other', rest]);
    return top;
  }

  /** SVG paths of the ward polygons (equirectangular, true shape) for the hero map. */
  function wardMapSvg() {
    const wards = (window.WARDS_DATA || {}).features || [];
    if (!wards.length) return '';
    const rings = g => (g.type === 'Polygon' ? g.coordinates : g.coordinates.flat());
    const pts = wards.flatMap(f => rings(f.geometry).flat());
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.cos((minY + maxY) / 2 * Math.PI / 180);
    const W = 520, H = Math.round(W * (maxY - minY) / ((maxX - minX) * k));
    const path = g => rings(g).map(r => 'M' + r.map(p =>
      `${((p[0] - minX) / (maxX - minX) * W).toFixed(1)},${((maxY - p[1]) / (maxY - minY) * H).toFixed(1)}`).join('L') + 'Z').join('');
    return `<svg viewBox="-4 -4 ${W + 8} ${H + 8}" role="group" aria-label="Wards of ${esc(APP_CONFIG.shortName)} — click a ward to filter the dashboard">
      ${wards.map(f => {
        const w = String(f.properties.Ward_No);
        return `<path class="dbh-ward" data-ward="${esc(w)}" tabindex="0" role="button" aria-label="Ward ${esc(w)}" d="${path(f.geometry)}"><title>Ward ${esc(w)} · ${fmtNum(f.properties.totalProperties)} properties · ${fmtLakh(f.properties.totalTax)}</title></path>`;
      }).join('')}</svg>`;
  }

  function render() {
    const mount = document.getElementById('dashboard-mount');
    if (!mount) return;
    const card = (icon, title, sub, body, extra = '') => `
      <section class="db-card" ${extra}>
        <header class="db-card-header"><div>
          <h3 class="db-card-title"><i class="ph ${icon}" aria-hidden="true"></i> ${title}</h3>
          <div class="db-card-sub">${sub}</div>
        </div></header>
        ${body}
      </section>`;
    const sectionTitle = (title, sub) => `<div class="db-section-title"><h2>${title}</h2>${sub ? `<span>${sub}</span>` : ''}</div>`;

    mount.innerHTML = `
      <section class="dbh" aria-label="Overview">
        <div class="dbh-text">
          <div class="dbh-eyebrow"><span class="pulse-dot"></span> Property tax assessment register</div>
          <h1 class="dbh-title">${esc(APP_CONFIG.shortName)} Dashboard</h1>
          <p class="dbh-sub"><span lang="mr">${esc(APP_CONFIG.councilNameMr)}</span> · ${esc(APP_CONFIG.district)} district · ${portalWards().length} wards</p>
          <div class="dbh-controls">
            <label class="sr-only" for="db-ward-filter">Ward</label>
            <div class="dbh-select-wrap"><i class="ph ph-map-pin-area" aria-hidden="true"></i>
              <select id="db-ward-filter" class="dbh-select">${wardOptions(`All wards (1 – ${portalWards().length})`)}</select></div>
            <a href="#/map" class="dbh-btn" id="db-open-map"><i class="ph ph-map-trifold" aria-hidden="true"></i> Open GIS map</a>
          </div>
          <dl class="dbh-figures" id="db-hero-figures"></dl>
        </div>
        <figure class="dbh-map" id="db-hero-map">${wardMapSvg()}<figcaption>Click a ward to filter</figcaption></figure>
      </section>

      <div class="db-kpi-grid" id="db-kpis"></div>

      ${sectionTitle('Revenue', 'Annual demand and rateable value')}
      <div class="db-grid-row-2">
        <section class="db-card db-tax-card">
          <header class="db-card-header">
            <div>
              <h3 class="db-card-title"><i class="ph ph-chart-bar" aria-hidden="true"></i> Demand &amp; rateable value by ward</h3>
              <div class="db-card-sub">₹ lakh · all wards</div>
            </div>
            <div class="db-legend">
              <span class="db-legend-item"><span class="dot green"></span> Tax demand</span>
              <span class="db-legend-item"><span class="dot cyan"></span> Rateable value</span>
            </div>
          </header>
          <div class="db-chart-container" style="height:250px;"><canvas id="chart-ward-demand" aria-label="Tax demand and rateable value by ward" role="img"></canvas></div>
          <div class="monthly-tax-summary-strip" id="db-tax-strip"></div>
          <span id="db-total-demand" hidden></span>
        </section>
        ${card('ph-chart-donut', 'Demand by tax head', 'Share of the demand (selected ward)', `
          <div class="db-chart-container" style="height:190px;"><canvas id="chart-tax-heads" role="img" aria-label="Demand by tax head"></canvas>
            <div class="donut-center-info"><span class="val" id="db-heads-total">—</span><span class="lbl">Demand</span></div></div>
          <div class="db-donut-legend db-legend-2col" id="db-heads-legend"></div>`)}
      </div>

      ${sectionTitle('Assessment', 'Status, category, construction and zones of the selected ward')}
      <div class="db-grid-row-4">
        ${card('ph-target', 'Assessment status', 'Active properties', `
          <div class="db-gauge-wrap" style="height:115px;"><canvas id="chart-status-gauge" role="img" aria-label="Assessment status"></canvas>
            <div class="gauge-center-text"><span class="rate" id="db-gauge-rate">—</span><span class="sub">ASSESSED</span></div></div>
          <div class="db-fin-grid" id="db-status-grid"></div>`)}
        ${card('ph-buildings', 'Property category', 'Register category', `
          <div class="db-chart-container" style="height:150px;"><canvas id="chart-category" role="img" aria-label="Property category"></canvas>
            <div class="donut-center-info"><span class="val" id="db-category-total">—</span><span class="lbl">Properties</span></div></div>
          <div class="db-donut-legend" id="db-category-legend"></div>`)}
        ${card('ph-hammer', 'Construction type', 'Built-up area, sq.ft', `
          <div class="db-chart-container" style="height:220px;"><canvas id="chart-construction" role="img" aria-label="Construction type"></canvas></div>`)}
        ${card('ph-squares-four', 'Zones', 'Properties per assessment zone', `
          <div class="db-chart-container" style="height:220px;"><canvas id="chart-zones" role="img" aria-label="Zones"></canvas></div>`)}
      </div>

      ${sectionTitle('Survey & register', 'How completely the survey and the register cover each ward')}
      <div class="db-grid-row-2">
        ${card('ph-chart-bar-horizontal', 'Category by ward', 'Properties per ward, by register category', `
          <div class="db-chart-container" style="height:250px;"><canvas id="chart-category-ward" role="img" aria-label="Category by ward"></canvas></div>`)}
        ${card('ph-camera', 'Survey coverage by ward', '% of properties with a photo / plan · surveyed units missing from the register', `
          <div class="db-chart-container" style="height:250px;"><canvas id="chart-coverage" role="img" aria-label="Survey coverage by ward"></canvas></div>`)}
      </div>

      ${hasInfrastructure() ? `
      ${sectionTitle('Town assets', 'GIS survey of the development-plan area (Karanja_Ghadge.gdb)')}
      <div class="db-grid-row-2">
        ${card('ph-lightbulb', 'Electric poles &amp; streetlights by ward', 'Poles inside each ward boundary · public wells', `
          <div class="db-chart-container" style="height:250px;"><canvas id="chart-ward-assets" role="img" aria-label="Electric poles and streetlights by ward"></canvas></div>`)}
        ${card('ph-road-horizon', 'Assets at a glance', 'Counts and areas from the GIS layers', `<div class="db-assets-grid" id="db-assets"></div>`)}
      </div>` : ''}

      ${sectionTitle('Wards & properties', 'Click a ward row to filter, or open a property')}
      <div class="db-grid-row-2 db-row-wards">
        <section class="db-card">
          <header class="db-card-header"><div>
            <h3 class="db-card-title"><i class="ph ph-list-numbers" aria-hidden="true"></i> Ward assessment breakdown</h3>
            <div class="db-card-sub">Assessed share, demand and buildings per ward</div></div></header>
          <div class="db-table-wrap"><table class="db-ward-table" id="db-ward-list"></table></div>
        </section>
        <section class="db-card">
          <header class="db-card-header">
            <div><h3 class="db-card-title"><i class="ph ph-receipt" aria-hidden="true"></i> Highest tax demand</h3>
              <div class="db-card-sub">Top properties · click to open</div></div>
            <span class="db-badge blue" id="db-top-scope">All wards</span>
          </header>
          <div class="tx-history-list" id="db-top-list"></div>
        </section>
      </div>`;

    const filter = document.getElementById('db-ward-filter');
    const setWard = w => { filter.value = w; update(); };
    filter.addEventListener('change', update);
    // Hero map and ward table set the filter (click again on the same ward = all wards)
    const pick = e => {
      const el = e.target.closest('[data-ward]');
      if (el) setWard(filter.value === el.dataset.ward ? 'All' : el.dataset.ward);
    };
    ['db-hero-map', 'db-ward-list'].forEach(id => {
      const el = document.getElementById(id);
      el.addEventListener('click', pick);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
    });
    document.getElementById('db-top-list').addEventListener('click', e => {
      const item = e.target.closest('[data-id]');
      if (item) window.openPropertyModal(item.dataset.id);
    });
    update();
  }

  function update() {
    const ward = currentWard();
    const s = stats(ward);
    const all = ward === 'All';
    const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
    const wt = (window.SUMMARY_STATS || {}).wardTotals || {};
    const wardFeature = w => (((window.WARDS_DATA || {}).features || []).find(f => String(f.properties.Ward_No) === w) || {}).properties || {};
    const assessedPct = fmtPct(s.status.Assessed, s.units);

    // Hero: scope figures + highlighted ward on the mini map
    const scopeArea = all ? portalWards().reduce((t, w) => t + (wardFeature(w).areaHa || 0), 0) : wardFeature(ward).areaHa || 0;
    const scopeBuildings = all ? portalWards().reduce((t, w) => t + (wardFeature(w).buildings || 0), 0) : wardFeature(ward).buildings || 0;
    const fig = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    set('db-hero-figures', [
      fig(all ? 'Scope' : 'Selected', all ? `All ${portalWards().length} wards` : `Ward ${esc(ward)}`),
      fig('Area', scopeArea ? `${fmtNum(scopeArea, 1)} ha` : '—'),
      fig('Buildings on map', scopeBuildings ? fmtNum(scopeBuildings) : '—'),
      fig('Tax demand', fmtLakh(s.demand))
    ].join(''));
    document.querySelectorAll('#db-hero-map .dbh-ward').forEach(p => {
      const on = p.dataset.ward === ward;
      p.classList.toggle('active', on);
      p.classList.toggle('dim', !all && !on);
      p.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    const kpi = (icon, color, value, label, sub, bar) => `
      <div class="db-kpi-card">
        <div class="db-kpi-head"><span class="db-kpi-icon ${color}"><i class="ph ${icon}" aria-hidden="true"></i></span><span class="db-kpi-lbl">${label}</span></div>
        <div class="db-kpi-val">${value}</div>
        ${bar !== undefined ? `<div class="db-kpi-bar ${color}"><span style="width:${Math.min(100, bar)}%"></span></div>` : ''}
        <div class="db-kpi-sub">${sub}</div>
      </div>`;
    set('db-kpis', [
      kpi('ph-buildings', 'blue', fmtNum(s.units), 'Active properties', `${fmtNum(s.deleted)} register entries marked deleted`),
      kpi('ph-currency-inr', 'emerald', fmtLakh(s.demand), 'Annual tax demand', s.paid ? `${fmtLakh(s.paid)} paid (imported)` : 'No payments imported yet'),
      kpi('ph-scales', 'purple', fmtLakh(s.rv), 'Rateable value', `ALV ${fmtLakh(s.alv)}`),
      kpi('ph-check-circle', 'teal', assessedPct + '%', 'Assessed', `${fmtNum(s.status.Assessed)} of ${fmtNum(s.units)} with a tax demand`, +assessedPct),
      kpi('ph-camera', 'orange', fmtPct(s.withPhoto, s.units) + '%', 'With survey photo', `${fmtNum(s.withPlan)} with a plan`, +fmtPct(s.withPhoto, s.units)),
      kpi('ph-warning-circle', 'amber', fmtNum(s.notInRegister), 'Surveyed, not in register', 'Units with photos/plans but no register row')
    ].join(''));

    set('db-total-demand', fmtLakh(s.demand));
    const strip = (label, value) => `<div class="mt-stat"><span class="mt-lbl">${label}</span><span class="mt-val">${value}</span></div>`;
    set('db-tax-strip', [
      strip(all ? 'Tax demand' : `Ward ${esc(ward)} demand`, fmtLakh(s.demand)),
      strip('Rateable value', fmtLakh(s.rv)),
      strip('Built-up area', `${fmtNum(s.builtUp / 1e5, 2)} L sq.ft`),
      strip('Avg demand / property', fmtMoney(s.units ? s.demand / s.units : 0))
    ].join(''));

    set('db-gauge-rate', assessedPct + '%');
    const fin = (label, value, cls) => `<div class="db-fin-stat"><span class="fin-stat-lbl"><span class="dot ${cls}"></span>${label}</span><span class="fin-stat-val">${fmtNum(value)}</span></div>`;
    set('db-status-grid', fin('Assessed', s.status.Assessed, 'ok') + fin('Unassessed', s.status.Unassessed, 'none') + fin('Exempt', s.status.Exempt, 'ex'));

    // Ward table (always all wards; the selected one is highlighted)
    const maxTax = Math.max(1, ...portalWards().map(w => (wt[w] || {}).totalTax || 0));
    set('db-ward-list', `
      <thead><tr><th scope="col">Ward</th><th scope="col" class="num">Properties</th><th scope="col">Assessed</th><th scope="col">Tax demand</th><th scope="col" class="num">Buildings</th></tr></thead>
      <tbody>${portalWards().map(w => {
        const t = wt[w] || {};
        const f = wardFeature(w);
        const pct = fmtPct(t.assessedCount, t.totalProperties);
        return `<tr data-ward="${esc(w)}" tabindex="0" class="${w === ward ? 'active' : ''}" aria-selected="${w === ward}" title="Filter the dashboard to ward ${esc(w)}">
          <th scope="row"><span class="wt-chip">${esc(w)}</span>${f.areaHa ? `<span class="wt-area">${fmtNum(f.areaHa, 1)} ha</span>` : ''}</th>
          <td class="num">${fmtNum(t.totalProperties)}</td>
          <td><div class="wt-bar"><span style="width:${pct}%"></span></div><span class="wt-pct">${pct}%</span></td>
          <td><div class="wt-bar money"><span style="width:${((t.totalTax || 0) / maxTax * 100).toFixed(1)}%"></span></div><span class="wt-pct">${fmtLakh(t.totalTax)}</span></td>
          <td class="num">${f.buildings ? fmtNum(f.buildings) : '—'}</td>
        </tr>`;
      }).join('')}</tbody>`);

    if (hasInfrastructure()) {
      const inf = infrastructure();
      const ha = sqm => `${fmtNum(sqm / 10000, 1)} ha`;
      const cell = (icon, label, value) => `<div class="db-asset"><i class="ph ${icon}" aria-hidden="true"></i><span>${esc(label)}</span><strong>${value}</strong></div>`;
      const roads = Object.entries(inf.roads || {});
      const ob = inf.openBuildings || {};
      const water = Object.values(inf.waterbodies || {});
      set('db-assets', [
        ...(ob.count ? [cell('ph-house-line', 'Buildings (AI-detected)', `${fmtNum(ob.count)} · ${ha(ob.areaSqM)}`)] : []),
        cell('ph-lightning', 'Electric poles', fmtNum(inf.electricPoles)),
        cell('ph-lightbulb', 'With streetlight', `${fmtNum(inf.streetlights)} (${fmtPct(inf.streetlights, inf.electricPoles)}%)`),
        ...Object.entries(inf.lightTypes || {}).filter(([k]) => k !== 'Not recorded').map(([k, v]) => cell('ph-lamp', `${k} lights`, fmtNum(v))),
        ...Object.entries(inf.wells || {}).map(([k, v]) => cell('ph-drop', `${k}s`, fmtNum(v))),
        ...roads.map(([k, v]) => cell('ph-road-horizon', `${k}s`, `${fmtNum(v.count)} · ${ha(v.areaSqM)}`)),
        cell('ph-waves', 'Water bodies', `${fmtNum(water.reduce((t, v) => t + v.count, 0))} · ${ha(water.reduce((t, v) => t + v.areaSqM, 0))}`)
      ].join(''));
    }

    set('db-top-scope', all ? 'All wards' : `Ward ${esc(ward)}`);
    set('db-top-list', s.top.map((u, i) => `
      <button type="button" class="db-top-item" data-id="${esc(u.propertyId)}" title="Open property details">
        <span class="db-top-rank">${i + 1}</span>
        <span class="db-top-main">
          <span class="db-top-name">${esc(u.ownerName || u.shopBuildingName || 'Owner not recorded')}</span>
          <span class="db-top-meta">${esc(unitTitle(u))}${u.category ? ' · ' + esc(u.category) : ''}${u.primaryUse ? ' · ' + esc(u.primaryUse) : ''}</span>
        </span>
        <span class="db-top-amt">${fmtMoney(u.totalTax)}<small>demand / yr</small></span>
        <i class="ph ph-caret-right" aria-hidden="true"></i>
      </button>`).join('') || '<div class="db-empty">No assessed properties.</div>');

    drawCharts(s);
  }

  function drawCharts(s) {
    if (typeof Chart === 'undefined') {
      log.warn('Dashboard', 'Chart.js did not load - charts skipped.');
      return;
    }
    charts.forEach(c => c.destroy());
    charts = [];
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 11.5;
    Chart.defaults.color = '#64748b';

    const add = (id, config) => {
      const el = document.getElementById(id);
      if (el) charts.push(new Chart(el, config));
    };
    const legendBottom = { position: 'bottom', labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'rectRounded', font: { size: 11.5, weight: '600' }, color: '#475569', padding: 12 } };
    const gridY = { grid: { color: 'rgba(241,245,249,0.8)' }, ticks: { font: { size: 11 } }, border: { display: false } };
    const gridX = { grid: { display: false }, ticks: { font: { size: 11, weight: 600 } }, border: { display: false } };
    const base = { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false } };
    Chart.defaults.plugins.tooltip.backgroundColor = '#0b2f4e';
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.cornerRadius = 8;
    Chart.defaults.plugins.tooltip.titleFont = { weight: '700' };
    const wards = portalWards();
    const wardLabels = wards.map(w => `W${w}`);
    const summary = window.SUMMARY_STATS || {};
    const wt = summary.wardTotals || {};
    // Per-ward bar colours: the selected ward stays strong, the others fade
    const sel = currentWard();
    const hl = color => (sel === 'All' ? color : wards.map(w => (w === sel ? color : color + '40')));

    const donut = (id, entries, legendId, totalId, totalText, fmt) => {
      add(id, { type: 'doughnut',
        data: { labels: entries.map(e => e[0]), datasets: [{ data: entries.map(e => e[1]), backgroundColor: PALETTE, borderWidth: 2, borderColor: '#fff' }] },
        options: { ...base, cutout: '72%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${c.label}: ${fmt(c.parsed)}` } } } } });
      const total = entries.reduce((t, e) => t + e[1], 0);
      document.getElementById(totalId).textContent = totalText;
      document.getElementById(legendId).innerHTML = entries.map(([name, v], i) =>
        `<div class="donut-leg-item"><span class="dot" style="background:${PALETTE[i % PALETTE.length]};"></span> ${esc(name)} <b>${fmtPct(v, total)}%</b></div>`).join('');
    };

    // 1. Ward-wise demand & RV
    add('chart-ward-demand', { type: 'bar',
      data: { labels: wardLabels, datasets: [
        { label: 'Tax demand (₹ L)', data: wards.map(w => +((wt[w] || {}).totalTax / 1e5 || 0).toFixed(2)), backgroundColor: hl('#10b981'), borderRadius: 4, maxBarThickness: 26, yAxisID: 'y' },
        { label: 'Rateable value (₹ L)', data: wards.map(w => +((wt[w] || {}).totalRv / 1e5 || 0).toFixed(2)), backgroundColor: hl('#0284c7'), borderRadius: 4, maxBarThickness: 26, yAxisID: 'y1' }] },
      options: { ...base, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ₹${c.parsed.y} L` } } },
        scales: { x: gridX, y: { ...gridY, ticks: { color: '#10b981', callback: v => '₹' + v + 'L' } }, y1: { position: 'right', grid: { display: false }, ticks: { color: '#0284c7', callback: v => '₹' + v + 'L' } } } } });

    // 2. Tax heads
    const heads = TAX_HEADS.map(h => [h.label, Math.round(s.taxes[h.key])]).filter(e => e[1] > 0);
    donut('chart-tax-heads', heads, 'db-heads-legend', 'db-heads-total', fmtLakh(s.demand), fmtMoney);

    // 3. Status gauge
    add('chart-status-gauge', { type: 'doughnut',
      data: { labels: ['Assessed', 'Unassessed', 'Exempt'], datasets: [{ data: [s.status.Assessed, s.status.Unassessed, s.status.Exempt], backgroundColor: ['#10b981', '#e2e8f0', '#a5b4fc'], borderWidth: 0, circumference: 180, rotation: 270 }] },
      options: { ...base, cutout: '80%', plugins: { legend: { display: false } } } });

    // 4. Category
    donut('chart-category', topN(s.category, 5), 'db-category-legend', 'db-category-total', fmtNum(s.units), v => fmtNum(v));

    // 5. Construction type by built-up area
    const construction = topN(s.construction, 6);
    add('chart-construction', { type: 'bar',
      data: { labels: construction.map(e => e[0]), datasets: [{ data: construction.map(e => Math.round(e[1])), backgroundColor: PALETTE, borderRadius: 4, maxBarThickness: 18 }] },
      options: { ...base, indexAxis: 'y', plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${fmtNum(c.parsed.x)} sq.ft` } } },
        scales: { x: { ...gridY, ticks: { maxTicksLimit: 5, callback: v => v >= 1e5 ? fmtNum(v / 1e5, 1) + 'L' : fmtNum(v / 1000) + 'k' } }, y: { grid: { display: false }, ticks: { font: { size: 11 } } } } } });

    // 6. Zones
    const zones = Object.entries(s.zone).sort();
    add('chart-zones', { type: 'bar',
      data: { labels: zones.map(e => e[0]), datasets: [{ data: zones.map(e => e[1]), backgroundColor: ['#0A4259', '#0ea5e9', '#10b981', '#94a3b8'], borderRadius: 5, maxBarThickness: 40 }] },
      options: { ...base, plugins: { legend: { display: false } }, scales: { x: gridX, y: gridY } } });

    // 7. Category by ward (top 3 council-wide categories + other)
    const wardCat = summary.wardCategory || {};
    const mainCats = Object.keys(summary.categoryCounts || {}).slice(0, 3);
    add('chart-category-ward', { type: 'bar',
      data: { labels: wardLabels, datasets: [
        ...mainCats.map((c, i) => ({ label: c, data: wards.map(w => (wardCat[w] || {})[c] || 0), backgroundColor: PALETTE[i], borderRadius: 3, maxBarThickness: 24 })),
        { label: 'Other', data: wards.map(w => Object.entries(wardCat[w] || {}).filter(([k]) => !mainCats.includes(k)).reduce((t, [, v]) => t + v, 0)), backgroundColor: '#cbd5e1', borderRadius: 3, maxBarThickness: 24 }] },
      options: { ...base, plugins: { legend: legendBottom }, scales: { x: { stacked: true, ...gridX }, y: { stacked: true, ...gridY } } } });

    // 8. Survey coverage by ward
    const missing = {};
    (summary.surveyedNotInRegister || []).forEach(x => { missing[x.wardNo] = (missing[x.wardNo] || 0) + 1; });
    add('chart-coverage', { type: 'bar',
      data: { labels: wardLabels, datasets: [
        { label: 'With photo %', data: wards.map(w => +fmtPct((wt[w] || {}).withPhoto, (wt[w] || {}).totalProperties)), backgroundColor: '#f59e0b', borderRadius: 3, maxBarThickness: 14, yAxisID: 'y' },
        { label: 'With plan %', data: wards.map(w => +fmtPct((wt[w] || {}).withPlan, (wt[w] || {}).totalProperties)), backgroundColor: '#0284c7', borderRadius: 3, maxBarThickness: 14, yAxisID: 'y' },
        { label: 'Surveyed, not in register', type: 'line', data: wards.map(w => missing[w] || 0), borderColor: '#ef4444', backgroundColor: '#ef4444', pointRadius: 3, yAxisID: 'y1' }] },
      options: { ...base, plugins: { legend: legendBottom },
        scales: { x: gridX, y: { ...gridY, min: 0, max: 100, ticks: { callback: v => v + '%' } }, y1: { position: 'right', grid: { display: false }, ticks: { color: '#ef4444' } } } } });

    // 9. Electric poles / streetlights / public wells by ward (GIS survey)
    if (hasInfrastructure()) {
      const infra = w => (wt[w] || {}).infrastructure || {};
      add('chart-ward-assets', { type: 'bar',
        data: { labels: wardLabels, datasets: [
          { label: 'Poles with streetlight', data: wards.map(w => infra(w).streetlights || 0), backgroundColor: '#f59e0b', borderRadius: 3, maxBarThickness: 24, stack: 'poles' },
          { label: 'Poles without streetlight', data: wards.map(w => (infra(w).electricPoles || 0) - (infra(w).streetlights || 0)), backgroundColor: '#cbd5e1', borderRadius: 3, maxBarThickness: 24, stack: 'poles' },
          { label: 'Public wells', type: 'line', data: wards.map(w => infra(w).publicWells || 0), borderColor: '#0284c7', backgroundColor: '#0284c7', pointRadius: 3, yAxisID: 'y1' }] },
        options: { ...base, plugins: { legend: legendBottom },
          scales: { x: { stacked: true, ...gridX }, y: { stacked: true, ...gridY }, y1: { position: 'right', grid: { display: false }, ticks: { color: '#0284c7', precision: 0 } } } } });
    }
  }

  Router.register('dashboard', render);
})();
