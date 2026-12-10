// js/utils.js
//
// Small helpers shared by every module (formatting, escaping, labels).
// Loaded right after js/config.js; all functions are plain globals.

/** Escape text for innerHTML. Owner names, addresses etc. come straight from Excel. */
function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Escaped value, or a "Not recorded" marker for empty register fields (never a made-up value). */
function orNA(value, suffix) {
  const v = value === null || value === undefined ? '' : String(value).trim();
  if (!v || v === '0' || v === '-' || v.toLowerCase() === 'none') return '<span class="data-na">Not recorded</span>';
  return esc(v) + (suffix ? ' ' + esc(suffix) : '');
}

const fmtNum = (n, digits = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });
const fmtMoney = n => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
const fmtLakh = n => '₹' + (Number(n || 0) / 1e5).toFixed(2) + ' L';
const fmtPct = (a, b) => (b ? (a / b) * 100 : 0).toFixed(1);

/** Console logger with the portal prefix: log('Map', 'ready') / log.warn(...) */
function log(scope, ...args) { console.log(`${APP_CONFIG.logPrefix} [${scope}]`, ...args); }
log.warn = (scope, ...args) => console.warn(`${APP_CONFIG.logPrefix} [${scope}]`, ...args);
log.error = (scope, ...args) => console.error(`${APP_CONFIG.logPrefix} [${scope}]`, ...args);

// ---------------------------------------------------------------------------
// Register vocabulary
// ---------------------------------------------------------------------------

/** Tax heads in register order. `mr` is the column name used in the Excel register. */
const TAX_HEADS = [
  { key: 'propertyTax',   label: 'Property tax',        mr: 'मालमत्ता कर' },
  { key: 'educationCess', label: 'Education cess',      mr: 'शिक्षण कर' },
  { key: 'egsCess',       label: 'EGS cess',            mr: 'रोजगार हमी कर' },
  { key: 'fireCess',      label: 'Fire cess',           mr: 'अग्निशमन कर' },
  { key: 'treeCess',      label: 'Tree cess',           mr: 'वृक्ष कर' },
  { key: 'solidWaste',    label: 'Solid waste charge',  mr: 'घनकचरा शुल्क' },
  { key: 'waterTax',      label: 'General water tax',   mr: 'सामान्य पाणीपट्टी कर' },
  { key: 'lightingTax',   label: 'Lighting & cleaning', mr: 'दिवाबत्ती व साफसफाई कर' }
];

/** Assessment status -> badge class (css/map.css + css/register.css). */
const STATUS_CLASS = { Assessed: 'paid', Exempt: 'exempt', Unassessed: 'unassessed', Deleted: 'deleted' };
const statusBadge = status => `<span class="status-badge ${STATUS_CLASS[status] || 'pending'}">${esc(status)}</span>`;

/** Register floor code -> readable label. */
function floorLabel(code) {
  const c = String(code || '').toUpperCase();
  if (c === 'G') return 'Ground';
  if (c === 'B') return 'Basement';
  if (c === 'M') return 'Mezzanine';
  return /^\d+$/.test(c) ? `Floor ${c}` : (code || '—');
}

/** "Main unit" or "Partition 2". */
const unitLabel = u => (u && u.partitionNo ? `Partition ${u.partitionNo}` : 'Main unit');

/** "Ward 1 • Property 6/1" */
const unitTitle = u => `Ward ${u.wardNo} • Property ${u.propertyNo}${u.partitionNo ? '/' + u.partitionNo : ''}`;

/** Photo caption from its file name: ".../1-2-3-A.jpg" -> "Photo A". */
function photoLabel(file) {
  const m = String(file).match(/-([A-Z])(?:\s*\((\d+)\))?\.jpg$/i);
  return m ? `Photo ${m[1].toUpperCase()}${m[2] ? ' (' + m[2] + ')' : ''}` : 'Photo';
}

/** URL of a photo or plan file listed in the data ('photos' | 'plans'). */
const mediaUrl = (kind, file) => encodeURI(APP_CONFIG.media[kind] + file);

/** Ward numbers present in the register, in numeric order. */
const portalWards = () => ((window.SUMMARY_STATS || {}).wards || []).map(String);

/** <option> list for a ward <select>. */
function wardOptions(allLabel = 'All wards') {
  const totals = (window.SUMMARY_STATS || {}).wardTotals || {};
  return `<option value="All">${esc(allLabel)}</option>` + portalWards()
    .map(w => `<option value="${w}">Ward ${w} (${fmtNum((totals[w] || {}).totalProperties)} properties)</option>`).join('');
}

/** True when building footprints were supplied and built into data/buildingsData.js. */
const hasFootprints = () => Boolean(((window.BUILDINGS_DATA || {}).features || []).length);

/** True when ward boundary polygons were built into data/wardsData.js. */
const hasWardBoundaries = () => Boolean(((window.WARDS_DATA || {}).features || []).length);

/** GeoJSON geometry (lon/lat) -> ArcGIS autocast geometry object in WGS84. */
function esriGeometry(g) {
  const sr = { wkid: 4326 };
  switch (g.type) {
    case 'Point': return { type: 'point', x: g.coordinates[0], y: g.coordinates[1], spatialReference: sr };
    case 'LineString': return { type: 'polyline', paths: [g.coordinates], spatialReference: sr };
    case 'MultiLineString': return { type: 'polyline', paths: g.coordinates, spatialReference: sr };
    case 'Polygon': return { type: 'polygon', rings: g.coordinates, spatialReference: sr };
    case 'MultiPolygon': return { type: 'polygon', rings: g.coordinates.flat(), spatialReference: sr };
    default: throw new Error(`Unsupported geometry type ${g.type}`);
  }
}

/** Short message at the bottom of the screen, read out by screen readers. */
function showToast(message, ms = 3200) {
  let box = document.getElementById('app-toast');
  if (!box) {
    box = Object.assign(document.createElement('div'), { id: 'app-toast', className: 'app-toast' });
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => box.classList.remove('show'), ms);
}
