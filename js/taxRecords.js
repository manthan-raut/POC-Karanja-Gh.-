// js/taxRecords.js
//
// Tax Records page: searchable, filterable register table + payment import.
//
// Payment import: an Excel / CSV sheet with a "Unit Key" column (e.g. 1-6-1, as in the
// downloadable template) or "Ward" + "Property No" (+ "Partition") columns, and a
// "Paid Amount" column. Optional: "Payment Date", "Receipt No". Payments are stored
// as an overlay (js/taxDataService.js); the register itself is never modified.

(function () {
  const state = { page: 1, pageSize: 25, search: '', ward: 'All', status: 'All', category: 'All' };
  const $ = id => document.getElementById(id);

  function render(params) {
    const mount = $('tax-records-mount');
    if (!mount) return;
    const ward = params && params.get('ward');
    if (ward && portalWards().includes(ward)) Object.assign(state, { ward, page: 1, search: '' });
    const s = window.SUMMARY_STATS || {};
    const categories = Object.keys(s.categoryCounts || {});

    mount.innerHTML = `
      <div class="double-bezel-card mb-6">
        <div class="card-inner" style="padding:1.25rem 1.5rem; display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:1rem;">
          <div>
            <div style="display:flex; align-items:center; gap:0.5rem;" class="mb-1">
              <h3 style="margin:0;">${esc(APP_CONFIG.shortName)} Property Tax Register</h3>
              <span class="status-badge paid" style="font-size:0.7rem;">Register + survey photos</span>
            </div>
            <p class="text-muted" style="font-size:0.85rem; margin:0;">
              ${fmtNum(s.totalProperties)} active properties in ${portalWards().length} wards
              • ${fmtNum(s.withPhoto)} with survey photos • ${fmtNum(s.withPlan)} with plans
              • ${fmtNum(s.deletedCount)} entries marked deleted
            </p>
          </div>
          <div style="display:flex; gap:0.6rem; align-items:center; flex-wrap:wrap;">
            <input type="file" id="tr-file" accept=".xlsx,.xls,.csv" hidden>
            <button class="btn btn-secondary btn-sm" id="tr-template"><i class="ph ph-download-simple"></i> Payment template</button>
            <button class="btn btn-primary btn-sm" id="tr-upload"><i class="ph ph-upload-simple"></i> Import payments</button>
          </div>
        </div>
      </div>

      <div id="tr-banner"></div>

      <div class="double-bezel-card">
        <div class="card-inner" style="padding:0;">
          <div class="tr-filters" style="padding:1rem 1.25rem; border-bottom:1px solid var(--color-border-light); display:flex; flex-wrap:wrap; gap:0.6rem; align-items:center;">
            <div style="position:relative; flex:1; min-width:260px;">
              <i class="ph ph-magnifying-glass" style="position:absolute; left:0.8rem; top:50%; transform:translateY(-50%); color:#94a3b8;"></i>
              <input type="search" id="tr-search" value="${esc(state.search)}" style="width:100%; padding-left:2.2rem;"
                placeholder="Owner / occupant name, W1-6, 1-6-1, old no., owner ID (KANR…), address">
            </div>
            <select id="tr-ward" aria-label="Ward">${wardOptions('All wards')}</select>
            <select id="tr-status" aria-label="Status">
              ${['All', 'Assessed', 'Unassessed', 'Exempt', 'Deleted'].map(v => `<option value="${v}">${v === 'All' ? 'All statuses' : v}</option>`).join('')}
            </select>
            <select id="tr-category" aria-label="Category">
              <option value="All">All categories</option>
              ${categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
            </select>
            <select id="tr-page-size" aria-label="Rows per page">
              ${[25, 50, 100].map(n => `<option value="${n}">${n} per page</option>`).join('')}
            </select>
            <button id="tr-reset" class="btn btn-secondary btn-sm" title="Remove all imported payments"><i class="ph ph-arrows-counter-clockwise"></i> Clear payments</button>
          </div>
          <div style="overflow-x:auto;">
            <table class="tr-table">
              <thead><tr>
                <th style="width:64px; text-align:center;">Photo</th>
                <th>Property</th>
                <th>Owner / Occupant</th>
                <th>Location</th>
                <th>Category / Use</th>
                <th class="num">Built-up sq.ft</th>
                <th class="num">RV ₹</th>
                <th class="num">Tax demand</th>
                <th class="num">Pending</th>
                <th style="text-align:center;">Status</th>
                <th></th>
              </tr></thead>
              <tbody id="tr-tbody"></tbody>
            </table>
          </div>
          <div id="tr-pagination" class="tr-pagination-bar"></div>
        </div>
      </div>`;

    $('tr-ward').value = state.ward;
    $('tr-status').value = state.status;
    $('tr-category').value = state.category;
    $('tr-page-size').value = String(state.pageSize);

    let timer = null;
    $('tr-search').addEventListener('input', e => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.search = e.target.value; state.page = 1; updateTable(); }, 200);
    });
    [['tr-ward', 'ward'], ['tr-status', 'status'], ['tr-category', 'category']].forEach(([id, key]) =>
      $(id).addEventListener('change', e => { state[key] = e.target.value; state.page = 1; updateTable(); }));
    $('tr-page-size').addEventListener('change', e => { state.pageSize = Number(e.target.value) || 25; state.page = 1; updateTable(); });

    $('tr-upload').addEventListener('click', () => $('tr-file').click());
    $('tr-file').addEventListener('change', importPayments);
    $('tr-template').addEventListener('click', downloadTemplate);
    $('tr-reset').addEventListener('click', () => {
      const n = window.TaxDataService.paymentsCount();
      if (!n) return banner('There are no imported payments to clear.', 'info');
      if (confirm(`Remove ${n} imported payment(s)? The register itself is not changed.`)) {
        window.TaxDataService.resetPayments();
        updateTable();
        banner('Imported payments cleared.', 'info');
      }
    });

    // Row actions (event delegation keeps owner names out of inline JS)
    $('tr-tbody').addEventListener('click', e => {
      const el = e.target.closest('[data-id]');
      if (!el) return;
      if (el.dataset.act === 'photo') window.openUnitMedia(el.dataset.id, 'photos', 0);
      else window.openPropertyModal(el.dataset.id);
    });
    $('tr-pagination').addEventListener('click', e => {
      const btn = e.target.closest('[data-page]');
      if (!btn || btn.disabled) return;
      state.page = Number(btn.dataset.page);
      updateTable();
      $('tr-tbody').closest('table').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    updateTable();
  }

  function filteredRows() {
    let rows = state.search.trim()
      ? window.TaxDataService.searchRecords(state.search, state.ward)
      : window.TaxDataService.getByWard(state.ward);
    if (state.status !== 'All') rows = rows.filter(u => u.status === state.status);
    if (state.category !== 'All') rows = rows.filter(u => (u.categories || []).includes(state.category));
    return rows;
  }

  function rowHtml(u) {
    const photo = u.photos[0]
      ? `<img src="${mediaUrl('photos', u.photos[0])}" class="prop-table-thumb" alt="" loading="lazy" data-id="${u.propertyId}" data-act="photo" title="${u.photos.length} photo(s) - click to enlarge">`
      : '<div class="prop-table-thumb-placeholder" title="No survey photo"><i class="ph ph-buildings"></i></div>';
    return `
      <tr>
        <td class="table-photo-cell">${photo}</td>
        <td>
          <span class="prop-id">${esc(u.propIdentifier)}</span>
          ${u.propertyNoOld ? `<span class="sub"><i class="ph ph-hash"></i> Old ${esc(u.propertyNoOld)}</span>` : ''}
          ${u.ownerID ? `<span class="sub">${esc(u.ownerID)}</span>` : ''}
        </td>
        <td>
          <div style="font-weight:600;">${orNA(u.ownerName)}</div>
          ${u.occupantName ? `<span class="sub">Occupant: ${esc(u.occupantName)}</span>` : ''}
        </td>
        <td><div class="clip" title="${esc(u.address)}">${orNA(u.shopBuildingName || u.address)}</div>
          <span class="sub">Ward ${esc(u.wardNo)}${u.zone ? ' • Zone ' + esc(u.zone) : ''}</span></td>
        <td>${orNA(u.category)}${u.primaryUse ? `<span class="sub">${esc(u.primaryUse)}</span>` : ''}</td>
        <td class="num">${u.builtUpAreaSqFt ? fmtNum(u.builtUpAreaSqFt) : '—'}</td>
        <td class="num">${fmtNum(u.rv)}</td>
        <td class="num" style="font-weight:700; color:var(--color-primary);">${fmtMoney(u.totalTax)}</td>
        <td class="num">${u.paidAmount ? fmtMoney(u.pendingAmount) + `<span class="sub">${esc(u.paymentStatus)}</span>` : fmtMoney(u.pendingAmount)}</td>
        <td style="text-align:center;">${statusBadge(u.status)}</td>
        <td><button class="btn btn-secondary btn-sm" data-id="${u.propertyId}" data-act="view"><i class="ph ph-eye"></i> View</button></td>
      </tr>`;
  }

  function updateTable() {
    const tbody = $('tr-tbody'), pager = $('tr-pagination');
    if (!tbody) return;
    const rows = filteredRows();
    const pages = Math.max(1, Math.ceil(rows.length / state.pageSize));
    state.page = Math.min(Math.max(1, state.page), pages);
    const start = (state.page - 1) * state.pageSize;
    const pageRows = rows.slice(start, start + state.pageSize);

    tbody.innerHTML = pageRows.map(rowHtml).join('') || `
      <tr><td colspan="11" class="text-muted" style="padding:3rem; text-align:center;">
        <i class="ph ph-magnifying-glass" style="font-size:2rem; display:block; margin-bottom:0.5rem; color:#94a3b8;"></i>
        No properties match the current search and filters.</td></tr>`;

    const btn = (page, html, disabled) => `<button class="tr-page-btn" data-page="${page}" ${disabled ? 'disabled' : ''}>${html}</button>`;
    pager.innerHTML = !rows.length ? '' : `
      <div class="tr-pagination-info">Showing <strong>${fmtNum(start + 1)}</strong>–<strong>${fmtNum(start + pageRows.length)}</strong>
        of <strong>${fmtNum(rows.length)}</strong> • demand ${fmtMoney(rows.reduce((t, u) => t + u.totalTax, 0))}</div>
      <div class="tr-pagination-controls">
        ${btn(1, '<i class="ph ph-caret-double-left"></i>', state.page === 1)}
        ${btn(state.page - 1, '<i class="ph ph-caret-left"></i> Prev', state.page === 1)}
        <span style="font-size:0.825rem; font-weight:600; padding:0 0.5rem; color:#475569;">Page ${state.page} of ${pages}</span>
        ${btn(state.page + 1, 'Next <i class="ph ph-caret-right"></i>', state.page === pages)}
        ${btn(pages, '<i class="ph ph-caret-double-right"></i>', state.page === pages)}
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Payment import
  // -------------------------------------------------------------------------
  /** First non-empty value among several possible column names (case-insensitive). */
  function pick(row, ...names) {
    const keys = Object.keys(row);
    for (const n of names) {
      const k = keys.find(key => key.trim().toLowerCase() === n.toLowerCase());
      if (k && String(row[k]).trim() !== '') return String(row[k]).trim();
    }
    return '';
  }

  function excelDate(v) {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v || '');
  }

  function importPayments(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (typeof XLSX === 'undefined') return banner('The Excel library (SheetJS) did not load - check the internet connection.', 'error');

    const reader = new FileReader();
    reader.onload = evt => {
      try {
        const wb = XLSX.read(new Uint8Array(evt.target.result), { type: 'array', cellDates: true });
        const sheet = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
        const rows = [], skipped = [];
        sheet.forEach((row, i) => {
          let key = pick(row, 'Unit Key', 'unitKey');
          if (!key) {
            const w = pick(row, 'Ward', 'Ward No'), p = pick(row, 'Property No', 'Prop No');
            if (w && p) key = `${w}-${p}-${pick(row, 'Partition', 'Partition No') || 0}`;
          }
          const paid = pick(row, 'Paid Amount', 'Paid', 'paidAmount');
          if (!key || paid === '' || isNaN(Number(paid))) { skipped.push(i + 2); return; }
          rows.push({ unitKey: key, paidAmount: Number(paid), lastPaymentDate: excelDate(pick(row, 'Payment Date', 'Last Payment Date')), receiptNo: pick(row, 'Receipt No') });
        });
        if (!rows.length) return banner('No rows with a unit key and a paid amount were found. Use the payment template.', 'error');

        const res = window.TaxDataService.importPayments(rows);
        state.page = 1;
        updateTable();
        banner(`Imported ${res.updated} payment(s).` +
          (res.unknown.length ? ` ${res.unknown.length} unit key(s) not in the register: ${res.unknown.slice(0, 8).join(', ')}${res.unknown.length > 8 ? '…' : ''}.` : '') +
          (skipped.length ? ` ${skipped.length} row(s) skipped (missing key or amount), e.g. sheet row ${skipped.slice(0, 5).join(', ')}.` : ''),
          res.unknown.length || skipped.length ? 'info' : 'success');
      } catch (err) {
        log.error('TaxRecords', 'Payment import failed:', err);
        banner('Could not read that file. Please use the payment template (.xlsx or .csv).', 'error');
      }
    };
    reader.readAsArrayBuffer(file);
  }

  /** Template with the currently filtered units (max 5,000 rows) and empty payment columns. */
  function downloadTemplate() {
    if (typeof XLSX === 'undefined') return banner('The Excel library (SheetJS) did not load.', 'error');
    const rows = filteredRows().filter(u => u.status !== 'Deleted').slice(0, 5000).map(u => ({
      'Unit Key': u.unitKey, 'Ward': Number(u.wardNo), 'Property No': u.propertyNo, 'Partition': u.partitionNo,
      'Owner': u.ownerName, 'Tax Demand': u.totalTax, 'Paid Amount': '', 'Payment Date': '', 'Receipt No': ''
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Payments');
    const name = APP_CONFIG.shortName.replace(/\W+/g, '_').replace(/_+$/, '');
    XLSX.writeFile(wb, `${name}_payment_template${state.ward !== 'All' ? '_ward_' + state.ward : ''}.xlsx`);
  }

  function banner(msg, type = 'success') {
    const colors = { success: ['rgba(16,185,129,0.1)', 'var(--color-success)'], error: ['rgba(239,68,68,0.1)', 'var(--color-danger)'], info: ['rgba(0,180,216,0.1)', 'var(--color-primary)'] };
    const [bg, fg] = colors[type] || colors.info;
    $('tr-banner').innerHTML = `
      <div style="background:${bg}; color:${fg}; padding:0.75rem 1.25rem; border-radius:var(--radius-md); margin-bottom:1.25rem; display:flex; justify-content:space-between; align-items:center; gap:1rem; font-size:0.875rem; font-weight:500;">
        <span>${esc(msg)}</span>
        <button class="btn-icon" onclick="this.parentElement.remove()" title="Dismiss"><i class="ph ph-x"></i></button>
      </div>`;
  }

  Router.register('tax-records', render);
})();
