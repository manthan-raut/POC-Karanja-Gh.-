// js/propertyPanel.js
//
// Right-hand property panel on the map. A property can have several units (main unit +
// partitions such as 6/1, 6/2); the panel shows ONE unit at a time with a slider, and
// every photo / plan shown belongs to that exact unit (ward-property-partition).
//
//   PropertyPanel.openUnit(unit)          from search: the unit's property, that unit first
//   PropertyPanel.openFootprint(objectId) from identify: every unit tagged on the footprint
//   PropertyPanel.openBuilding(plusCode)  from identify on a building: the properties matched to it
//                                         (js/buildingLinks.js)
//   PropertyPanel.close()

window.PropertyPanel = (function () {
  const state = { units: [], idx: 0, media: 'photos', mediaIdx: 0, building: null };
  const Links = () => window.BuildingLinks;
  const $ = id => document.getElementById(id);

  function openUnit(unit) {
    if (!unit) return;
    state.building = null;
    const units = window.TaxDataService.getAllByPropertyNo(unit.wardNo, unit.propertyNo);
    show(units, Math.max(0, units.findIndex(u => u.unitKey === unit.unitKey)));
    if (unit.buildingIds.length) window.GisMap.highlightBuilding(unit.buildingIds[0]);
  }

  // ---------------------------------------------------------------------------
  // Building footprint: the properties matched to it
  // ---------------------------------------------------------------------------
  function openBuilding(code) {
    const f = window.GisMap.buildingFeature(code);
    if (!f) return;
    state.building = code;
    window.GisMap.highlightGeometry(f.geometry);
    const units = Links().unitsForBuilding(code);
    if (units.length) { show(units, 0); return; }
    $('prop-detail-content').innerHTML = `
      <div class="pp-header">
        <div class="pp-eyebrow">Building footprint</div>
        <h3 class="pp-title">No register property on this building</h3>
        ${buildingFacts(code)}
      </div>
      <div class="pp-empty">${f.properties.wardNo ? `Ward ${esc(f.properties.wardNo)} has more buildings than register properties; this one has none matched.` : 'This building lies outside the ward boundaries.'}</div>`;
    $('property-detail-panel').classList.remove('hidden');
  }

  function buildingFacts(code) {
    const p = window.GisMap.buildingFeature(code).properties;
    return `<div class="pp-bfacts">
      <span><i class="ph ph-map-pin-area" aria-hidden="true"></i> ${p.wardNo ? `Ward ${esc(p.wardNo)}` : 'Outside the wards'}</span>
      <span><i class="ph ph-ruler" aria-hidden="true"></i> ${fmtNum(p.areaSqM, 0)} m² <small>(${fmtNum(p.areaSqM * 10.7639)} sq.ft)</small></span>
    </div>`;
  }

  /** Strip above the record when it was opened from a building. */
  function buildingStrip(code) {
    const keys = Links().forBuilding(code);
    const verified = Links().isVerified(code);
    return `<div class="pp-building-strip ${verified ? '' : 'approx'}">
      <div class="pp-bs-head"><span class="pp-bs-badge"><i class="ph ${verified ? 'ph-seal-check' : 'ph-buildings'}" aria-hidden="true"></i>
        Building · ${keys.length === 1 ? '1 property' : `${keys.length} properties`}</span>
        <span class="pp-bs-tag" title="${esc(Links().method)}">${verified ? 'Verified' : 'Approximate match'}</span></div>
      ${buildingFacts(code)}
    </div>`;
  }

  function openFootprint(objectId) {
    const f = ((window.BUILDINGS_DATA || {}).features || []).find(b => b.properties.OBJECTID === Number(objectId));
    if (!f) return;
    state.building = null;
    const units = f.properties.units.map(x => window.TaxDataService.getByPropertyId(x.propertyId)).filter(Boolean);
    window.GisMap.highlightBuilding(objectId);
    if (units.length) {
      show(units, 0);
    } else {
      $('prop-detail-content').innerHTML = `<div class="pp-empty">This footprint is not tagged with a register property (tag: "${esc(f.properties.newPropNo || '—')}").</div>`;
      $('property-detail-panel').classList.remove('hidden');
    }
  }

  function close() {
    const panel = $('property-detail-panel');
    if (panel) panel.classList.add('hidden');
    state.building = null;
    window.GisMap.highlightBuilding(null);
  }

  function show(units, startIdx) {
    const content = $('prop-detail-content');
    if (!content || !units.length) return;
    Object.assign(state, { units, idx: startIdx });
    const first = units[0];

    content.innerHTML = `
      ${state.building ? buildingStrip(state.building) : ''}
      <div class="pp-header pd-header">
        <div class="pp-eyebrow">Ward ${esc(first.wardNo)}${first.zone ? ' · Zone ' + esc(first.zone) : ''}${units.length > 1 ? ` · ${units.length} units` : ''}</div>
        <h3 class="pp-title pd-title">Property W${esc(first.wardNo)}-${esc(first.propertyNo)}</h3>
        ${first.shopBuildingName ? `<div class="pd-subtitle">${esc(first.shopBuildingName)}</div>` : ''}
      </div>
      ${units.length > 1 ? `
        <div class="pp-slider" aria-label="Unit slider">
          <div class="pp-slider-row">
            <button class="unit-slider-btn" data-action="step" data-delta="-1" title="Previous unit (←)"><i class="ph ph-caret-left"></i></button>
            <div class="pp-slider-label">
              <span class="unit-slider-badge">UNIT <span id="pp-unit-num">1</span> / ${units.length}</span>
              <span class="pp-slider-name" id="pp-unit-name"></span>
            </div>
            <button class="unit-slider-btn" data-action="step" data-delta="1" title="Next unit (→)"><i class="ph ph-caret-right"></i></button>
          </div>
          <input type="range" class="pp-range" id="pp-unit-range" min="0" max="${units.length - 1}" step="1" value="0" aria-label="Choose unit">
          <select class="pp-jump" id="pp-unit-jump" aria-label="Jump to unit">
            ${units.map((u, i) => `<option value="${i}">${esc(unitLabel(u))} — ${esc(u.ownerName || 'Owner not recorded')}</option>`).join('')}
          </select>
        </div>` : ''}
      <div id="pp-unit"></div>
      <div class="pp-footer">
        <span><i class="ph ph-database"></i> ${esc(APP_CONFIG.councilName)} register</span>
        <button class="btn btn-secondary btn-sm" data-action="close">Close</button>
      </div>`;

    content.onclick = onClick;
    const range = $('pp-unit-range'), jump = $('pp-unit-jump');
    if (range) range.oninput = e => goTo(Number(e.target.value));
    if (jump) jump.onchange = e => goTo(Number(e.target.value));
    goTo(startIdx);
    $('property-detail-panel').classList.remove('hidden');
  }

  function onClick(e) {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const u = state.units[state.idx];
    switch (el.dataset.action) {
      case 'step': goTo(state.idx + Number(el.dataset.delta)); break;
      case 'media-mode': state.media = el.dataset.mode; state.mediaIdx = 0; renderMedia(); break;
      case 'media-pick': state.mediaIdx = Number(el.dataset.idx); renderMedia(); openViewer(); break;
      case 'media-open': openViewer(); break;
      case 'print': window.printPropertyCard(u.propertyId); break;
      case 'details': window.openPropertyModal(u.propertyId); break;
      case 'close': close(); break;
      case 'show-building': window.GisMap.zoomToBuilding(el.dataset.code); break;
    }
  }

  function goTo(idx) {
    if (isNaN(idx) || idx < 0 || idx >= state.units.length) return;
    state.idx = idx;
    const u = state.units[idx];
    state.media = u.photos.length ? 'photos' : 'plans';
    state.mediaIdx = 0;

    const set = (id, fn) => { const el = $(id); if (el) fn(el); };
    set('pp-unit-num', el => { el.textContent = idx + 1; });
    set('pp-unit-name', el => { el.textContent = unitLabel(u); });
    set('pp-unit-range', el => { el.value = idx; });
    set('pp-unit-jump', el => { el.value = idx; });
    document.querySelectorAll('#prop-detail-content [data-action="step"]').forEach(btn => {
      btn.disabled = btn.dataset.delta === '-1' ? idx === 0 : idx === state.units.length - 1;
    });

    const fact = (icon, label, value, wide) => `<div class="pd-fact${wide ? ' wide' : ''}"><i class="ph ${icon}" aria-hidden="true"></i>
      <div><span>${esc(label)}</span><strong>${value === '' || value == null ? '<em>Not recorded</em>' : value}</strong></div></div>`;
    const area = (sqft, sqm) => (sqft ? `${fmtNum(sqft, 2)} sq.ft <small>(${fmtNum(sqm, 2)} m²)</small>` : '');
    const paid = u.paidAmount || 0, pending = u.pendingAmount != null ? u.pendingAmount : Math.max(0, u.totalTax - paid);
    const paidPct = u.totalTax ? Math.min(100, Math.round(100 * paid / u.totalTax)) : 0;
    const heads = TAX_HEADS.filter(h => (u.taxes || {})[h.key]);

    $('pp-unit').innerHTML = `
      <div class="pp-unit pd">
        <div id="pp-media"></div>

        <section class="pd-owner-card" aria-label="Owner">
          <div class="pd-owner-top">
            <div class="pp-unit-tags">
              <span class="prop-unit-flat-badge">${esc(unitLabel(u))}</span>
              ${u.propertyNoOld ? `<span class="prop-unit-old-badge" title="Old property number">Old ${esc(u.propertyNoOld)}</span>` : ''}
              ${u.ownerID ? `<span class="prop-unit-old-badge" title="Owner ID">${esc(u.ownerID)}</span>` : ''}
            </div>
            ${statusBadge(u.status)}
          </div>
          <div class="pd-label">Owner</div>
          <div class="pd-owner" lang="mr">${orNA(u.ownerName)}</div>
          ${(u.coOwners || []).length ? `<div class="pd-occupant" lang="mr">With ${esc(u.coOwners.join(', '))}</div>` : ''}
          ${u.occupantName ? `<div class="pd-occupant"><i class="ph ph-user" aria-hidden="true"></i> Occupant: <span lang="mr">${esc(u.occupantName)}</span></div>` : ''}
        </section>

        ${locationRow(u)}

        <section class="pd-tax" aria-label="Tax">
          <div class="pd-tax-main">
            <div><span>Annual tax demand</span><strong>${fmtMoney(u.totalTax)}</strong></div>
            <div class="pd-tax-rv"><span>Rateable value</span><b>${fmtMoney(u.rv)}</b></div>
          </div>
          <div class="pd-pay" role="progressbar" aria-label="Paid" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${paidPct}"><span style="width:${paidPct}%"></span></div>
          <div class="pd-pay-legend"><span><i class="dot paid"></i> Paid ${fmtMoney(paid)}</span><span><i class="dot due"></i> Pending ${fmtMoney(pending)}</span></div>
          ${heads.length ? `<details class="pd-details">
            <summary>Tax breakdown <small>${heads.length} heads</small></summary>
            <table class="pd-heads">${heads.map(h => `<tr><th>${esc(h.label)} <small lang="mr">${esc(h.mr)}</small></th><td>${fmtMoney(u.taxes[h.key])}</td></tr>`).join('')}
              ${u.wholePropertyCharges ? `<tr><th>Whole-property charges</th><td>${fmtMoney(u.wholePropertyCharges)}</td></tr>` : ''}
              <tr class="total"><th>Total</th><td>${fmtMoney(u.totalTax)}</td></tr></table>
          </details>` : ''}
        </section>

        <section aria-label="Property details">
          <h4 class="pd-section-title">Property</h4>
          <div class="pd-facts">
            ${fact('ph-tag', 'Category', esc((u.categories || []).join(', ')))}
            ${fact('ph-house-line', 'Main use', esc(u.primaryUse || ''))}
            ${fact('ph-square', 'Plot area', area(u.plotAreaSqFt, u.plotAreaSqMtr))}
            ${fact('ph-buildings', 'Built-up area', area(u.builtUpAreaSqFt, u.builtUpAreaSqMtr))}
            ${fact('ph-stack', 'Floors', u.floorsCount ? fmtNum(u.floorsCount) : '')}
            ${fact('ph-calendar-blank', 'Built in', u.constructionYear || '')}
            ${fact('ph-map-pin-line', 'Address', esc(u.address || ''), true)}
          </div>
        </section>

        ${u.floors.length ? `<details class="pd-details pd-floors">
          <summary>Floor-wise assessment <small>${u.floors.length} row${u.floors.length === 1 ? '' : 's'}</small></summary>
          ${PropertyView.floorTable(u, { compact: true })}
        </details>` : ''}

        <div class="pp-actions">
          <button class="btn btn-primary btn-sm" data-action="details"><i class="ph ph-eye"></i> Full details</button>
          <button class="btn btn-secondary btn-sm" data-action="print"><i class="ph ph-printer"></i> Print card</button>
        </div>
      </div>`;
    renderMedia();
  }

  /** Where the property is on the map. */
  function locationRow(u) {
    if (state.building || u.buildingIds.length || !(window.GIS_LAYERS || {}).openBuildings) return '';
    const code = Links().forProperty(u)[0];
    if (!code) return '';
    return `<div class="pp-location placed"><i class="ph ph-map-pin" aria-hidden="true"></i>
      <div><strong>On the map</strong><span>${Links().isVerified(code) ? 'Verified building' : 'Approximate building (by property-number order)'}</span></div>
      <button type="button" class="pp-link-btn" data-action="show-building" data-code="${esc(code)}">Show</button></div>`;
  }

  function renderMedia() {
    const box = $('pp-media');
    const u = state.units[state.idx];
    if (!box || !u) return;
    if (!u.photos.length && !u.plans.length) {
      box.innerHTML = '<div class="pp-media-empty"><i class="ph ph-image-broken"></i> No photo or plan for this unit</div>';
      return;
    }
    const kind = state.media === 'plans' && u.plans.length ? 'plans' : 'photos';
    const items = u[kind];
    const file = items[Math.min(state.mediaIdx, items.length - 1)];
    const caption = kind === 'plans' ? 'Plan' : photoLabel(file);
    box.innerHTML = `
      <div class="pp-media-tabs">
        <button class="prop-media-tab ${kind === 'photos' ? 'active' : ''}" data-action="media-mode" data-mode="photos" ${u.photos.length ? '' : 'disabled'}>
          <i class="ph ph-camera"></i> Photos <span class="badge">${u.photos.length}</span></button>
        <button class="prop-media-tab ${kind === 'plans' ? 'active' : ''}" data-action="media-mode" data-mode="plans" ${u.plans.length ? '' : 'disabled'}>
          <i class="ph ph-blueprint"></i> Plan <span class="badge">${u.plans.length}</span></button>
      </div>
      <div class="pp-media-hero ${kind === 'plans' ? 'is-plan' : ''}" data-action="media-open" title="Open viewer with zoom">
        <img src="${mediaUrl(kind, file)}" alt="${esc(caption)} of ${esc(u.unitKey)}" loading="lazy" onerror="this.closest('.pp-media-hero').classList.add('is-missing')">
        <span class="pp-media-caption"><i class="ph ${kind === 'plans' ? 'ph-blueprint' : 'ph-camera'}"></i> ${esc(caption)}</span>
        <span class="pp-media-zoom"><i class="ph ph-magnifying-glass-plus"></i> Zoom</span>
      </div>
      ${items.length > 1 ? `<div class="pp-thumbs">${items.map((f, i) => `
        <button class="pp-thumb ${f === file ? 'active' : ''}" data-action="media-pick" data-idx="${i}" title="${esc(f)}">
          <img src="${mediaUrl(kind, f)}" alt="" loading="lazy"><span>${esc(kind === 'plans' ? 'Plan ' + (i + 1) : photoLabel(f).replace('Photo ', ''))}</span></button>`).join('')}</div>` : ''}`;
  }

  function openViewer() {
    const u = state.units[state.idx];
    window.openMediaViewer({ photos: u.photos, plans: u.plans, mode: state.media, index: state.mediaIdx, caption: `${unitTitle(u)} • ${unitLabel(u)}` });
  }

  // ← / → move through units while the panel is open (the viewer handles its own keys)
  document.addEventListener('keydown', e => {
    const panel = $('property-detail-panel');
    if (!panel || panel.classList.contains('hidden') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if ($('photo-lightbox-modal').classList.contains('active') || ($('tr-detail-modal') || {}).classList?.contains('active')) return;
    if (e.key === 'ArrowLeft') goTo(state.idx - 1);
    if (e.key === 'ArrowRight') goTo(state.idx + 1);
  });

  return { openUnit, openFootprint, openBuilding, close };
})();
