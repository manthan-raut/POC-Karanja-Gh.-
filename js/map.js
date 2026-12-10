// js/map.js
//
// GIS map (ArcGIS Maps SDK 4.29): view, layers, basemaps, layer list, legend and ward query.
//
// Local layers come from data/*.js built by scripts/build_data.py, all in lon/lat (WGS84):
//   COUNCIL_DATA    council boundary              (shapefile_bnd/Karanja_council_boundary.shp)
//   WARDS_DATA      ward boundaries, each carrying its register figures and asset counts
//   GIS_LAYERS      development-plan limit + reference layers from the GDB
//                   (land use, water bodies, roads, dividers, footpaths, wells, electric poles)
//   GIS_LAYERS.openBuildings  AI-detected building footprints (Google Open Buildings), linked to
//                   register properties on the map through js/buildingLinks.js
//   BUILDINGS_DATA  surveyed building footprints tagged with Property_No (once 'Built_up' is supplied)
// Identify / search / buffer / measure live in js/mapTools.js.

window.GisMap = (function () {
  let view = null, map = null, maskLayer = null, highlightLayer = null, wardHighlight = null, selectedGraphic = null;
  let Esri = {};             // ArcGIS classes kept after require()
  let currentWard = 'All';
  const layers = {};         // key -> FeatureLayer (local data)
  const external = {};       // Google tiles + MRSAC admin WMS
  const wardGeometry = {};   // ward no -> Esri polygon (lon/lat)

  const fc = name => ((window[name] || {}).features || []);
  const gis = key => ((window.GIS_LAYERS || {})[key] || {}).features || [];

  // ---------------------------------------------------------------------------
  // Symbols & renderers
  // ---------------------------------------------------------------------------
  const fill = (color, outline = [0, 0, 0, 0], width = 0.5, style = 'solid') =>
    ({ type: 'simple-fill', color, outline: { color: outline, width, style } });
  const marker = (color, size, outline = [255, 255, 255, 0.9]) =>
    ({ type: 'simple-marker', style: 'circle', color, size, outline: { color: outline, width: 1 } });
  const unique = (field, entries, fallback, fallbackLabel = 'Other') => ({
    type: 'unique-value', field, defaultSymbol: fallback, defaultLabel: fallbackLabel,
    uniqueValueInfos: entries.map(([value, symbol, label]) => ({ value, symbol, label: label || value }))
  });

  // Ward theme: which register figure colours the ward polygons
  const WARD_THEMES = {
    none: { label: 'Outline only' },
    totalTax: { label: 'Tax demand', format: v => fmtLakh(v) },
    totalProperties: { label: 'Properties', format: v => fmtNum(v) },
    density: { label: 'Properties per hectare', format: v => fmtNum(v, 1) },
    assessedPct: { label: 'Assessed %', format: v => `${fmtNum(v, 1)}%` },
    streetlightPct: { label: 'Poles with streetlight %', format: v => `${fmtNum(v, 1)}%` },
    buildingDensity: { label: 'Buildings per hectare (AI)', format: v => fmtNum(v, 1) }
  };
  const WARD_RAMP = [[224, 247, 250], [128, 222, 234], [38, 198, 218], [0, 131, 143], [0, 77, 87]];
  const WARD_OUTLINE = [255, 255, 255, 0.95];

  function wardRenderer(theme) {
    if (theme === 'none') return { type: 'simple', symbol: fill([0, 0, 0, 0], WARD_OUTLINE, 1.6), label: 'Ward' };
    const values = fc('WARDS_DATA').map(f => wardAttributes(f.properties)[theme]).sort((a, b) => a - b);
    // Five quantile classes; duplicate breaks collapse so every class is non-empty
    const breaks = [...new Set([1, 2, 3, 4].map(i => values[Math.floor(i * values.length / 5)]))];
    const bounds = [values[0], ...breaks, values[values.length - 1]];
    const fmt = WARD_THEMES[theme].format;
    const infos = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      if (bounds[i + 1] < bounds[i]) continue;
      const color = WARD_RAMP[Math.round(i * (WARD_RAMP.length - 1) / Math.max(1, bounds.length - 2))];
      infos.push({ minValue: bounds[i], maxValue: bounds[i + 1], label: `${fmt(bounds[i])} – ${fmt(bounds[i + 1])}`, symbol: fill([...color, 0.55], WARD_OUTLINE, 1.6) });
    }
    return { type: 'class-breaks', field: theme, legendOptions: { title: WARD_THEMES[theme].label }, classBreakInfos: infos };
  }

  /** Attributes of a ward polygon, including the derived theme fields. */
  function wardAttributes(p) {
    return {
      OBJECTID: p.OBJECTID, Ward_No: String(p.Ward_No), areaHa: p.areaHa,
      totalProperties: p.totalProperties, assessedCount: p.assessedCount, totalTax: p.totalTax, withPhoto: p.withPhoto,
      electricPoles: p.electricPoles, streetlights: p.streetlights, wells: p.wells, publicWells: p.publicWells, waterbodies: p.waterbodies,
      buildings: p.buildings || 0, buildingAreaSqM: p.buildingAreaSqM || 0,
      buildingDensity: p.areaHa ? (p.buildings || 0) / p.areaHa : 0,
      density: p.areaHa ? p.totalProperties / p.areaHa : 0,
      assessedPct: p.totalProperties ? 100 * p.assessedCount / p.totalProperties : 0,
      streetlightPct: p.electricPoles ? 100 * p.streetlights / p.electricPoles : 0
    };
  }

  // ---------------------------------------------------------------------------
  // Popups (opened by MapTools.identify)
  // ---------------------------------------------------------------------------
  const rows = pairs => `<table class="map-popup-table">${pairs.filter(Boolean)
    .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v === '' || v === null || v === undefined ? '<span class="text-muted">Not recorded</span>' : v}</td></tr>`).join('')}</table>`;
  const attr = (graphic, key) => esc(graphic.attributes[key] == null ? '' : graphic.attributes[key]);
  // Content is returned as an element: HTML strings are sanitised by the popup (it strips
  // attributes), and an element lets buttons carry real event handlers.
  const element = html => Object.assign(document.createElement('div'), { innerHTML: html });
  const popup = (title, content) => ({ title, content: ({ graphic }) => element(content(graphic)), outFields: ['*'] });

  const wardPopup = popup('Ward {Ward_No}', g => {
    const a = g.attributes;
    return rows([
      ['Area', `${fmtNum(a.areaHa, 2)} ha`],
      ['Properties (register)', `${fmtNum(a.totalProperties)} &nbsp;<span class="text-muted">(${fmtNum(a.density, 1)} / ha)</span>`],
      ['Assessed', `${fmtNum(a.assessedCount)} (${fmtNum(a.assessedPct, 1)}%)`],
      ['Tax demand', fmtMoney(a.totalTax)],
      ['With survey photo', fmtNum(a.withPhoto)],
      ['Electric poles', `${fmtNum(a.electricPoles)} &nbsp;<span class="text-muted">(${fmtNum(a.streetlights)} with streetlight)</span>`],
      ['Wells', `${fmtNum(a.wells)} &nbsp;<span class="text-muted">(${fmtNum(a.publicWells)} public)</span>`],
      a.buildings ? ['Buildings (AI-detected)', `${fmtNum(a.buildings)} &nbsp;<span class="text-muted">(${fmtNum(a.buildingAreaSqM / 10000, 2)} ha roof area)</span>`] : null
    ]) + `<button type="button" class="btn-popup-action"><i class="ph ph-map-pin-area"></i> Select ward ${esc(a.Ward_No)}</button>`;
  });
  // The button selects the ward (summary card, highlight, zoom)
  const wardContent = wardPopup.content;
  wardPopup.content = ctx => {
    const el = wardContent(ctx);
    el.querySelector('.btn-popup-action').addEventListener('click', () => { view.closePopup(); focusWard(ctx.graphic.attributes.Ward_No); });
    return el;
  };

  // ---------------------------------------------------------------------------
  // Layer catalogue (bottom to top). `fields` are the attributes kept on each graphic.
  // ---------------------------------------------------------------------------
  const LAYER_DEFS = [
    {
      key: 'landUse', swatch: 'background:linear-gradient(135deg,#ef7a7a 0 33%,#e6d67c 33% 66%,#a7c478 66%)', group: 'Land & water', title: 'Land use', geometryType: 'polygon', visible: false,
      features: () => gis('landUse'), fields: ['Type'],
      renderer: unique('Type', [
        ['Urban', fill([239, 122, 122, 0.35])], ['Cropland', fill([230, 214, 124, 0.45])],
        ['Scrubland', fill([167, 196, 120, 0.45])], ['Fallow land', fill([222, 184, 135, 0.45])],
        ['Reservior/Tank', fill([100, 160, 230, 0.5]), 'Reservoir / tank'], ['River', fill([100, 160, 230, 0.5])]
      ], fill([200, 200, 200, 0.4])),
      popupTemplate: popup('Land use', g => rows([['Type', attr(g, 'Type')]]))
    },
    {
      key: 'dpLimit', swatch: 'border:2px dashed #ea580c', group: 'Boundaries', title: 'Development plan limit', geometryType: 'polygon', visible: false,
      features: () => gis('dpLimit'), fields: ['areaSqKm'],
      renderer: { type: 'simple', symbol: fill([0, 0, 0, 0], [234, 88, 12, 0.95], 2, 'dash'), label: 'Development plan limit' },
      popupTemplate: popup('Development plan limit', g => rows([['Area', g.attributes.areaSqKm ? `${fmtNum(g.attributes.areaSqKm, 2)} sq.km` : '']]))
    },
    {
      key: 'waterbodies', swatch: 'background:rgba(56,140,230,.7);border:1px solid #1e5ac8', group: 'Land & water', title: 'Water bodies', geometryType: 'polygon', visible: false,
      features: () => gis('waterbodies'), fields: ['Type'],
      renderer: { type: 'simple', symbol: fill([56, 140, 230, 0.6], [30, 90, 200, 0.9], 0.6), label: 'Water body' },
      popupTemplate: popup('Water body', g => rows([['Type', attr(g, 'Type')]]))
    },
    {
      key: 'roads', swatch: 'background:linear-gradient(135deg,#3c3c42 0 50%,#d6d6d6 50%)', group: 'Infrastructure', title: 'Roads', geometryType: 'polygon', visible: false,
      features: () => gis('roads'), fields: ['Type', 'Width'],
      renderer: unique('Type', [
        ['Tar Road', fill([60, 60, 66, 0.85])], ['Cement Road', fill([214, 214, 214, 0.9])],
        ['Earthen Road', fill([181, 137, 84, 0.8])], ['Underground Road', fill([139, 92, 246, 0.8])]
      ], fill([150, 150, 150, 0.7])),
      popupTemplate: popup('Road', g => rows([['Surface', attr(g, 'Type')], ['Width', attr(g, 'Width')]]))
    },
    {
      key: 'dividers', swatch: 'background:#facc15', group: 'Infrastructure', title: 'Road dividers', geometryType: 'polygon', visible: false,
      features: () => gis('dividers'), fields: [],
      renderer: { type: 'simple', symbol: fill([250, 204, 21, 0.95]), label: 'Divider' },
      popupTemplate: popup('Road divider', () => rows([['Type', 'Divider']]))
    },
    {
      key: 'footpaths', swatch: 'background:rgba(236,72,153,.8)', group: 'Infrastructure', title: 'Footpaths & checkers', geometryType: 'polygon', visible: false,
      features: () => gis('footpaths'), fields: ['Name'],
      renderer: { type: 'simple', symbol: fill([236, 72, 153, 0.75]), label: 'Footpath / checkers' },
      popupTemplate: popup('Footpath', g => rows([['Type', attr(g, 'Name')]]))
    },
    {
      key: 'openBuildings', group: 'Buildings', title: 'Buildings', geometryType: 'polygon', visible: false, minScale: 30000,
      swatch: 'background:rgba(251,146,60,.6);border:1px solid #c2410c',
      features: () => gis('openBuildings'),
      attributes: p => ({ wardNo: p.wardNo || '', areaSqM: p.areaSqM, confidence: p.confidence, plusCode: p.plusCode, linked: isLinked(p.plusCode) }),
      fields: ['wardNo', 'areaSqM', 'confidence', 'plusCode', 'linked'],
      renderer: unique('linked', [
        ['Y', fill([251, 146, 60, 0.5], [194, 65, 12, 1], 0.8), 'House from the register'],
        ['N', fill([148, 163, 184, 0.35], [100, 116, 139, 0.9], 0.6), 'No register property']
      ], fill([251, 146, 60, 0.4], [194, 65, 12, 0.95], 0.7))
      // no popup: a click opens the building in the property panel (PropertyPanel.openBuilding)
    },
    {
      key: 'wards', swatch: 'border:2px solid #0a4259;background:rgba(0,131,143,.25)', group: 'Boundaries', title: 'Ward boundaries', geometryType: 'polygon', visible: true,
      features: () => fc('WARDS_DATA'), attributes: wardAttributes,
      fields: ['Ward_No', 'areaHa', 'totalProperties', 'assessedCount', 'totalTax', 'withPhoto', 'electricPoles',
        'streetlights', 'wells', 'publicWells', 'waterbodies', 'density', 'assessedPct', 'streetlightPct',
        'buildings', 'buildingAreaSqM', 'buildingDensity'],
      renderer: wardRenderer('none'),
      labelingInfo: [{
        labelExpressionInfo: { expression: '"Ward " + $feature.Ward_No' }, labelPlacement: 'always-horizontal',
        symbol: { type: 'text', color: '#ffffff', haloColor: [10, 66, 89, 0.95], haloSize: 1.5, font: { size: 11, weight: 'bold', family: 'sans-serif' } }
      }],
      popupTemplate: wardPopup
    },
    {
      key: 'council', swatch: 'border:3px solid #0a4259', group: 'Boundaries', title: 'Council boundary', geometryType: 'polygon', visible: true,
      features: () => fc('COUNCIL_DATA'), fields: ['name', 'areaSqKm'],
      renderer: { type: 'simple', symbol: fill([0, 0, 0, 0], [10, 66, 89, 1], 3), label: 'Nagar Panchayat boundary' },
      popupTemplate: popup('{name}', g => rows([['Area', `${fmtNum(g.attributes.areaSqKm, 2)} sq.km`], ['Wards', fmtNum(portalWards().length)]]))
    },
    {
      key: 'buildings', swatch: 'background:#d9931b;border:1px solid #a0640a', group: 'Buildings', title: 'Surveyed footprints (Built_up)', geometryType: 'polygon', visible: false,
      features: () => fc('BUILDINGS_DATA'), fields: ['wardNo', 'unitsCount'],
      renderer: { type: 'simple', symbol: fill([217, 147, 27, 0.85], [160, 100, 10, 0.95], 0.75), label: 'Building footprint' }
    },
    {
      key: 'wells', swatch: 'background:#0e74e6;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px #0e74e6', group: 'Infrastructure', title: 'Wells', geometryType: 'point', visible: false, minScale: 40000,
      features: () => gis('wells'), fields: ['Type'],
      renderer: unique('Type', [['Public Well', marker([14, 116, 230, 1], 8)], ['Agricultural Well', marker([20, 184, 166, 0.9], 6)]], marker([100, 116, 139, 1], 6)),
      popupTemplate: popup('Well', g => rows([['Type', attr(g, 'Type')]]))
    },
    {
      key: 'electricPoles', swatch: 'background:#facc15;border-radius:50%;border:2px solid #78350f', group: 'Infrastructure', title: 'Electric poles & streetlights', geometryType: 'point', visible: false, minScale: 12000,
      features: () => gis('electricPoles'), fields: ['Type', 'Streetlight_Available', 'Type_of_Light'],
      renderer: unique('Streetlight_Available', [
        ['Y', marker([250, 204, 21, 1], 6.5, [120, 53, 15, 0.9]), 'Pole with streetlight'],
        ['N', marker([148, 163, 184, 0.95], 4.5, [51, 65, 85, 0.9]), 'Pole without streetlight']
      ], marker([148, 163, 184, 0.95], 4.5), 'Not recorded'),
      popupTemplate: popup('Electric pole', g => rows([
        ['Pole type', attr(g, 'Type')],
        ['Streetlight', { Y: 'Yes', N: 'No' }[g.attributes.Streetlight_Available] || ''],
        ['Light type', attr(g, 'Type_of_Light')]
      ]))
    }
  ];

  const isLinked = code => (window.BuildingLinks && window.BuildingLinks.forBuilding(code).length ? 'Y' : 'N');

  // Basemap thumbnails: the zoom-14 tile over the town, from each basemap's own tile service
  const TILE_THUMB = template => {
    const [lon, lat] = APP_CONFIG.center, z = 14, n = 2 ** z, r = lat * Math.PI / 180;
    const x = Math.floor((lon + 180) / 360 * n);
    const y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n);
    return template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  };
  const ESRI_TILE = service => TILE_THUMB(`https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`);
  const BASEMAPS = [
    { id: 'satellite', label: 'Esri Satellite', thumb: ESRI_TILE('World_Imagery') },
    { id: 'hybrid', label: 'Esri Hybrid', thumb: ESRI_TILE('World_Imagery') },
    { id: 'topo-vector', label: 'Topographic', thumb: ESRI_TILE('World_Topo_Map') },
    { id: 'streets-vector', label: 'Streets', thumb: ESRI_TILE('World_Street_Map') },
    { id: 'osm', label: 'OpenStreetMap', thumb: TILE_THUMB('https://tile.openstreetmap.org/{z}/{x}/{y}.png') },
    { id: 'dark-gray-vector', label: 'Dark Gray', thumb: ESRI_TILE('Canvas/World_Dark_Gray_Base') },
    { id: 'google-satellite', label: 'Google Satellite', thumb: TILE_THUMB('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}') },
    { id: 'google-hybrid', label: 'Google Hybrid', thumb: TILE_THUMB('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}') }
  ];

  // ---------------------------------------------------------------------------
  // Setup
  // ---------------------------------------------------------------------------
  function init() {
    if (view) return;
    if (typeof require !== 'function') {
      log.error('Map', 'ArcGIS API did not load (no internet?).');
      document.getElementById('map-mount').innerHTML = '<div class="notice warn" style="margin:2rem;"><i class="ph ph-wifi-slash"></i> The ArcGIS map library could not be loaded. Check the internet connection and reload.</div>';
      return;
    }
    require([
      'esri/Map', 'esri/views/MapView', 'esri/layers/FeatureLayer', 'esri/layers/GraphicsLayer',
      'esri/layers/WebTileLayer', 'esri/layers/WMSLayer', 'esri/Graphic', 'esri/geometry/Polygon',
      'esri/geometry/support/webMercatorUtils'
    ], (Map, MapView, FeatureLayer, GraphicsLayer, WebTileLayer, WMSLayer, Graphic, Polygon, webMercatorUtils) => {
      Esri = { Graphic, Polygon, webMercatorUtils };
      map = new Map({ basemap: 'satellite' });

      external.googleSatellite = new WebTileLayer({ urlTemplate: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', title: 'Google Satellite', visible: false, listMode: 'hide' });
      external.googleHybrid = new WebTileLayer({ urlTemplate: 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', title: 'Google Hybrid', visible: false, listMode: 'hide' });
      external.district = new WMSLayer({ url: 'https://geo.mrsac.org.in/geoserver/admin_boundary/wms', sublayers: [{ name: 'admin_boundary:district' }], title: 'Maharashtra districts (MRSAC)', visible: false });
      external.taluka = new WMSLayer({ url: 'https://geo.mrsac.org.in/geoserver/admin_boundary/wms', sublayers: [{ name: 'admin_boundary:taluka' }], title: 'Maharashtra talukas (MRSAC)', visible: false });
      map.addMany([external.googleSatellite, external.googleHybrid, external.district, external.taluka]);
      [external.district, external.taluka].forEach(l => l.load().catch(err => log.warn('Map', `${l.title} unavailable:`, err.message || err)));

      LAYER_DEFS.forEach(def => {
        const feats = def.features();
        if (!feats.length) return;
        const graphics = feats.map((f, i) => {
          const attrs = def.attributes ? def.attributes(f.properties) : pick(f.properties, def.fields);
          attrs.OBJECTID = f.properties.OBJECTID || i + 1;
          return new Graphic({ geometry: esriGeometry(f.geometry), attributes: attrs });
        });
        layers[def.key] = new FeatureLayer({
          title: def.title, source: graphics, objectIdField: 'OBJECTID', geometryType: def.geometryType,
          spatialReference: { wkid: 4326 }, fields: fieldsFor(def, graphics[0].attributes), outFields: ['*'],
          renderer: def.renderer, labelingInfo: def.labelingInfo, labelsVisible: Boolean(def.labelingInfo),
          popupTemplate: def.popupTemplate, popupEnabled: Boolean(def.popupTemplate),
          minScale: def.minScale || 0, visible: def.visible
        });
        map.add(layers[def.key]);
      });
      fc('WARDS_DATA').forEach(f => { wardGeometry[String(f.properties.Ward_No)] = new Polygon(esriGeometry(f.geometry)); });

      // Dark mask outside the selected ward (a polygon with the ward as its hole)
      maskLayer = new GraphicsLayer({ title: 'Ward mask', listMode: 'hide' });
      map.add(maskLayer);
      highlightLayer = new GraphicsLayer({ title: 'Highlight', listMode: 'hide' });
      map.add(highlightLayer);

      view = new MapView({ container: 'map-mount', map, center: APP_CONFIG.center, zoom: APP_CONFIG.zoom, ui: { components: [] } });
      view.popupEnabled = false;              // MapTools.identify decides what opens
      view.popup.dockOptions = { buttonEnabled: false };
      view.when(() => {
        buildChrome();
        zoomHome();
        if (window.MapTools) window.MapTools.init(view);
        log('Map', `Ready - ${Object.keys(wardGeometry).length} wards, ${Object.keys(layers).length} local layers, ${fc('BUILDINGS_DATA').length} footprints.`);
      }).catch(err => log.error('Map', 'MapView failed:', err));
    }, err => log.error('Map', 'ArcGIS modules failed to load:', err));
  }

  const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj[k] == null ? '' : obj[k]]));

  function fieldsFor(def, sample) {
    return [{ name: 'OBJECTID', type: 'oid' }, ...def.fields.map(name => ({
      name, type: typeof sample[name] === 'number' ? 'double' : 'string'
    }))];
  }

  /** Keep zoom targets clear of the side panel (left) and the property panel (right). */
  function fitPadding() {
    if (!view) return;
    const side = document.getElementById('map-side-panel');
    const detail = document.getElementById('property-detail-panel');
    view.padding = {
      left: side && !side.classList.contains('hidden') ? side.offsetWidth : 0,
      right: detail && !detail.classList.contains('hidden') ? detail.offsetWidth + 16 : 0
    };
  }

  function zoomHome() {
    const ext = (window.SUMMARY_STATS || {}).extent;
    if (!view) return;
    fitPadding();
    if (ext) {
      require(['esri/geometry/Extent'], Extent => view.goTo(new Extent({ xmin: ext[0], ymin: ext[1], xmax: ext[2], ymax: ext[3], spatialReference: { wkid: 4326 } }).expand(1.05)).catch(() => {}));
    } else {
      view.goTo({ center: APP_CONFIG.center, zoom: APP_CONFIG.zoom }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------------------
  // UI chrome: tool rail, docked panel (selector card + layers), basemap card,
  // legend pill and status bar (see css/map.css)
  // ---------------------------------------------------------------------------
  const GROUP_ORDER = ['Boundaries', 'Buildings', 'Infrastructure', 'Land & water', 'Admin layers (MRSAC)'];
  let currentBasemap = 'satellite';

  function mapHint() {
    if (hasFootprints()) return 'Choose a ward, or click a building, to view its properties';
    if (gis('openBuildings').length) return 'Choose a ward, then click a building to see its house record and photo · press / to search';
    if (hasWardBoundaries()) return 'Click a ward, road, well or pole for details · press / to search the register';
    return 'No boundaries have been supplied for this council yet — use Search to open register details';
  }

  function buildChrome() {
    const mount = document.getElementById('map-mount');
    const bm = BASEMAPS.find(b => b.id === currentBasemap);
    const btn = (id, icon, title, extra = '') => `<button id="${id}" class="map-tool-btn ${extra}" title="${esc(title)}" aria-label="${esc(title)}"><i class="ph ${icon}"></i></button>`;

    mount.insertAdjacentHTML('beforeend', `
      <div class="map-tool-rail">
        <div class="map-tool-group">
          ${btn('tool-zoom-in', 'ph-plus', 'Zoom in')}
          ${btn('tool-zoom-out', 'ph-minus', 'Zoom out')}
          ${btn('tool-home', 'ph-house', 'Home extent')}
          ${btn('tool-search', 'ph-magnifying-glass', 'Search property (/)')}
        </div>
        <div class="map-tool-group">
          ${btn('tool-identify', 'ph-info', 'Identify (click a feature for details)', 'active')}
          ${btn('tool-measure-line', 'ph-ruler', 'Measure distance')}
          ${btn('tool-measure-area', 'ph-polygon', 'Measure area')}
          ${btn('tool-buffer', 'ph-circle-dashed', '100 m buffer')}
        </div>
        <div class="map-tool-group">
          ${btn('tool-panel', 'ph-sidebar-simple', 'Show / hide side panel', 'active')}
        </div>
      </div>

      <div class="map-search-box hidden" id="map-search-box">
        <div class="search-input-wrap">
          <i class="ph ph-magnifying-glass search-icon"></i>
          <input type="search" id="map-search-input" placeholder="Owner, W1-6, 1-6-1, old no., owner ID…" aria-label="Search the register">
          <span class="search-kbd">/</span>
          <button class="btn-icon" id="btn-close-search" title="Close"><i class="ph ph-x"></i></button>
        </div>
        <div id="search-results-list" class="search-results-list"></div>
      </div>

      <div class="map-ward-hint" id="map-ward-hint"><i class="ph ph-cursor-click"></i> ${esc(mapHint())}</div>

      <div class="map-loading-overlay hidden" id="map-loading-overlay"><div class="map-spinner-box"><i class="ph ph-spinner map-spinner-icon"></i><span id="map-loading-text">Loading…</span></div></div>

      <button class="map-basemap-card" id="tool-basemap" title="Change basemap">
        <img id="basemap-thumb" src="${bm.thumb}" alt="" onerror="this.style.visibility='hidden'">
        <span><small>Basemap</small><strong id="basemap-name">${esc(bm.label)}</strong></span>
      </button>
      <div class="map-popover-box hidden" id="basemap-popover">
        <div class="popover-header"><span><i class="ph ph-map-trifold"></i> Select basemap</span>
          <button class="btn-icon" id="btn-close-basemap" title="Close"><i class="ph ph-x"></i></button></div>
        <div class="basemap-grid">
          ${BASEMAPS.map(b => `<div class="basemap-card ${b.id === currentBasemap ? 'active' : ''}" data-bm="${b.id}" title="${esc(b.label)}">
            <div class="bm-thumb"><img src="${b.thumb}" alt="" loading="lazy" onerror="this.style.opacity='0'"></div><span>${esc(b.label)}</span></div>`).join('')}
        </div>
      </div>

      <div class="map-legend-dock">
        <div class="map-legend-body hidden" id="map-legend-body"></div>
        <button class="map-legend-btn" id="btn-legend" aria-expanded="false" aria-controls="map-legend-body">
          <i class="ph ph-stack"></i> Legend <span class="legend-count" id="legend-count">0</span> <i class="ph ph-caret-up"></i>
        </button>
      </div>

      <div class="property-detail-panel hidden" id="property-detail-panel">
        <div class="panel-header"><span><i class="ph ph-building-apartment"></i> Property details</span>
          <button class="btn-icon" id="btn-close-prop-detail" title="Close"><i class="ph ph-x"></i></button></div>
        <div class="panel-content" id="prop-detail-content"></div>
      </div>

      <aside class="map-side-panel" id="map-side-panel" aria-label="Area selection and map layers">
        <section class="msp-area" aria-labelledby="msp-area-title">
          <div class="msp-area-head">
            <div>
              <h2 class="msp-area-title" id="msp-area-title">Select District / Taluka / Ward</h2>
              <nav class="msp-crumbs" aria-label="Current selection" id="msp-selection">${crumbsHtml('All')}</nav>
            </div>
            <button class="msp-collapse" id="btn-choose" aria-expanded="true" aria-controls="msp-chooser" title="Hide or show the selector">
              <i class="ph ph-caret-up" aria-hidden="true"></i><span class="sr-only">Toggle selector</span></button>
          </div>
          <div class="msp-chooser" id="msp-chooser">
            <div class="msp-locked-row">
              ${lockedField('District', APP_CONFIG.district)}
              ${lockedField('Taluka', APP_CONFIG.taluka)}
            </div>
            <label class="msp-field-label" for="ward-select">Ward</label>
            <select id="ward-select" class="query-select msp-ward-select">${wardOptions('All wards')}</select>
          </div>
        </section>

        <div class="panel-tab-bar" role="tablist" aria-label="Panel sections">
          <button class="panel-tab" id="tab-query" data-tab="query" role="tab" aria-selected="false" aria-controls="pane-query" tabindex="-1">
            <i class="ph ph-house-line" aria-hidden="true"></i> Ward &amp; houses <span class="tab-count" id="houses-count" hidden></span></button>
          <button class="panel-tab active" id="tab-layers" data-tab="layers" role="tab" aria-selected="true" aria-controls="pane-layers">
            <i class="ph ph-stack" aria-hidden="true"></i> Layers <span class="tab-count" id="layers-on-count">0</span></button>
        </div>

        <div class="tab-pane" id="pane-query" data-pane="query" role="tabpanel" aria-labelledby="tab-query">
          <div id="ward-summary">${wardEmptyHtml()}</div>
          <div id="ward-houses"></div>
        </div>
        <div class="tab-pane active" id="pane-layers" data-pane="layers" role="tabpanel" aria-labelledby="tab-layers">
          <div class="layer-tools">
            <div class="layer-filter-wrap">
              <i class="ph ph-funnel-simple" aria-hidden="true"></i>
              <input type="search" class="layer-filter" id="layer-filter" placeholder="Filter layers — road, well, ward…" aria-label="Filter layers">
            </div>
            <label class="layer-only-on"><input type="checkbox" id="layer-only-on"> Show only layers that are on</label>
          </div>
          <div id="layer-list"></div>
        </div>
      </aside>

      <div class="map-statusbar" role="status">
        <span class="sb-item">Pointer<b id="sb-pointer">—</b></span>
        <span class="sb-item">Scale<b id="sb-scale">—</b></span>
        <span class="sb-item">Zoom<b id="sb-zoom">—</b></span>
        <span class="sb-item">Basemap<b id="sb-basemap">${esc(bm.label)}</b></span>
        <span class="sb-item sb-right">${esc(APP_CONFIG.councilName || APP_CONFIG.shortName)} • ${esc(APP_CONFIG.district)} district</span>
      </div>`);

    const $ = id => document.getElementById(id);

    // Status bar
    view.on('pointer-move', evt => {
      const p = view.toMap({ x: evt.x, y: evt.y });
      if (p) $('sb-pointer').textContent = `${p.latitude.toFixed(5)}° N, ${p.longitude.toFixed(5)}° E`;
    });
    const updateScale = () => {
      $('sb-scale').textContent = `1:${fmtNum(Math.round(view.scale))}`;
      $('sb-zoom').textContent = view.zoom.toFixed(1);
    };
    view.watch('stationary', s => { if (s) updateScale(); });
    updateScale();

    // Tool rail
    $('tool-zoom-in').onclick = () => view.goTo({ zoom: view.zoom + 1 });
    $('tool-zoom-out').onclick = () => view.goTo({ zoom: view.zoom - 1 });
    $('tool-home').onclick = zoomHome;
    $('tool-panel').onclick = () => {
      const hidden = $('map-side-panel').classList.toggle('hidden');
      $('tool-panel').classList.toggle('active', !hidden);
      mount.classList.toggle('side-panel-hidden', hidden);
    };
    const openSearch = open => {
      $('map-search-box').classList.toggle('hidden', !open);
      $('tool-search').classList.toggle('active', open);
      if (open) $('map-search-input').focus();
    };
    $('tool-search').onclick = () => openSearch($('map-search-box').classList.contains('hidden'));
    $('btn-close-search').onclick = () => openSearch(false);
    // "/" opens the search while the map is on screen (not while typing in a field)
    document.addEventListener('keydown', e => {
      if (e.key !== '/' || !document.getElementById('sec-map').classList.contains('active-section')) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
      e.preventDefault();
      openSearch(true);
    });
    $('btn-close-prop-detail').onclick = () => window.PropertyPanel.close();

    // Basemap card + picker
    const showPicker = open => { $('basemap-popover').classList.toggle('hidden', !open); $('tool-basemap').classList.toggle('active', open); };
    $('tool-basemap').onclick = () => showPicker($('basemap-popover').classList.contains('hidden'));
    $('btn-close-basemap').onclick = () => showPicker(false);
    $('basemap-popover').addEventListener('click', e => {
      const card = e.target.closest('[data-bm]');
      if (card) { setBasemap(card.dataset.bm); showPicker(false); }
    });

    // Legend pill
    require(['esri/widgets/Legend'], Legend => new Legend({ view, container: $('map-legend-body') }));
    $('btn-legend').onclick = () => {
      const open = $('map-legend-body').classList.toggle('hidden') === false;
      $('btn-legend').setAttribute('aria-expanded', String(open));
    };

    // Selector card: collapse, ward chips
    $('btn-choose').onclick = () => {
      const open = $('msp-chooser').classList.toggle('hidden') === false;
      $('btn-choose').setAttribute('aria-expanded', String(open));
    };
    $('ward-select').onchange = e => selectWard(e.target.value);
    $('msp-selection').addEventListener('click', e => {
      if (e.target.closest('[data-ward="All"]')) { e.preventDefault(); selectWard('All'); }
    });

    // Tabs (click, and arrow keys as in the WAI-ARIA tabs pattern)
    const tabBar = $('map-side-panel').querySelector('.panel-tab-bar');
    tabBar.addEventListener('click', e => {
      const tab = e.target.closest('[data-tab]');
      if (tab) showTab(tab.dataset.tab);
    });
    tabBar.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const tabs = [...tabBar.querySelectorAll('[data-tab]')];
      const i = tabs.indexOf(document.activeElement);
      const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
      const tab = tabs[(next + tabs.length) % tabs.length];
      e.preventDefault();
      showTab(tab.dataset.tab);
      tab.focus();
    });

    // House list: click (or Enter) opens the house and zooms to its building
    const houses = $('ward-houses');
    houses.addEventListener('click', e => {
      const item = e.target.closest('[data-unit]');
      if (item) openHouse(item.dataset.unit);
    });
    houses.addEventListener('keydown', e => {
      const item = e.target.closest('[data-unit]');
      if (item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openHouse(item.dataset.unit); }
    });
    houses.addEventListener('input', e => { if (e.target.id === 'house-filter') renderHouseItems(); });
    houses.addEventListener('change', e => { if (e.target.id === 'house-sort') renderHouseItems(); });

    buildLayerList();
  }

  function showTab(name) {
    document.querySelectorAll('#map-side-panel [data-tab]').forEach(t => {
      const on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll('#map-side-panel [data-pane]').forEach(p => p.classList.toggle('active', p.dataset.pane === name));
  }



  // ---------------------------------------------------------------------------
  // Selector card pieces
  // ---------------------------------------------------------------------------
  const crumbsHtml = ward => `
    <span>${esc(APP_CONFIG.district)}</span><i class="ph ph-caret-right" aria-hidden="true"></i>
    <span>${esc(APP_CONFIG.taluka)}</span><i class="ph ph-caret-right" aria-hidden="true"></i>
    ${ward === 'All' ? '<strong>All wards</strong>' : `<strong>Ward ${esc(ward)}</strong> <a href="#" data-ward="All" class="msp-crumb-clear">Clear</a>`}`;

  const lockedField = (label, value) => `
    <div class="msp-field">
      <span class="msp-field-label">${esc(label)}</span>
      <div class="msp-field-value" role="textbox" aria-readonly="true" aria-label="${esc(label)}: ${esc(value)} (fixed for this portal)">
        <span>${esc(value)}</span><i class="ph ph-lock-simple" title="Fixed for this portal" aria-hidden="true"></i></div>
    </div>`;

  const wardEmptyHtml = () => `<div class="ward-empty"><i class="ph ph-hand-pointing" aria-hidden="true"></i>
    <strong>No ward selected</strong>Choose a ward in the drop-down above, or click a ward on the map, to see its figures and every house in it.</div>`;

  // ---------------------------------------------------------------------------
  // Houses of the selected ward (sidebar list)
  // ---------------------------------------------------------------------------
  const wardOfCode = code => { const f = buildingFeature(code); return f && f.properties.wardNo; };

  /** One entry per property (main unit first), with its building if matched. */
  function wardHouses(ward) {
    const units = window.TaxDataService.getByWard(ward).filter(u => u.status !== 'Deleted');
    const byProp = new Map();
    units.forEach(u => {
      const k = `${u.wardNo}-${u.propertyNo}`;
      if (!byProp.has(k)) byProp.set(k, []);
      byProp.get(k).push(u);
    });
    return [...byProp.values()].map(list => {
      list.sort((a, b) => Number(a.partitionNo || 0) - Number(b.partitionNo || 0));
      const u = list[0];
      return {
        unit: u, units: list,
        demand: list.reduce((t, x) => t + (x.totalTax || 0), 0),
        photo: (list.find(x => x.photos.length) || { photos: [] }).photos[0],
        building: (window.BuildingLinks && window.BuildingLinks.forProperty(u)[0]) || null
      };
    });
  }

  let houseCache = { ward: null, list: [] };

  function renderHouses(ward) {
    const box = document.getElementById('ward-houses');
    const count = document.getElementById('houses-count');
    if (ward === 'All') { box.innerHTML = ''; count.hidden = true; houseCache = { ward: null, list: [] }; return; }
    houseCache = { ward, list: wardHouses(ward) };
    count.hidden = false;
    count.textContent = fmtNum(houseCache.list.length);
    box.innerHTML = `
      <div class="hs-head">
        <h4 class="ws-section-title" id="hs-title">Houses in ward ${esc(ward)} <span>${fmtNum(houseCache.list.length)}</span></h4>
        <div class="hs-tools">
          <div class="layer-filter-wrap"><i class="ph ph-magnifying-glass" aria-hidden="true"></i>
            <input type="search" class="layer-filter" id="house-filter" placeholder="Owner, property no., old no.…" aria-label="Filter houses in ward ${esc(ward)}"></div>
          <select id="house-sort" class="query-select" aria-label="Sort houses">
            <option value="no">Property no.</option><option value="demand">Highest demand</option><option value="owner">Owner A–Z</option>
          </select>
        </div>
      </div>
      <ul class="hs-list" id="hs-list" aria-labelledby="hs-title"></ul>
      <p class="hs-note"><i class="ph ph-info" aria-hidden="true"></i> Houses are placed on buildings approximately, in property-number order along the streets of the ward (the surveyed building layer is not available).</p>`;
    renderHouseItems();
  }

  function renderHouseItems() {
    const list = document.getElementById('hs-list');
    if (!list) return;
    const q = (document.getElementById('house-filter').value || '').trim().toLowerCase();
    const sort = document.getElementById('house-sort').value;
    let rows = houseCache.list;
    if (q) rows = rows.filter(h => [h.unit.propIdentifier, h.unit.propertyNo, h.unit.propertyNoOld, h.unit.ownerName, h.unit.occupantName, h.unit.address, h.unit.ownerID]
      .filter(Boolean).join(' ').toLowerCase().includes(q));
    const num = v => parseInt(v, 10) || 0;
    rows = rows.slice().sort(sort === 'demand' ? (a, b) => b.demand - a.demand
      : sort === 'owner' ? (a, b) => String(a.unit.ownerName || '').localeCompare(String(b.unit.ownerName || ''))
      : (a, b) => num(a.unit.propertyNo) - num(b.unit.propertyNo));
    list.innerHTML = rows.map(h => {
      const u = h.unit;
      return `<li class="hs-item" data-unit="${esc(u.propertyId)}" tabindex="0" role="button"
          aria-label="W${esc(u.wardNo)}-${esc(u.propertyNo)}, ${esc(u.ownerName || 'owner not recorded')}, ${fmtMoney(h.demand)}">
        <div class="hs-thumb">${h.photo ? `<img src="${mediaUrl('photos', h.photo)}" alt="" loading="lazy" onerror="this.remove()">` : ''}<i class="ph ph-house" aria-hidden="true"></i></div>
        <div class="hs-text">
          <div class="hs-id">W${esc(u.wardNo)}-${esc(u.propertyNo)}${h.units.length > 1 ? ` <small>+${h.units.length - 1} partition${h.units.length > 2 ? 's' : ''}</small>` : ''}</div>
          <div class="hs-owner" lang="mr">${orNA(u.ownerName)}</div>
          <div class="hs-meta">${esc(u.primaryUse || (u.categories || []).join(', ') || '—')} · <b>${fmtMoney(h.demand)}</b></div>
        </div>
        <div class="hs-side">${statusDot(u.status)}${h.building ? '<i class="ph ph-map-pin hs-pin" title="On the map" aria-hidden="true"></i>' : ''}</div>
      </li>`;
    }).join('') || `<li class="hs-empty">No house matches "${esc(q)}".</li>`;
  }

  const statusDot = status => `<span class="hs-status hs-${esc(String(status).toLowerCase().replace(/[^a-z]+/g, '-'))}" title="${esc(status)}">${esc(status)}</span>`;

  function openHouse(propertyId) {
    const u = window.TaxDataService.getByPropertyId(propertyId);
    if (!u) return;
    const code = window.BuildingLinks && window.BuildingLinks.forProperty(u)[0];
    document.querySelectorAll('#hs-list .hs-item').forEach(li => li.classList.toggle('active', li.dataset.unit === String(propertyId)));
    window.PropertyPanel.openUnit(u);
    if (code) zoomToBuilding(code);
  }

  function setBasemap(id) {
    const bm = BASEMAPS.find(b => b.id === id);
    if (!bm) return;
    currentBasemap = id;
    document.querySelectorAll('#basemap-popover [data-bm]').forEach(c => c.classList.toggle('active', c.dataset.bm === id));
    external.googleSatellite.visible = id === 'google-satellite';
    external.googleHybrid.visible = id === 'google-hybrid';
    map.basemap = id.startsWith('google-') ? null : id;
    const thumb = document.getElementById('basemap-thumb');
    thumb.style.visibility = '';
    thumb.src = bm.thumb;
    document.getElementById('basemap-name').textContent = bm.label;
    document.getElementById('sb-basemap').textContent = bm.label;
  }

  // ---------------------------------------------------------------------------
  // Layer list: groups of toggle rows; the chevron opens opacity (and the ward theme)
  // ---------------------------------------------------------------------------
  const featureCount = n => `${fmtNum(n)} feature${n === 1 ? '' : 's'}`;

  function buildLayerList() {
    const box = document.getElementById('layer-list');
    const entries = [
      ...LAYER_DEFS.slice().reverse().map(d => ({ key: d.key, group: d.group, title: d.title, layer: layers[d.key], swatch: d.swatch,
        sub: layers[d.key] ? featureCount(d.features().length) + (d.minScale ? ' · visible when zoomed in' : '') : 'Not supplied' })),
      { key: 'district', group: 'Admin layers (MRSAC)', title: 'District boundaries', layer: external.district, sub: 'Maharashtra, MRSAC WMS', swatch: 'border:2px solid #7c3aed' },
      { key: 'taluka', group: 'Admin layers (MRSAC)', title: 'Taluka boundaries', layer: external.taluka, sub: 'Maharashtra, MRSAC WMS', swatch: 'border:2px dotted #7c3aed' }
    ];
    const groups = [...new Set(entries.map(e => e.group))].sort((a, b) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b));

    const row = e => `
      <div class="layer-row ${e.layer ? '' : 'unavailable'}" data-row="${e.key}" data-search="${esc(`${e.title} ${e.group}`.toLowerCase())}">
        <div class="layer-row-main">
          <label class="switch" title="${e.layer ? 'Show / hide' : 'Not supplied'}">
            <input type="checkbox" data-layer="${e.key}" ${e.layer && e.layer.visible ? 'checked' : ''} ${e.layer ? '' : 'disabled'} aria-label="${esc(e.title)}">
            <span class="switch-track"></span>
          </label>
          <span class="layer-swatch" style="${e.swatch || ''}" aria-hidden="true"></span>
          <div class="layer-row-text"><div class="layer-row-title" data-expand="${e.key}">${esc(e.title)}</div><div class="layer-row-sub">${esc(e.sub)}</div></div>
          ${e.layer ? `<button class="layer-row-more" data-expand="${e.key}" aria-expanded="${e.key === 'wards'}" title="Layer options"><i class="ph ph-caret-right"></i></button>` : '<span></span>'}
        </div>
        ${e.layer ? `<div class="layer-row-details ${e.key === 'wards' ? '' : 'hidden'}" data-details="${e.key}">
          <div class="layer-opacity-row"><i class="ph ph-circle-half"></i> Opacity
            <input type="range" class="layer-opacity-slider" data-opacity="${e.key}" min="0.1" max="1" step="0.05" value="1" aria-label="${esc(e.title)} opacity"></div>
          ${e.key === 'wards' ? `<select id="ward-theme" class="query-select" aria-label="Colour wards by">
            ${Object.entries(WARD_THEMES).map(([k, t]) => `<option value="${k}">Colour by: ${esc(t.label)}</option>`).join('')}</select>` : ''}
        </div>` : ''}
      </div>`;

    box.innerHTML = groups.map(g => `
      <div class="layer-group" data-group="${esc(g)}">
        <div class="layer-group-head"><span>${esc(g)}</span><span class="layer-group-on"></span></div>
        ${entries.filter(e => e.group === g).map(row).join('')}
      </div>`).join('') + `
      <div class="layer-empty" id="layer-empty" hidden>No layer matches the filter.</div>
      <p class="layer-note"><i class="ph ph-magnifying-glass-plus" aria-hidden="true"></i> Buildings and wells appear at neighbourhood zoom, electric poles at street zoom.</p>`;

    const layerById = id => layers[id] || external[id];
    box.addEventListener('change', e => {
      if (e.target.id === 'ward-theme') {
        layers.wards.renderer = wardRenderer(e.target.value);
        return;
      }
      const id = e.target.dataset.layer;
      if (id && layerById(id)) {
        layerById(id).visible = e.target.checked;
        refreshLayerState();
      }
    });
    box.addEventListener('input', e => {
      const id = e.target.dataset.opacity;
      if (id && layerById(id)) layerById(id).opacity = parseFloat(e.target.value);
    });
    box.addEventListener('click', e => {
      const trigger = e.target.closest('[data-expand]');
      const details = trigger && box.querySelector(`[data-details="${trigger.dataset.expand}"]`);
      if (!details) return;
      const open = details.classList.toggle('hidden') === false;
      const more = box.querySelector(`.layer-row-more[data-expand="${trigger.dataset.expand}"]`);
      if (more) more.setAttribute('aria-expanded', String(open));
    });
    document.getElementById('layer-filter').addEventListener('input', refreshLayerState);
    document.getElementById('layer-only-on').addEventListener('change', refreshLayerState);
    refreshLayerState();
  }

  /** Row highlight, filter, "n on" counts on groups / tab, and the legend count. */
  function refreshLayerState() {
    const box = document.getElementById('layer-list');
    if (!box) return;
    const q = document.getElementById('layer-filter').value.trim().toLowerCase();
    const onlyOn = document.getElementById('layer-only-on').checked;
    let total = 0, shown = 0;
    box.querySelectorAll('.layer-group').forEach(group => {
      let on = 0, visibleRows = 0;
      group.querySelectorAll('.layer-row').forEach(r => {
        const chk = r.querySelector('[data-layer]');
        r.classList.toggle('on', chk.checked);
        if (chk.checked) on++;
        r.hidden = (q && !r.dataset.search.includes(q)) || (onlyOn && !chk.checked);
        if (!r.hidden) visibleRows++;
      });
      group.querySelector('.layer-group-on').textContent = on ? `${on} on` : '';
      group.hidden = !visibleRows;
      total += on;
      shown += visibleRows;
    });
    document.getElementById('layer-empty').hidden = Boolean(shown);
    document.getElementById('layers-on-count').textContent = `${total} on`;
    document.getElementById('legend-count').textContent = Object.values(layers).filter(l => l.visible).length;
  }

  const syncCheckbox = key => {
    const chk = document.querySelector(`#layer-list [data-layer="${key}"]`);
    if (chk && layers[key]) chk.checked = layers[key].visible;
    refreshLayerState();
  };

  // ---------------------------------------------------------------------------
  // Ward query: summary card, highlighted outline, and the ward's buildings
  // ---------------------------------------------------------------------------
  function wardSummaryHtml(ward) {
    const t = ((window.SUMMARY_STATS || {}).wardTotals || {})[ward] || {};
    const infra = t.infrastructure || {};
    const item = (icon, label, value, sub = '') => `<div class="ws-item"><i class="ph ${icon}" aria-hidden="true"></i>
      <div><span>${esc(label)}</span><strong>${value}</strong>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
    const withHouse = window.BuildingLinks ? gis('openBuildings').filter(f => f.properties.wardNo === ward && window.BuildingLinks.forBuilding(f.properties.plusCode).length).length : 0;
    return `
      <div class="ws-head">
        <div><div class="ws-eyebrow">${esc(APP_CONFIG.taluka)} · ${esc(APP_CONFIG.district)}</div><h3 class="ws-title">Ward ${esc(ward)}</h3></div>
        ${t.areaHa ? `<span class="ws-area">${fmtNum(t.areaHa, 2)} ha</span>` : ''}
      </div>
      <div class="ws-section-title">Register</div>
      <div class="ws-grid">
        ${item('ph-house-line', 'Properties', fmtNum(t.totalProperties), t.areaHa ? `${fmtNum(t.totalProperties / t.areaHa, 1)} per ha` : '')}
        ${item('ph-check-circle', 'Assessed', fmtNum(t.assessedCount), `${fmtPct(t.assessedCount, t.totalProperties)}%`)}
        ${item('ph-currency-inr', 'Tax demand', fmtLakh(t.totalTax))}
        ${item('ph-camera', 'With photo', fmtNum(t.withPhoto), `${fmtPct(t.withPhoto, t.totalProperties)}%`)}
      </div>
      ${infra.buildings ? `
      <div class="ws-section-title">Buildings</div>
      <div class="ws-grid">
        ${item('ph-buildings', 'Buildings', fmtNum(infra.buildings), `${fmtNum(infra.buildingAreaSqM / 10000, 2)} ha of roofs`)}
        ${item('ph-house-line', 'With a house', fmtNum(withHouse), `${fmtPct(withHouse, infra.buildings)}% of buildings`)}
      </div>` : ''}
      ${t.areaHa ? `
      <div class="ws-section-title">Town assets</div>
      <div class="ws-grid">
        ${item('ph-lightbulb', 'Electric poles', fmtNum(infra.electricPoles || 0), `${fmtNum(infra.streetlights || 0)} with light`)}
        ${item('ph-drop', 'Wells', fmtNum(infra.wells || 0), `${fmtNum(infra.publicWells || 0)} public`)}
      </div>` : ''}
      <div class="ws-actions">
        <a class="bp-btn bp-btn-primary" href="#/tax-records?ward=${encodeURIComponent(ward)}"><i class="ph ph-receipt" aria-hidden="true"></i> Tax records of ward ${esc(ward)}</a>
        <button type="button" class="bp-btn" data-ws="zoom"><i class="ph ph-crosshair" aria-hidden="true"></i> Zoom to ward</button>
      </div>`;
  }

  function selectWard(ward) {
    ward = !ward || ward === 'All' ? 'All' : String(ward);
    currentWard = ward;
    window.PropertyPanel.close();
    highlightLayer.remove(wardHighlight);
    wardHighlight = null;
    const all = ward === 'All';
    const hint = document.getElementById('map-ward-hint');
    const summaryBox = document.getElementById('ward-summary');
    document.getElementById('msp-selection').innerHTML = crumbsHtml(ward);
    const sel = document.getElementById('ward-select');
    if (sel) sel.value = ward;
    renderHouses(ward);

    clipToWard(all ? null : ward);

    if (all) {
      summaryBox.innerHTML = wardEmptyHtml();
      hint.hidden = false;
      if (layers.buildings) { layers.buildings.visible = false; layers.buildings.definitionExpression = null; syncCheckbox('buildings'); }
      zoomHome();
      return;
    }

    summaryBox.innerHTML = wardSummaryHtml(ward);
    summaryBox.querySelector('[data-ws="zoom"]').onclick = () => wardGeometry[ward] && view.goTo(wardGeometry[ward].extent.expand(1.2)).catch(() => {});
    showTab('query');

    const geom = wardGeometry[ward];
    if (!geom) { hint.hidden = false; return; }
    hint.hidden = true;
    if (layers.buildings) {
      layers.buildings.definitionExpression = `wardNo = '${ward.replace(/'/g, '')}'`;
      setLayerVisible('buildings', true);
    }
    // Zoomed in to a ward, the buildings are what people click next
    if (layers.openBuildings) setLayerVisible('openBuildings', true);
    wardHighlight = new Esri.Graphic({ geometry: geom, symbol: fill([0, 180, 216, 0.1], [255, 214, 10, 1], 3.5) });
    highlightLayer.add(wardHighlight);
    fitPadding();
    view.goTo(geom.extent.expand(1.2), { duration: 600 }).catch(() => {});
  }

  // Layers clipped to the selected ward. Buildings go by their ward attribute (each footprint is
  // in exactly one ward); the others by geometry, with the mask hiding what spills over the edge.
  const CLIP_BY_WARD_FIELD = ['openBuildings', 'buildings'];
  const CLIP_BY_GEOMETRY = ['wells', 'electricPoles', 'roads', 'dividers', 'footpaths', 'waterbodies', 'landUse'];

  function clipToWard(ward) {
    const geom = ward ? wardGeometry[ward] : null;
    const safe = ward ? String(ward).replace(/'/g, '') : null;
    CLIP_BY_WARD_FIELD.forEach(k => { if (layers[k]) layers[k].definitionExpression = geom ? `wardNo = '${safe}'` : null; });
    const viewGeom = geom ? Esri.webMercatorUtils.geographicToWebMercator(geom) : null;
    CLIP_BY_GEOMETRY.forEach(k => {
      if (!layers[k]) return;
      view.whenLayerView(layers[k]).then(lv => {
        lv.filter = viewGeom ? { geometry: viewGeom, spatialRelationship: 'intersects' } : null;
      }).catch(() => {});
    });
    // Other wards stay as faint context under the mask; their labels are hidden
    if (layers.wards) layers.wards.labelingInfo = geom ? [Object.assign({}, LAYER_DEFS.find(d => d.key === 'wards').labelingInfo[0], { where: `Ward_No = '${safe}'` })] : LAYER_DEFS.find(d => d.key === 'wards').labelingInfo;

    maskLayer.removeAll();
    if (!geom) return;
    const [cx, cy] = [geom.extent.center.x, geom.extent.center.y];
    const outer = [[cx - 3, cy - 3], [cx - 3, cy + 3], [cx + 3, cy + 3], [cx + 3, cy - 3], [cx - 3, cy - 3]];   // clockwise
    const holes = geom.rings.map(r => r.slice().reverse());                                                  // anticlockwise = hole
    maskLayer.add(new Esri.Graphic({
      geometry: new Esri.Polygon({ rings: [outer, ...holes], spatialReference: { wkid: 4326 } }),
      symbol: fill([8, 20, 36, 0.62], [0, 0, 0, 0], 0)
    }));
  }

  /** Select a ward from outside the selector (popup button, property search). */
  function focusWard(ward) {
    selectWard(String(ward));
  }

  function setLayerVisible(key, visible) {
    const layer = layers[key] || external[key];
    if (!layer) return;
    layer.visible = visible;
    syncCheckbox(key);
  }

  /** Outline one geometry (GeoJSON, lon/lat) above everything else; null clears it. */
  function highlightGeometry(geometry) {
    if (selectedGraphic) highlightLayer.remove(selectedGraphic);
    selectedGraphic = null;
    if (!geometry || !highlightLayer) return;
    selectedGraphic = new Esri.Graphic({ geometry: esriGeometry(geometry), symbol: fill([255, 0, 110, 0.35], [255, 255, 255, 1], 3) });
    highlightLayer.add(selectedGraphic);
  }

  /** Surveyed footprint (BUILDINGS_DATA) by OBJECTID; null clears. */
  function highlightBuilding(objectId) {
    const f = objectId == null ? null : fc('BUILDINGS_DATA').find(b => b.properties.OBJECTID === Number(objectId));
    highlightGeometry(f ? f.geometry : null);
  }

  // ---------------------------------------------------------------------------
  // AI-detected buildings: lookup, zoom, link colours, "Place on map"
  // ---------------------------------------------------------------------------
  let featureByCode = null;
  function buildingFeature(code) {
    if (!featureByCode) featureByCode = Object.fromEntries(gis('openBuildings').map(f => [f.properties.plusCode, f]));
    return featureByCode[code] || null;
  }

  function zoomToBuilding(code) {
    const f = buildingFeature(code);
    if (!f || !view) return;
    setLayerVisible('openBuildings', true);
    highlightGeometry(f.geometry);
    const g = esriGeometry(f.geometry);
    const xs = g.rings[0].map(p => p[0]), ys = g.rings[0].map(p => p[1]);
    fitPadding();
    view.goTo({ center: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2], zoom: 19 }, { duration: 600 }).catch(() => {});
  }

  return {
    init,
    view: () => view,
    layer: key => layers[key] || null,
    buildingLayer: () => layers.buildings || null,
    /** Layers that answer an identify click, top-most first. */
    identifiableLayers: () => ['electricPoles', 'wells', 'buildings', 'openBuildings', 'footpaths', 'dividers', 'roads', 'waterbodies', 'wards', 'landUse', 'council', 'dpLimit']
      .map(k => layers[k]).filter(Boolean),
    /** Large outlines that answer an identify click only when nothing else is hit. */
    outlineLayers: () => ['council', 'dpLimit'].map(k => layers[k]).filter(Boolean),
    selectedWard: () => (currentWard === 'All' ? null : currentWard),
    focusWard,
    highlightBuilding,
    highlightGeometry,
    buildingFeature,
    zoomToBuilding,
    showLoader(msg) { document.getElementById('map-loading-text').textContent = msg; document.getElementById('map-loading-overlay').classList.remove('hidden'); },
    hideLoader() { document.getElementById('map-loading-overlay').classList.add('hidden'); }
  };
})();

// The map is created the first time the Map View is opened
Router.register('map', () => window.GisMap.init());
