// js/propertyView.js
//
// Markup for one register unit, shared by the map panel, the Tax Records modal
// and the printable assessment card:
//
//   PropertyView.floorTable(u, { compact })   floor-wise assessment (area, rate, ALV, RV)
//   PropertyView.taxHeads(u)                  tax heads + total
//   PropertyView.details(u)                   owner / location / area particulars
//   openPropertyModal(propertyId)             "Full details" dialog
//   printPropertyCard(propertyId)             official card in the print preview

window.PropertyView = (function () {
  const sqft = v => (v ? `${fmtNum(v, 2)} sq.ft` : '');

  function floorTable(u, { compact = false } = {}) {
    if (!u.floors || !u.floors.length) return '<div class="pp-media-empty">No floor-wise assessment in the register.</div>';
    const rows = u.floors.map(f => `
      <tr>
        <td>${esc(floorLabel(f.floor))}${f.year ? `<span class="muted"> · ${esc(f.year)}</span>` : ''}</td>
        <td>${esc(f.construction)}${f.taxable ? '' : ' <span class="chip warn">Not taxable</span>'}</td>
        <td>${esc(f.use)}</td>
        <td class="num">${fmtNum(f.areaSqFt, 2)}</td>
        ${compact ? '' : `<td class="num">${fmtNum(f.areaSqM, 2)}</td><td class="num">${fmtNum(f.rate, 2)}</td>`}
        <td class="num">${fmtNum(f.alv)}</td>
        <td class="num">${fmtNum(f.rv)}</td>
      </tr>`).join('');
    return `
      <div class="floor-table-wrap">
        <table class="floor-table ${compact ? 'compact' : ''}">
          <thead><tr>
            <th>Floor</th><th>Construction</th><th>Use</th><th class="num">Area sq.ft</th>
            ${compact ? '' : '<th class="num">Area sq.m</th><th class="num">Rate ₹/sq.m</th>'}
            <th class="num">ALV ₹</th><th class="num">RV ₹</th>
          </tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr>
            <td colspan="${compact ? 4 : 6}">Total (built-up ${fmtNum(u.builtUpAreaSqFt, 2)} sq.ft)</td>
            <td class="num">${fmtNum(u.alv)}</td><td class="num">${fmtNum(u.rv)}</td>
          </tr></tfoot>
        </table>
      </div>`;
  }

  function taxHeads(u) {
    const taxes = u.taxes || {};
    return `
      <div class="tax-heads">
        ${TAX_HEADS.map(h => `
          <div class="tax-head ${taxes[h.key] ? '' : 'is-zero'}" title="${esc(h.mr)}">
            <span>${esc(h.label)}</span><small>${esc(h.mr)}</small><strong>${fmtMoney(taxes[h.key])}</strong>
          </div>`).join('')}
        <div class="tax-head total"><span>Total demand</span><small>एकूण</small><strong>${fmtMoney(u.totalTax)}</strong></div>
      </div>`;
  }

  function details(u) {
    const item = (lbl, html) => `<div><span>${esc(lbl)}</span><strong>${html}</strong></div>`;
    return `
      <div class="detail-grid">
        ${item('Owner / धारक', orNA(u.ownerName))}
        ${item('Occupant / भोगवटदार', orNA(u.occupantName))}
        ${item('Owner ID', orNA(u.ownerID))}
        ${item('Old property no.', orNA(u.propertyNoOld) + (u.oldWardNo ? ` <span class="data-na">(old ward ${esc(u.oldWardNo)})</span>` : ''))}
        ${item('Zone', orNA(u.zone ? 'Zone ' + u.zone : ''))}
        ${item('Category', orNA((u.categories || []).join(', ')))}
        ${item('Main use', orNA(u.primaryUse))}
        ${item('Building / shop name', orNA(u.shopBuildingName))}
        ${item('Address', orNA(u.address))}
        ${item('Plot area', orNA(u.plotAreaSqFt ? `${sqft(u.plotAreaSqFt)} (${fmtNum(u.plotAreaSqMtr, 2)} sq.m)` : ''))}
        ${item('Built-up area', orNA(sqft(u.builtUpAreaSqFt)))}
        ${item('Earliest construction year', orNA(u.constructionYear))}
      </div>
      ${(u.coOwners || []).length ? `<div class="sub-heading"><i class="ph ph-users"></i> Other names in the register</div>
        <div class="chip-list">${u.coOwners.map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div>` : ''}
      ${(u.remarks || []).length ? `<div class="sub-heading"><i class="ph ph-warning"></i> Survey remarks</div>
        <div class="chip-list">${u.remarks.map(n => `<span class="chip warn">${esc(n)}</span>`).join('')}</div>` : ''}`;
  }

  function paymentLine(u) {
    if (!u.paidAmount) return '';
    return `<div class="notice" style="margin-top:0.6rem;"><i class="ph ph-receipt"></i><div>
      Paid <strong>${fmtMoney(u.paidAmount)}</strong>${u.lastPaymentDate ? ' on ' + esc(u.lastPaymentDate) : ''}
      ${u.receiptNo ? ' (receipt ' + esc(u.receiptNo) + ')' : ''} • Pending <strong>${fmtMoney(u.pendingAmount)}</strong>
      • ${esc(u.paymentStatus)}</div></div>`;
  }

  return { floorTable, taxHeads, details, paymentLine };
})();

// ---------------------------------------------------------------------------
// "Full details" modal
// ---------------------------------------------------------------------------
window.openPropertyModal = function (propertyId) {
  const u = window.TaxDataService.getByPropertyId(propertyId);
  if (!u) return;
  let modal = document.getElementById('tr-detail-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'tr-detail-modal';
    modal.className = 'photo-lightbox-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    modal.addEventListener('click', e => {
      const action = e.target === modal ? 'close' : (e.target.closest('[data-pm]') || {}).dataset?.pm;
      const id = modal.dataset.propertyId;
      if (action === 'close') modal.classList.remove('active');
      else if (action === 'photos' || action === 'plans') window.openUnitMedia(id, action, Number(e.target.closest('[data-pm]').dataset.idx || 0));
      else if (action === 'print') window.printPropertyCard(id);
    });
    document.addEventListener('keydown', e => {
      const lightboxOpen = document.getElementById('photo-lightbox-modal').classList.contains('active');
      if (e.key === 'Escape' && !lightboxOpen) modal.classList.remove('active');
    });
  }
  modal.dataset.propertyId = u.propertyId;

  const media = (kind, files, cls, icon, text) => files.length ? `
    <div class="pm-media ${cls}" data-pm="${kind}" data-idx="0" title="Open viewer">
      <img src="${mediaUrl(kind, files[0])}" alt="${esc(text)}" loading="lazy">
      <span class="prop-panel-photo-badge"><i class="ph ${icon}"></i> ${esc(text)}</span>
    </div>` : '';

  modal.innerHTML = `
    <div class="photo-lightbox-dialog" style="max-width: 860px;">
      <div class="photo-lightbox-header">
        <div class="photo-lightbox-title"><i class="ph ph-receipt"></i> ${esc(unitTitle(u))} ${statusBadge(u.status)}</div>
        <button class="btn-icon" data-pm="close" title="Close (Esc)"><i class="ph ph-x"></i></button>
      </div>
      <div style="padding: 1.25rem 1.5rem; max-height: calc(88vh - 120px); overflow-y: auto;">
        ${u.photos.length || u.plans.length ? `
          <div style="display:grid; grid-template-columns:repeat(${u.photos.length && u.plans.length ? 2 : 1}, 1fr); gap:0.75rem; margin-bottom:0.75rem;">
            ${media('photos', u.photos, 'is-photo', 'ph-camera', `${u.photos.length} survey photo${u.photos.length > 1 ? 's' : ''}`)}
            ${media('plans', u.plans, 'is-plan', 'ph-blueprint', 'Floor plan')}
          </div>` : '<div class="notice warn" style="margin-bottom:0.75rem;"><i class="ph ph-image-broken"></i> No survey photo or plan for this unit.</div>'}

        ${PropertyView.details(u)}
        <div class="sub-heading"><i class="ph ph-stack"></i> Floor-wise assessment</div>
        ${PropertyView.floorTable(u)}
        <div class="sub-heading"><i class="ph ph-currency-inr"></i> Tax demand</div>
        ${PropertyView.taxHeads(u)}
        ${PropertyView.paymentLine(u)}
      </div>
      <div class="photo-lightbox-footer" style="display:flex; justify-content:space-between; align-items:center;">
        <button class="btn btn-primary btn-sm" data-pm="print"><i class="ph ph-printer"></i> Print assessment card</button>
        <button class="btn btn-secondary btn-sm" data-pm="close">Close</button>
      </div>
    </div>`;
  modal.classList.add('active');
};

// ---------------------------------------------------------------------------
// Printable assessment card (#property-print-modal in app.html)
// ---------------------------------------------------------------------------
window.printPropertyCard = function (propertyId) {
  const u = window.TaxDataService.getByPropertyId(propertyId);
  const modal = document.getElementById('property-print-modal');
  const sheet = document.getElementById('printable-property-card');
  if (!u || !modal || !sheet) return;

  const photo = u.photos[0], plan = u.plans[0];
  const mediaBox = (file, kind, title) => `
    <div class="official-media-box">
      ${file ? `<img src="${mediaUrl(kind, file)}" alt="${esc(title)}">` :
        '<div style="height:170px; display:flex; align-items:center; justify-content:center; color:#94a3b8; font-size:0.8rem; font-style:italic; background:#f8fafc;">Not available</div>'}
      <div class="official-media-caption">${esc(title)}${file ? ': ' + esc(file.split('/').pop()) : ''}</div>
    </div>`;

  sheet.innerHTML = `
    <div class="official-header">
      <div class="official-crest"><i class="ph ph-buildings"></i></div>
      <h2>${esc(APP_CONFIG.councilNameMr)}, जि. ${esc(APP_CONFIG.districtMr)}</h2>
      <h3>${esc(APP_CONFIG.councilName.toUpperCase())} (DIST. ${esc(APP_CONFIG.district.toUpperCase())})</h3>
      <p>मालमत्ता कर आकारणी पत्रक</p>
      <div class="official-doc-title">Property Assessment Card</div>
    </div>

    <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:6px; padding:0.65rem 1rem; margin-bottom:1rem; display:grid; grid-template-columns:repeat(4, 1fr); gap:0.5rem; text-align:center;">
      ${[['Ward', u.wardNo], ['Property no.', u.propertyNo + (u.partitionNo ? '/' + u.partitionNo : '')],
         ['Old property no.', u.propertyNoOld || '—'], ['Zone', u.zone || '—']].map(([l, v]) => `
        <div><div style="font-size:0.68rem; color:#64748b; font-weight:700; text-transform:uppercase;">${esc(l)}</div>
        <div style="font-size:1rem; font-weight:800; color:var(--color-primary); margin-top:0.15rem;">${esc(v)}</div></div>`).join('')}
    </div>

    <div class="official-section-title"><i class="ph ph-user"></i> 1. Owner & property particulars / मालमत्ता धारकाची माहिती</div>
    ${PropertyView.details(u)}

    <div class="official-section-title"><i class="ph ph-image"></i> 2. Survey photo & plan / छायाचित्र व आराखडा</div>
    <div class="official-media-row">${mediaBox(photo, 'photos', 'Survey photo')}${mediaBox(plan, 'plans', 'Floor plan')}</div>

    <div class="official-section-title"><i class="ph ph-stack"></i> 3. Floor-wise assessment / मजलानिहाय आकारणी</div>
    ${PropertyView.floorTable(u)}

    <div class="official-section-title"><i class="ph ph-currency-inr"></i> 4. Tax demand / कर आकारणी</div>
    ${PropertyView.taxHeads(u)}
    <p style="margin-top:1rem; font-size:0.7rem; color:#64748b;">
      Status: ${esc(u.status)} • Source: assessment register (ALL WARD.xlsx) • Printed ${esc(new Date().toLocaleString('en-IN'))}
    </p>`;

  modal.classList.add('active');
};
