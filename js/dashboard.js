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

  function render() {
    const mount = document.getElementById('dashboard-mount');
    if (!mount) return;
    const card = (icon, title, sub, body, extra = '') => `
      <div class="db-card" ${extra}>
        <div class="db-card-header"><div>
          <div class="db-card-title"><i class="ph ${icon}"></i> ${title}</div>
          <div class="db-card-sub">${sub}</div>
        </div></div>
        ${body}
      </div>`;

    mount.innerHTML = `
      <div class="db-header-bar">
        <div>
          <div class="db-eyebrow"><span class="pulse-dot"></span><span>Property Tax Assessment Register</span></div>
          <h1 class="db-title">${esc(APP_CONFIG.shortName)} GIS Dashboard</h1>
          <p class="db-subtitle">${esc(APP_CONFIG.councilNameMr)} • ${portalWards().length} wards • register, survey photos and plans</p>
        </div>
        <div class="db-controls">
          <select id="db-ward-filter" class="db-select" title="Filter by ward">${wardOptions(`All wards (1 – ${portalWards().length})`)}</select>
          <a href="#/map" class="db-btn-primary" title="Open the GIS map"><span>Open GIS Map</span><div class="btn-arrow-circle"><i class="ph ph-arrow-right"></i></div></a>
        </div>
      </div>

      <div class="db-kpi-grid" id="db-kpis"></div>

      <div class="db-grid-row-2">
        <div class="db-card db-tax-card">
          <div class="db-card-header">
            <div>
              <div class="db-card-amount-wrap"><span class="db-card-amount" id="db-total-demand">—</span></div>
              <div class="db-card-sub">Ward-wise tax demand & rateable value (₹ lakh)</div>
            </div>
            <div class="db-legend">
              <span class="db-legend-item"><span class="dot green"></span> Tax demand</span>
              <span class="db-legend-item"><span class="dot cyan"></span> Rateable value</span>
            </div>
          </div>
          <div class="db-chart-container" style="height:220px;"><canvas id="chart-ward-demand"></canvas></div>
          <div class="monthly-tax-summary-strip" id="db-tax-strip"></div>
        </div>
        ${card('ph-chart-donut', 'Demand by Tax Head', 'Share of the total demand (selected ward)', `
          <div class="db-chart-container" style="height:170px;"><canvas id="chart-tax-heads"></canvas>
            <div class="donut-center-info"><span class="val" id="db-heads-total">—</span><span class="lbl">Demand</span></div></div>
          <div class="db-donut-legend" id="db-heads-legend" style="grid-template-columns:1fr 1fr; gap:0.2rem 0.6rem; margin-top:0.5rem;"></div>`)}
      </div>

      <div class="db-grid-row-4 mt-4">
        ${card('ph-target', 'Assessment Status', 'Active properties (selected ward)', `
          <div class="db-gauge-wrap" style="height:105px;"><canvas id="chart-status-gauge"></canvas>
            <div class="gauge-center-text"><span class="rate" id="db-gauge-rate">—</span><span class="sub">ASSESSED</span></div></div>
          <div class="db-fin-grid" style="margin-top:0.35rem;" id="db-status-grid"></div>`)}
        ${card('ph-buildings', 'Property Category', 'Register category (selected ward)', `
          <div class="db-chart-container" style="height:140px;"><canvas id="chart-category"></canvas>
            <div class="donut-center-info"><span class="val" id="db-category-total">—</span><span class="lbl">Properties</span></div></div>
          <div class="db-donut-legend" id="db-category-legend" style="grid-template-columns:1fr; gap:0.2rem; margin-top:0.35rem;"></div>`)}
        ${card('ph-hammer', 'Construction Type', 'Built-up area, sq.ft (selected ward)', `
          <div class="db-chart-container" style="height:200px;"><canvas id="chart-construction"></canvas></div>`)}
        ${card('ph-map-pin-area', 'Zones', 'Properties per assessment zone', `
          <div class="db-chart-container" style="height:200px;"><canvas id="chart-zones"></canvas></div>`)}
      </div>

      <div class="db-grid-row-2 mt-4">
        ${card('ph-chart-bar', 'Category by Ward', 'Properties per ward, by register category', `
          <div class="db-chart-container" style="height:230px;"><canvas id="chart-category-ward"></canvas></div>`)}
        ${card('ph-link', 'Survey Coverage by Ward', '% of active properties with a photo / plan, and surveyed units missing from the register', `
          <div class="db-chart-container" style="height:230px;"><canvas id="chart-coverage"></canvas></div>`)}
      </div>

      ${hasInfrastructure() ? `<div class="db-grid-row-2 mt-4">
        ${card('ph-lightbulb', 'Electric Poles & Streetlights by Ward', 'GIS survey (Karanja_Ghadge.gdb) • poles inside each ward boundary', `
          <div class="db-chart-container" style="height:230px;"><canvas id="chart-ward-assets"></canvas></div>`)}
        ${card('ph-road-horizon', 'Town Assets', 'GIS survey of the development-plan area', `<div class="detail-grid" id="db-assets" style="grid-template-columns:1fr 1fr;"></div>`)}
      </div>` : ''}

      <div class="db-grid-row-2 mt-4">
        <div class="db-card">
          <div class="db-card-title" style="font-size:0.8rem;"><i class="ph ph-list-numbers"></i> Ward Assessment Breakdown</div>
          <div class="ward-recovery-list" id="db-ward-list"></div>
        </div>
        <div class="db-card">
          <div class="db-card-header">
            <div class="db-card-title"><i class="ph ph-receipt"></i> Highest Tax Demand</div>
            <span class="db-badge blue" id="db-top-scope">All wards</span>
          </div>
          <div class="tx-history-list" id="db-top-list"></div>
        </div>
      </div>`;

    document.getElementById('db-ward-filter').addEventListener('change', update);
    document.getElementById('db-top-list').addEventListener('click', e => {
      const item = e.target.closest('[data-id]');
      if (item) window.openPropertyModal(item.dataset.id);
    });
    update();
  }

  function update() {
    const ward = currentWard();
    const s = stats(ward);
    const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };

    const kpi = (icon, color, value, label, sub) => `
      <div class="db-kpi-card">
        <div class="db-kpi-top"><div class="db-kpi-icon ${color}"><i class="ph ${icon}"></i></div></div>
        <div class="db-kpi-val">${value}</div>
        <div class="db-kpi-lbl">${label}</div>
        <div class="db-kpi-sub"><span>${sub}</span></div>
      </div>`;
    set('db-kpis', [
      kpi('ph-buildings', 'blue', fmtNum(s.units), 'Active properties', `${fmtNum(s.deleted)} register entries marked deleted`),
      kpi('ph-currency-inr', 'emerald', fmtLakh(s.demand), 'Annual tax demand', s.paid ? `${fmtLakh(s.paid)} paid (imported)` : 'No payments imported yet'),
      kpi('ph-scales', 'purple', fmtLakh(s.rv), 'Rateable value (RV)', `ALV ${fmtLakh(s.alv)}`),
      kpi('ph-check-circle', 'teal', fmtPct(s.status.Assessed, s.units) + '%', 'Assessed', `${fmtNum(s.status.Assessed)} with a tax demand`),
      kpi('ph-camera', 'orange', fmtPct(s.withPhoto, s.units) + '%', 'With survey photo', `${fmtNum(s.withPlan)} with a plan`),
      kpi('ph-warning-circle', 'amber', fmtNum(s.notInRegister), 'Surveyed, not in register', 'Units with photos/plans but no register row')
    ].join(''));

    set('db-total-demand', fmtLakh(s.demand));
    set('db-tax-strip', `
      <div class="mt-stat"><span class="mt-lbl">Tax demand</span><span class="mt-val">${fmtLakh(s.demand)}</span></div>
      <div class="mt-stat"><span class="mt-lbl">Rateable value</span><span class="mt-val">${fmtLakh(s.rv)}</span></div>
      <div class="mt-stat"><span class="mt-lbl">Built-up area</span><span class="mt-val">${fmtNum(s.builtUp / 1e5, 2)} L sq.ft</span></div>
      <div class="mt-stat"><span class="mt-lbl">Avg demand / property</span><span class="mt-val">${fmtMoney(s.units ? s.demand / s.units : 0)}</span></div>`);

    set('db-gauge-rate', fmtPct(s.status.Assessed, s.units) + '%');
    set('db-status-grid', `
      <div class="db-fin-stat"><span class="fin-stat-lbl">Assessed</span><span class="fin-stat-val text-success">${fmtNum(s.status.Assessed)}</span></div>
      <div class="db-fin-stat"><span class="fin-stat-lbl">Unassessed</span><span class="fin-stat-val">${fmtNum(s.status.Unassessed)}</span></div>
      <div class="db-fin-stat"><span class="fin-stat-lbl">Exempt</span><span class="fin-stat-val">${fmtNum(s.status.Exempt)}</span></div>`);

    // Ward breakdown (always all wards)
    const wt = (window.SUMMARY_STATS || {}).wardTotals || {};
    const colors = ['green', 'teal', 'orange', 'blue'];
    set('db-ward-list', portalWards().map((w, i) => {
      const t = wt[w] || {};
      const pct = fmtPct(t.assessedCount, t.totalProperties);
      return `<div class="rec-item">
        <div class="rec-row"><span>Ward ${esc(w)}${t.areaHa ? ` <span class="text-muted">• ${fmtNum(t.areaHa, 1)} ha</span>` : ''}</span><span>${fmtNum(t.assessedCount)} / ${fmtNum(t.totalProperties)} assessed <b>(${pct}%)</b> • ${fmtLakh(t.totalTax)}</span></div>
        <div class="rec-bar-bg"><div class="rec-bar-fill ${colors[i % colors.length]}" style="width:${pct}%;"></div></div>
      </div>`;
    }).join(''));

    if (hasInfrastructure()) {
      const inf = infrastructure();
      const ha = sqm => `${fmtNum(sqm / 10000, 1)} ha`;
      const cell = (label, value) => `<div><span>${esc(label)}</span><strong>${value}</strong></div>`;
      const roads = Object.entries(inf.roads || {});
      const ob = inf.openBuildings || {};
      set('db-assets', [
        ...(ob.count ? [cell('Buildings (AI-detected)', `${fmtNum(ob.count)} • ${ha(ob.areaSqM)}`)] : []),
        cell('Electric poles', fmtNum(inf.electricPoles)),
        cell('With streetlight', `${fmtNum(inf.streetlights)} (${fmtPct(inf.streetlights, inf.electricPoles)}%)`),
        ...Object.entries(inf.lightTypes || {}).filter(([k]) => k !== 'Not recorded').map(([k, v]) => cell(`${k} lights`, fmtNum(v))),
        ...Object.entries(inf.wells || {}).map(([k, v]) => cell(`${k}s`, fmtNum(v))),
        ...roads.map(([k, v]) => cell(`${k}s`, `${fmtNum(v.count)} • ${ha(v.areaSqM)}`)),
        cell('Water bodies', `${fmtNum(Object.values(inf.waterbodies || {}).reduce((t, v) => t + v.count, 0))} • ${ha(Object.values(inf.waterbodies || {}).reduce((t, v) => t + v.areaSqM, 0))}`)
      ].join(''));
    }

    set('db-top-scope', ward === 'All' ? 'All wards' : `Ward ${esc(ward)}`);
    set('db-top-list', s.top.map(u => `
      <div class="tx-item" style="cursor:pointer;" data-id="${u.propertyId}" title="Open details">
        <div class="tx-icon blue"><i class="ph ph-buildings"></i></div>
        <div class="tx-details">
          <div class="name">${esc(u.ownerName || u.shopBuildingName || 'Owner not recorded')}</div>
          <div class="time">${esc(unitTitle(u))}${u.category ? ' • ' + esc(u.category) : ''}${u.primaryUse ? ' • ' + esc(u.primaryUse) : ''}</div>
        </div>
        <div class="tx-amount pos">${fmtMoney(u.totalTax)} <span class="sub">Demand</span></div>
      </div>`).join('') || '<div class="text-muted" style="padding:1rem;">No assessed properties.</div>');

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
    Chart.defaults.font.size = 10;
    Chart.defaults.color = '#64748b';

    const add = (id, config) => {
      const el = document.getElementById(id);
      if (el) charts.push(new Chart(el, config));
    };
    const legendBottom = { position: 'bottom', labels: { boxWidth: 8, font: { size: 9.5, weight: '600' }, color: '#475569', padding: 6 } };
    const gridY = { grid: { color: 'rgba(241,245,249,0.8)' }, ticks: { font: { size: 9.5 } } };
    const gridX = { grid: { display: false }, ticks: { font: { size: 9.5, weight: 600 } } };
    const base = { responsive: true, maintainAspectRatio: false };
    const wards = portalWards();
    const wardLabels = wards.map(w => `W${w}`);
    const summary = window.SUMMARY_STATS || {};
    const wt = summary.wardTotals || {};

    const donut = (id, entries, legendId, totalId, totalText, fmt) => {
      add(id, { type: 'doughnut',
        data: { labels: entries.map(e => e[0]), datasets: [{ data: entries.map(e => e[1]), backgroundColor: PALETTE, borderWidth: 2, borderColor: '#fff' }] },
        options: { ...base, cutout: '70%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${c.label}: ${fmt(c.parsed)}` } } } } });
      const total = entries.reduce((t, e) => t + e[1], 0);
      document.getElementById(totalId).textContent = totalText;
      document.getElementById(legendId).innerHTML = entries.map(([name, v], i) =>
        `<div class="donut-leg-item"><span class="dot" style="background:${PALETTE[i % PALETTE.length]};"></span> ${esc(name)} <b>${fmtPct(v, total)}%</b></div>`).join('');
    };

    // 1. Ward-wise demand & RV
    add('chart-ward-demand', { type: 'bar',
      data: { labels: wardLabels, datasets: [
        { label: 'Tax demand (₹ L)', data: wards.map(w => +((wt[w] || {}).totalTax / 1e5 || 0).toFixed(2)), backgroundColor: '#10b981', borderRadius: 4, maxBarThickness: 26, yAxisID: 'y' },
        { label: 'Rateable value (₹ L)', data: wards.map(w => +((wt[w] || {}).totalRv / 1e5 || 0).toFixed(2)), backgroundColor: '#0284c7', borderRadius: 4, maxBarThickness: 26, yAxisID: 'y1' }] },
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
        scales: { x: { ...gridY, ticks: { callback: v => fmtNum(v / 1000) + 'k' } }, y: { grid: { display: false }, ticks: { font: { size: 9 } } } } } });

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
