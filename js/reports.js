// js/reports.js
//
// Reports built only from the register (data/taxRecordsData.js) and the survey media
// index (data/summaryStats.js). Each report = filters + rows + columns; the same rows
// feed the on-screen preview and the PDF / Excel / CSV exports (js/export/*.js).

(function () {
  const PREVIEW_LIMIT = 50;
  const isActive = u => u.status !== 'Deleted';
  const matchWard = (u, f) => f.ward === 'All' || u.wardNo === f.ward;

  const UNIT_COLUMNS = [
    { key: 'wardNo', label: 'Ward' },
    { key: 'propertyNo', label: 'Prop No' },
    { key: 'partitionNo', label: 'Partition' },
    { key: 'propertyNoOld', label: 'Old Prop No' },
    { key: 'ownerName', label: 'Owner' },
    { key: 'occupantName', label: 'Occupant' },
    { key: 'zone', label: 'Zone' },
    { key: 'category', label: 'Category' },
    { key: 'primaryUse', label: 'Main Use' },
    { key: 'builtUpAreaSqFt', label: 'Built-up sq.ft', type: 'number' },
    { key: 'rv', label: 'RV', type: 'money' },
    { key: 'totalTax', label: 'Tax Demand', type: 'money' },
    { key: 'status', label: 'Status' }
  ];

  /** Ward-level aggregate row (+ a 'Total' row) for the summary reports. */
  function wardRows(all, rowFor) {
    const rows = portalWards().map(w => rowFor(`Ward ${w}`, all.filter(u => u.wardNo === w)));
    rows.push(rowFor('Total', all));
    return rows;
  }
  const sum = (units, key) => units.reduce((t, u) => t + Number(u[key] || 0), 0);
  const count = (units, fn) => units.filter(fn).length;

  const REPORTS = {
    ward_summary: {
      label: 'Ward-wise Assessment Summary',
      filters: [],
      columns: [
        { key: 'ward', label: 'Ward' },
        { key: 'properties', label: 'Properties', type: 'number' },
        { key: 'assessed', label: 'Assessed', type: 'number' },
        { key: 'unassessed', label: 'Unassessed', type: 'number' },
        { key: 'exempt', label: 'Exempt', type: 'number' },
        { key: 'deleted', label: 'Deleted', type: 'number' },
        { key: 'alv', label: 'ALV', type: 'money' },
        { key: 'rv', label: 'RV', type: 'money' },
        { key: 'demand', label: 'Tax Demand', type: 'money' },
        { key: 'paid', label: 'Paid', type: 'money' },
        { key: 'photoPct', label: 'With Photo' },
        { key: 'planPct', label: 'With Plan' }
      ],
      rows: all => wardRows(all, (ward, units) => {
        const active = units.filter(isActive);
        return {
          ward,
          properties: active.length,
          assessed: count(active, u => u.status === 'Assessed'),
          unassessed: count(active, u => u.status === 'Unassessed'),
          exempt: count(active, u => u.status === 'Exempt'),
          deleted: units.length - active.length,
          alv: sum(active, 'alv'),
          rv: sum(active, 'rv'),
          demand: sum(active, 'totalTax'),
          paid: sum(active, 'paidAmount'),
          photoPct: fmtPct(count(active, u => u.photos.length), active.length) + '%',
          planPct: fmtPct(count(active, u => u.plans.length), active.length) + '%'
        };
      })
    },

    ward_gis: {
      label: 'Ward Area & Infrastructure (GIS)',
      filters: [],
      columns: [
        { key: 'ward', label: 'Ward' },
        { key: 'areaHa', label: 'Area (ha)', type: 'number' },
        { key: 'properties', label: 'Properties', type: 'number' },
        { key: 'density', label: 'Properties / ha', type: 'number' },
        { key: 'demand', label: 'Tax Demand', type: 'money' },
        { key: 'demandPerHa', label: 'Demand / ha', type: 'money' },
        { key: 'buildings', label: 'Buildings (AI)', type: 'number' },
        { key: 'poles', label: 'Electric Poles', type: 'number' },
        { key: 'streetlights', label: 'Streetlights', type: 'number' },
        { key: 'streetlightPct', label: 'Streetlight %' },
        { key: 'wells', label: 'Wells', type: 'number' },
        { key: 'publicWells', label: 'Public Wells', type: 'number' },
        { key: 'waterbodies', label: 'Water Bodies', type: 'number' }
      ],
      // Figures from the ward boundary polygons and the GDB asset layers (scripts/build_data.py)
      rows: () => {
        const totals = (window.SUMMARY_STATS || {}).wardTotals || {};
        const row = (ward, t, infra) => ({
          ward, areaHa: t.areaHa || 0, properties: t.totalProperties || 0,
          density: t.areaHa ? t.totalProperties / t.areaHa : 0,
          demand: t.totalTax || 0, demandPerHa: t.areaHa ? t.totalTax / t.areaHa : 0,
          buildings: infra.buildings || 0,
          poles: infra.electricPoles || 0, streetlights: infra.streetlights || 0,
          streetlightPct: fmtPct(infra.streetlights || 0, infra.electricPoles || 0) + '%',
          wells: infra.wells || 0, publicWells: infra.publicWells || 0, waterbodies: infra.waterbodies || 0
        });
        const wards = portalWards().filter(w => (totals[w] || {}).areaHa);
        if (!wards.length) return [];
        const rows = wards.map(w => row(`Ward ${w}`, totals[w], totals[w].infrastructure || {}));
        const keys = ['areaHa', 'properties', 'demand', 'buildings', 'poles', 'streetlights', 'wells', 'publicWells', 'waterbodies'];
        const t = Object.fromEntries(keys.map(k => [k, rows.reduce((a, r) => a + r[k], 0)]));
        rows.push(row('Total (inside wards)', { areaHa: t.areaHa, totalProperties: t.properties, totalTax: t.demand },
          { buildings: t.buildings, electricPoles: t.poles, streetlights: t.streetlights, wells: t.wells, publicWells: t.publicWells, waterbodies: t.waterbodies }));
        return rows;
      }
    },

    tax_heads: {
      label: 'Ward-wise Demand by Tax Head',
      filters: [],
      columns: [{ key: 'ward', label: 'Ward' },
        ...TAX_HEADS.map(h => ({ key: h.key, label: h.label, type: 'money' })),
        { key: 'total', label: 'Total Demand', type: 'money' }],
      rows: all => wardRows(all, (ward, units) => {
        const active = units.filter(isActive);
        const row = { ward, total: sum(active, 'totalTax') };
        TAX_HEADS.forEach(h => { row[h.key] = active.reduce((t, u) => t + (u.taxes[h.key] || 0), 0); });
        return row;
      })
    },

    register: {
      label: 'Property Register',
      filters: ['ward', 'status', 'category'],
      columns: UNIT_COLUMNS,
      rows: (all, f) => all.filter(u => matchWard(u, f)
        && (f.status === 'All' || u.status === f.status)
        && (f.category === 'All' || (u.categories || []).includes(f.category)))
    },

    high_demand: {
      label: 'High Tax Demand Properties',
      filters: ['ward', 'minTax'],
      columns: UNIT_COLUMNS,
      rows: (all, f) => all.filter(u => isActive(u) && matchWard(u, f) && u.totalTax >= f.minTax)
        .sort((a, b) => b.totalTax - a.totalTax)
    },

    unassessed: {
      label: 'Unassessed & Exempt Properties (no tax demand)',
      filters: ['ward'],
      columns: [...UNIT_COLUMNS.slice(0, 9), { key: 'remarksText', label: 'Remarks' }, { key: 'status', label: 'Status' }],
      rows: (all, f) => all.filter(u => matchWard(u, f) && (u.status === 'Unassessed' || u.status === 'Exempt'))
        .map(u => ({ ...u, remarksText: (u.remarks || []).join('; ') }))
    },

    floor_assessment: {
      label: 'Floor-wise Assessment (one row per floor)',
      filters: ['ward', 'category'],
      columns: [
        { key: 'wardNo', label: 'Ward' }, { key: 'propertyNo', label: 'Prop No' }, { key: 'partitionNo', label: 'Partition' },
        { key: 'ownerName', label: 'Owner' }, { key: 'fCategory', label: 'Category' }, { key: 'fFloor', label: 'Floor' },
        { key: 'fYear', label: 'Year' }, { key: 'fConstruction', label: 'Construction' }, { key: 'fUse', label: 'Use' },
        { key: 'fAreaSqFt', label: 'Area sq.ft', type: 'number' }, { key: 'fAreaSqM', label: 'Area sq.m', type: 'number' },
        { key: 'fRate', label: 'Rate', type: 'number' }, { key: 'fAlv', label: 'ALV', type: 'money' }, { key: 'fRv', label: 'RV', type: 'money' }
      ],
      rows: (all, f) => all.filter(u => isActive(u) && matchWard(u, f)).flatMap(u => u.floors
        .filter(fl => f.category === 'All' || fl.category === f.category)
        .map(fl => ({
          wardNo: u.wardNo, propertyNo: u.propertyNo, partitionNo: u.partitionNo, ownerName: u.ownerName,
          fCategory: fl.category, fFloor: floorLabel(fl.floor), fYear: fl.year || '', fConstruction: fl.construction,
          fUse: fl.use, fAreaSqFt: fl.areaSqFt, fAreaSqM: fl.areaSqM, fRate: fl.rate, fAlv: fl.alv, fRv: fl.rv
        })))
    },

    deleted: {
      label: 'Entries Marked for Deletion',
      filters: ['ward'],
      columns: [{ key: 'wardNo', label: 'Ward' }, { key: 'propertyNo', label: 'Prop No' }, { key: 'partitionNo', label: 'Partition' },
        { key: 'propertyNoOld', label: 'Old Prop No' }, { key: 'remarksText', label: 'Remarks' },
        { key: 'photoCount', label: 'Photos', type: 'number' }, { key: 'planCount', label: 'Plans', type: 'number' }],
      rows: (all, f) => all.filter(u => u.status === 'Deleted' && matchWard(u, f))
        .map(u => ({ ...u, remarksText: (u.remarks || []).join('; '), photoCount: u.photos.length, planCount: u.plans.length }))
    },

    data_gaps: {
      label: 'Data Gaps (missing photo / plan / owner name)',
      filters: ['ward', 'gap'],
      columns: [{ key: 'wardNo', label: 'Ward' }, { key: 'propertyNo', label: 'Prop No' }, { key: 'partitionNo', label: 'Partition' },
        { key: 'unitKey', label: 'Unit Key' }, { key: 'ownerName', label: 'Owner' },
        { key: 'photoCount', label: 'Photos', type: 'number' }, { key: 'planCount', label: 'Plans', type: 'number' },
        { key: 'remarksText', label: 'Survey Remarks' }],
      rows: (all, f) => all.filter(u => isActive(u) && matchWard(u, f))
        .map(u => ({ ...u, photoCount: u.photos.length, planCount: u.plans.length, remarksText: (u.remarks || []).join('; ') }))
        .filter(u => {
          if (f.gap === 'photo') return !u.photoCount;
          if (f.gap === 'plan') return !u.planCount;
          if (f.gap === 'owner') return !u.ownerName;
          return !u.photoCount || !u.planCount || !u.ownerName;
        })
    },

    not_in_register: {
      label: 'Surveyed Units Missing from the Register',
      filters: ['ward'],
      columns: [{ key: 'wardNo', label: 'Ward' }, { key: 'propertyNo', label: 'Prop No' }, { key: 'partitionNo', label: 'Partition' },
        { key: 'unitKey', label: 'Unit Key' }, { key: 'photoCount', label: 'Photos', type: 'number' },
        { key: 'planCount', label: 'Plans', type: 'number' }, { key: 'files', label: 'Files' }],
      rows: (all, f) => ((window.SUMMARY_STATS || {}).surveyedNotInRegister || [])
        .filter(u => matchWard(u, f))
        .map(u => ({ ...u, photoCount: u.photos.length, planCount: u.plans.length,
          files: [...u.photos, ...u.plans].map(p => p.split('/').pop()).join(', ') }))
    }
  };

  function readFilters() {
    const val = id => (document.getElementById(id) || {}).value || '';
    return { ward: val('rf-ward') || 'All', status: val('rf-status') || 'All', category: val('rf-category') || 'All',
      minTax: parseFloat(val('rf-min-tax')) || 0, gap: val('rf-gap') || 'any' };
  }

  function currentReport() {
    const key = (document.getElementById('report-type-select') || {}).value || 'ward_summary';
    const report = REPORTS[key];
    return { key, report, rows: report.rows(window.TaxDataService.getAll(), readFilters()) };
  }

  /** Format a cell for screen and PDF (Excel / CSV keep raw numbers). */
  window.formatReportCell = function (row, col) {
    const v = row[col.key];
    if (col.type === 'money') return fmtMoney(v);
    if (col.type === 'number') return fmtNum(v, 2);
    return v === null || v === undefined ? '' : String(v);
  };

  function refreshPreview() {
    const { key, report, rows } = currentReport();
    document.querySelectorAll('.rep-field[data-filter]').forEach(el => { el.hidden = !report.filters.includes(el.dataset.filter); });

    const isSummary = !report.filters.length;
    const demand = rows.reduce((t, r) => t + Number(r.totalTax || 0), 0);
    document.getElementById('rep-stats').innerHTML = isSummary ? '' : `
      <div><span>Rows</span><strong>${fmtNum(rows.length)}</strong></div>
      <div><span>Properties</span><strong>${fmtNum(new Set(rows.map(r => r.wardNo + '-' + r.propertyNo)).size)}</strong></div>
      ${demand ? `<div><span>Tax demand</span><strong>${fmtMoney(demand)}</strong></div>` : ''}`;

    document.getElementById('rep-preview-title').textContent = rows.length > PREVIEW_LIMIT
      ? `Preview — first ${PREVIEW_LIMIT} of ${fmtNum(rows.length)} rows (exports include all rows)`
      : `Preview — ${fmtNum(rows.length)} rows`;

    const cls = c => (c.type ? 'num' : '');
    document.getElementById('rep-table').innerHTML = `
      <thead><tr>${report.columns.map(c => `<th class="${cls(c)}">${esc(c.label)}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(0, PREVIEW_LIMIT).map(r => `<tr class="${r.ward === 'Total' ? 'rep-total' : ''}">${
        report.columns.map(c => `<td class="${cls(c)}">${esc(window.formatReportCell(r, c))}</td>`).join('')}</tr>`).join('')
        || `<tr><td colspan="${report.columns.length}" class="text-muted" style="text-align:center; padding:1.5rem;">No rows match these filters.</td></tr>`}
      </tbody>`;
    document.getElementById('rep-note').hidden = key !== 'not_in_register';
  }

  function render() {
    const mount = document.getElementById('reports-mount');
    if (!mount) return;
    const s = window.SUMMARY_STATS || {};
    mount.innerHTML = `
      <div class="double-bezel-card">
        <div class="card-inner rep-card">
          <div class="rep-head">
            <div>
              <h3 style="margin:0;">Generate Report</h3>
              <p class="text-muted" style="margin:0.25rem 0 0; font-size:0.85rem;">
                Source: assessment register (${fmtNum(s.registerEntries)} entries, ${fmtNum(s.totalProperties)} active) and the survey photo / plan index.
              </p>
            </div>
          </div>

          <div class="rep-controls">
            <label class="rep-field" style="flex:2;"><span>Report type</span>
              <select id="report-type-select">${Object.entries(REPORTS).map(([k, r]) => `<option value="${k}">${esc(r.label)}</option>`).join('')}</select>
            </label>
            <label class="rep-field" data-filter="ward"><span>Ward</span><select id="rf-ward">${wardOptions('All wards')}</select></label>
            <label class="rep-field" data-filter="status"><span>Status</span>
              <select id="rf-status">${['All', 'Assessed', 'Unassessed', 'Exempt', 'Deleted'].map(v => `<option value="${v}">${v === 'All' ? 'All statuses' : v}</option>`).join('')}</select>
            </label>
            <label class="rep-field" data-filter="category"><span>Category</span>
              <select id="rf-category"><option value="All">All categories</option>${Object.keys(s.categoryCounts || {}).map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
            </label>
            <label class="rep-field" data-filter="minTax"><span>Minimum tax demand (₹)</span>
              <input type="number" id="rf-min-tax" min="0" step="500" value="10000">
            </label>
            <label class="rep-field" data-filter="gap"><span>Missing</span>
              <select id="rf-gap"><option value="any">Anything</option><option value="photo">Photo</option><option value="plan">Plan</option><option value="owner">Owner name</option></select>
            </label>
          </div>

          <div class="notice warn" id="rep-note" hidden style="margin-bottom:0.75rem;"><i class="ph ph-info"></i>
            <div>These units have survey photos or plans but no entry in the register sheet (ALL WARD.xlsx), so they carry no tax demand in this portal.</div></div>
          <div class="rep-stats" id="rep-stats"></div>

          <div class="rep-actions">
            <button class="btn btn-primary" data-export="exportPDF"><i class="ph ph-file-pdf"></i> Print / PDF</button>
            <button class="btn btn-secondary" data-export="exportExcel"><i class="ph ph-file-xls"></i> Export Excel</button>
            <button class="btn btn-secondary" data-export="exportCSV"><i class="ph ph-file-csv"></i> Export CSV</button>
          </div>

          <div class="rep-preview-title" id="rep-preview-title"></div>
          <div class="rep-table-wrap"><table class="rep-table" id="rep-table"></table></div>
        </div>
      </div>`;

    mount.querySelectorAll('select, input').forEach(el => el.addEventListener('input', refreshPreview));
    mount.querySelectorAll('[data-export]').forEach(btn => btn.addEventListener('click', () => {
      const { report, rows } = currentReport();
      const fn = window[btn.dataset.export];
      if (typeof fn === 'function') fn(rows, report.label, report.columns);
      else log.error('Reports', `${btn.dataset.export} is not loaded.`);
    }));
    refreshPreview();
  }

  Router.register('reports', render);
  window.ReportDefinitions = REPORTS;   // read by scripts/test_app_integration.js
})();
