// js/mapTools.js
//
// Map tools wired by GisMap once the view is ready:
//   identify  - click a building footprint to open its property panel; any other feature
//               (pole, well, road, water body, ward ...) opens a popup
//   search    - find register units (in the selected ward, or all wards when no footprints exist)
//   buffer    - 100 m circle; counts footprints, register units, electric poles and wells inside
//   measure   - area and distance (esri/widgets/Measurement)

window.MapTools = (function () {
  let identifyOn = true;
  let bufferOn = false;

  function init(view) {
    require(['esri/widgets/Measurement'], Measurement => {
      const measurement = new Measurement({ view });
      view.ui.add(measurement, 'top-right');
      [['tool-measure-area', 'area'], ['tool-measure-line', 'distance']].forEach(([id, tool]) => {
        const btn = document.getElementById(id);
        btn.addEventListener('click', () => {
          const wasActive = btn.classList.contains('active');
          document.querySelectorAll('#tool-measure-area, #tool-measure-line').forEach(b => b.classList.remove('active'));
          if (wasActive) {
            measurement.clear();
          } else {
            measurement.activeTool = tool;
            btn.classList.add('active');
          }
        });
      });
    });

    document.getElementById('tool-identify').addEventListener('click', e => {
      identifyOn = !identifyOn;
      e.currentTarget.classList.toggle('active', identifyOn);
    });
    document.getElementById('tool-buffer').addEventListener('click', e => {
      bufferOn = !bufferOn;
      e.currentTarget.classList.toggle('active', bufferOn);
      if (!bufferOn) view.graphics.removeAll();
    });

    view.on('click', event => (bufferOn ? buffer(view, event.mapPoint) : identify(view, event)));
    setupSearch(view);
  }

  function identify(view, event) {
    if (!identifyOn) return;
    view.hitTest(event, { include: window.GisMap.identifiableLayers() })
      .then(res => {
        // Most specific first (pole > well > building > road ... > ward); the council and
        // development-plan outlines only answer when nothing else is under the cursor.
        const order = window.GisMap.identifiableLayers();
        const outlines = window.GisMap.outlineLayers();
        let hits = res.results.map(r => r.graphic).filter(g => g && order.includes(g.layer))
          .sort((a, b) => order.indexOf(a.layer) - order.indexOf(b.layer));
        if (hits.some(g => !outlines.includes(g.layer))) hits = hits.filter(g => !outlines.includes(g.layer));
        const building = hits.find(g => g.layer === window.GisMap.buildingLayer());
        const aiBuilding = hits.find(g => g.layer === window.GisMap.layer('openBuildings'));
        if (building) {
          view.closePopup();
          window.PropertyPanel.openFootprint(building.attributes.OBJECTID);
        } else if (aiBuilding && !['electricPoles', 'wells'].some(k => hits[0].layer === window.GisMap.layer(k))) {
          view.closePopup();
          window.PropertyPanel.openBuilding(aiBuilding.attributes.plusCode);
        } else if (hits.length) {
          view.openPopup({ features: hits, location: event.mapPoint });
        } else {
          view.closePopup();
        }
      })
      .catch(err => log.warn('Map', 'Identify failed:', err.message || err));
  }

  function buffer(view, center) {
    require(['esri/Graphic', 'esri/geometry/Circle'], (Graphic, Circle) => {
      const circle = new Circle({ center, radius: 100, radiusUnit: 'meters', geodesic: true });
      view.graphics.removeAll();
      view.graphics.addMany([
        new Graphic({ geometry: circle, symbol: { type: 'simple-fill', color: [0, 180, 216, 0.22], outline: { color: [0, 180, 216, 0.9], width: 2 } } }),
        new Graphic({ geometry: center, symbol: { type: 'simple-marker', color: [239, 68, 68, 0.9], size: 8 } })
      ]);
      const count = (key, where = '1=1') => {
        const layer = window.GisMap.layer(key);
        return layer ? layer.queryFeatureCount({ geometry: circle, spatialRelationship: 'intersects', where }) : Promise.resolve(null);
      };
      const buildings = window.GisMap.buildingLayer();
      Promise.all([
        buildings ? buildings.queryFeatures({ geometry: circle, spatialRelationship: 'intersects', outFields: ['unitsCount'] }) : null,
        count('electricPoles'), count('electricPoles', "Streetlight_Available = 'Y'"), count('wells'), count('openBuildings')
      ]).then(([b, poles, lit, wells, aiBuildings]) => {
        const lines = ['100 m buffer:'];
        if (aiBuildings !== null) lines.push(`• ${aiBuildings} buildings (AI-detected footprints)`);
        if (b) lines.push(`• ${b.features.length} building footprints, ${b.features.reduce((t, f) => t + (Number(f.attributes.unitsCount) || 0), 0)} register units`);
        if (poles !== null) lines.push(`• ${poles} electric poles (${lit} with streetlight)`);
        if (wells !== null) lines.push(`• ${wells} wells`);
        alert(lines.join('\n'));
      }).catch(err => log.warn('Map', 'Buffer query failed:', err.message || err));
    });
  }

  function setupSearch(view) {
    const input = document.getElementById('map-search-input');
    const list = document.getElementById('search-results-list');
    let timer = null;

    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const q = input.value.trim();
        if (!q) { list.innerHTML = ''; return; }
        // With footprints, search follows the selected ward (as in the Shahapur portal) unless the
        // query names its own ward (W5-10, 5-10-1). Without footprints all wards are searched and
        // the result's ward is then selected on the map.
        const namesWard = /^\s*w?\d+\s*-\s*\d+/i.test(q);
        const ward = hasFootprints() && !namesWard ? window.GisMap.selectedWard() : null;
        if (hasFootprints() && !namesWard && !ward) {
          list.innerHTML = '<div class="search-item text-muted">Select a ward in the Query section first, or type W&lt;ward&gt;-&lt;property&gt;.</div>';
          return;
        }
        const matches = window.TaxDataService.searchRecords(q, ward || 'All');
        list.innerHTML = matches.slice(0, 12).map(u => `
          <div class="search-item" data-id="${u.propertyId}">
            <div>
              <div style="font-weight:700; color:#0f172a;">${orNA(u.ownerName)}</div>
              <div style="font-size:0.75rem; color:#64748b; margin-top:0.15rem;">
                ${esc(u.propIdentifier)}${u.propertyNoOld ? ` • Old ${esc(u.propertyNoOld)}` : ''} • ${fmtMoney(u.totalTax)} • ${esc(u.status)}
                ${u.buildingIds.length || window.BuildingLinks.forProperty(u).length ? ' • <span class="on-map-badge"><i class="ph ph-map-pin"></i> on map</span>' : ''}
              </div>
            </div>
          </div>`).join('') || `<div class="search-item text-muted">No property matches "${esc(q)}"${ward ? ` in ward ${esc(ward)}` : ''}.</div>`;
        if (matches.length > 12) list.insertAdjacentHTML('beforeend', `<div class="search-item text-muted">${matches.length - 12} more — refine the search.</div>`);
      }, 150);
    });

    list.addEventListener('click', e => {
      const item = e.target.closest('[data-id]');
      if (!item) return;
      const u = window.TaxDataService.getByPropertyId(item.dataset.id);
      document.getElementById('map-search-box').classList.add('hidden');
      document.getElementById('tool-search').classList.remove('active');
      window.PropertyPanel.openUnit(u);
      zoomToUnit(view, u);
    });
  }

  /** Zoom to the unit's footprint; without one, select its ward so it is still placed on the map. */
  function zoomToUnit(view, u) {
    const id = u && u.buildingIds[0];
    const f = id && ((window.BUILDINGS_DATA || {}).features || []).find(b => b.properties.OBJECTID === id);
    const linked = u && window.BuildingLinks.forProperty(u)[0];
    if (linked && !f) {
      window.GisMap.zoomToBuilding(linked);
    } else if (f) {
      const [x, y] = f.properties.centroid;
      view.goTo({ center: [x, y], zoom: 19 }).catch(() => {});
    } else if (u && hasWardBoundaries()) {
      window.GisMap.focusWard(u.wardNo);
    }
  }

  return { init, zoomToUnit: u => zoomToUnit(window.GisMap.view(), u) };
})();
