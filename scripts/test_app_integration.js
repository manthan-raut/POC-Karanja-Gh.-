// Integration test: loads the real data and the portal's non-DOM logic in Node and checks
// that the register, the data service, the reports and the media links agree.
//   node scripts/test_app_integration.js      (run from the portal folder)
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${msg}`);
  if (!ok) failures++;
};

// Minimal browser stand-ins: the modules only touch the DOM inside render functions.
const store = {};
const sandbox = {
  console,
  localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
  sessionStorage: { getItem: () => 'true', setItem() {}, removeItem() {} },
  location: { pathname: '/app.html', hash: '' },
  document: { addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
  addEventListener() {}
};
sandbox.window = sandbox;
vm.createContext(sandbox);
const load = f => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
['js/config.js', 'js/utils.js', 'data/summaryStats.js', 'data/taxRecordsData.js', 'data/buildingsData.js',
  'data/wardsData.js', 'data/councilData.js', 'data/gisLayers.js', 'data/buildingLinks.js',
  'js/taxDataService.js', 'js/buildingLinks.js', 'js/router.js', 'js/reports.js'].forEach(load);

const { TaxDataService: svc, SUMMARY_STATS: summary, ReportDefinitions: reports } = sandbox;
const all = svc.getAll();
const active = all.filter(u => u.status !== 'Deleted');
const near = (a, b) => Math.abs(a - b) < 0.5;

console.log('\nRegister');
check(all.length === summary.registerEntries, `${all.length} register entries loaded`);
check(active.length === summary.totalProperties, `${active.length} active properties match the summary`);
check(new Set(all.map(u => u.unitKey)).size === all.length, 'unit keys are unique');
check(new Set(all.map(u => u.propertyId)).size === all.length, 'property ids are unique');
check(all.every(u => near(Object.values(u.taxes).reduce((a, b) => a + b, 0), u.totalTax)), 'every unit: tax heads add up to the total demand');
check(near(active.reduce((t, u) => t + u.totalTax, 0), summary.totalTax), `total demand ₹${summary.totalTax.toLocaleString('en-IN')} matches the summary`);
// A few blocks in the sheet have a missing or misplaced totals row; the builder must flag them all
const linkReport = JSON.parse(fs.readFileSync(path.join(root, 'data/linkReport.json'), 'utf8'));
const alvMismatch = all.filter(u => u.floors.length && !near(u.floors.reduce((t, f) => t + f.alv, 0), u.alv)).map(u => u.propIdentifier);
check(alvMismatch.every(id => (linkReport.alvMismatch || []).includes(id)),
  `floor ALV = unit ALV, except ${alvMismatch.length} sheet errors listed in linkReport.json (${alvMismatch.join(', ')})`);
check(all.filter(u => u.status === 'Assessed').every(u => u.totalTax > 0), 'assessed units all have a demand');

// Spot check against the Excel sheet: ward 1, property 1 = 730 (group) + 192 (whole-property charges)
const w1p1 = svc.getByPropertyId('1-1-0');
check(w1p1 && w1p1.totalTax === 922 && w1p1.ownerID === 'KANR00000002', 'W1-1: demand ₹922, owner ID KANR00000002 (as in the sheet)');
const w13 = svc.getByPropertyId('W13-270');
check(w13 && w13.totalTax === 832 && w13.floors[0].rate === 135, 'W13-270 (rate column missing in the sheet) realigned: ₹832, rate 135');

console.log('\nLookup & search');
check(svc.getByPropertyId('W1-6/1')?.unitKey === '1-6-1', 'identifier W1-6/1 -> unit 1-6-1');
check(svc.getAllByPropertyNo('1', '6').map(u => u.partitionNo).join(',') === ',1', 'property W1-6 has main unit + partition 1, main first');
check(svc.searchRecords('W1-6').length === 2, 'search "W1-6" returns the property and its partition');
check(svc.searchRecords('1-6-1').length === 1, 'search "1-6-1" returns exactly that partition');
check(svc.searchRecords('kanr00000002')[0]?.unitKey === '1-1-0', 'search by owner ID (case-insensitive)');
check(svc.searchRecords('काशीकर').length > 0, 'search by Marathi name');
check(svc.searchRecords('6', '1').every(u => u.wardNo === '1' && u.propertyNo === '6'), 'bare number + ward = exact property in that ward');

console.log('\nPayments overlay');
const res = svc.importPayments([{ unitKey: '1-1-0', paidAmount: 500, lastPaymentDate: '2026-12-01' }, { unitKey: '99-1-0', paidAmount: 1 }]);
const paid = svc.getByPropertyId('1-1-0');
check(res.updated === 1 && res.unknown[0] === '99-1-0', 'unknown unit keys are reported, not added');
check(paid.paidAmount === 500 && paid.pendingAmount === 422 && paid.paymentStatus === 'Partly paid', 'payment applied: ₹422 pending, partly paid');
check(JSON.parse(store[sandbox.APP_CONFIG.paymentsStorageKey])['1-1-0'].paidAmount === 500, 'payment persisted to localStorage');
svc.resetPayments();
check(svc.getByPropertyId('1-1-0').paidAmount === 0, 'reset clears payments');

console.log('\nReports');
const filters = { ward: 'All', status: 'All', category: 'All', minTax: 10000, gap: 'any' };
for (const [key, r] of Object.entries(reports)) {
  const rows = r.rows(all, filters);
  check(Array.isArray(rows) && rows.length > 0 && r.columns.every(c => c.key in rows[0] || rows[0][c.key] === undefined),
    `${key}: ${rows.length} rows`);
}
const wardSummary = reports.ward_summary.rows(all, filters);
const total = wardSummary.find(r => r.ward === 'Total');
check(near(wardSummary.filter(r => r.ward !== 'Total').reduce((t, r) => t + r.demand, 0), total.demand), 'ward summary: wards add up to the Total row');
check(near(total.demand, summary.totalTax), 'ward summary total = register total');
check(reports.high_demand.rows(all, filters).every(u => u.totalTax >= 10000), 'high demand report respects the minimum');

console.log('\nGIS layers');
const { WARDS_DATA: wardsData, COUNCIL_DATA: councilData, GIS_LAYERS: gisLayers } = sandbox;
const wardFeatures = wardsData.features;
const totals = summary.wardTotals;
check(wardFeatures.length === summary.wards.length, `${wardFeatures.length} ward polygons for ${summary.wards.length} register wards`);
check(wardFeatures.every(f => summary.wards.includes(String(f.properties.Ward_No))), 'every ward polygon is a register ward');
check(wardFeatures.every(f => {
  const p = f.properties, t = totals[p.Ward_No];
  return p.totalProperties === t.totalProperties && near(p.totalTax, t.totalTax) && p.assessedCount === t.assessedCount;
}), 'ward polygons carry the same figures as the register summary');
check(near(wardFeatures.reduce((t, f) => t + f.properties.totalTax, 0), summary.totalTax), 'ward polygons add up to the total demand');
const areaHa = wardFeatures.reduce((t, f) => t + f.properties.areaHa, 0);
check(Math.abs(areaHa / 100 - councilData.features[0].properties.areaSqKm) < 0.05,
  `ward areas (${(areaHa / 100).toFixed(2)} sq.km) add up to the council area (${councilData.features[0].properties.areaSqKm} sq.km)`);
const [xmin, ymin, xmax, ymax] = summary.extent;
check(xmin > 78.3 && xmax < 78.5 && ymin > 21.1 && ymax < 21.25, `home extent is over Karanja (${summary.extent.join(', ')})`);

const everyCoord = (g, fn) => {
  const walk = c => (typeof c[0] === 'number' ? fn(c) : c.every(walk));
  return walk(g.coordinates);
};
const layerEntries = Object.entries(gisLayers);
check(layerEntries.length >= 7, `${layerEntries.length} reference layers: ${layerEntries.map(([k, v]) => `${k} ${v.features.length}`).join(', ')}`);
const allFeatures = [...wardFeatures, ...councilData.features, ...layerEntries.flatMap(([, v]) => v.features)];
check(allFeatures.every(f => everyCoord(f.geometry, ([x, y]) => x > 78.3 && x < 78.5 && y > 21.1 && y < 21.25)),
  'every vertex of every layer lies in the Karanja area (lon/lat, UTM 44N converted)');
let geomErrors = 0;
allFeatures.forEach(f => {
  try {
    const g = sandbox.esriGeometry(f.geometry);
    if (g.type === 'polygon' && !g.rings.every(r => r.length >= 4 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1])) geomErrors++;
  } catch (err) { geomErrors++; }
});
check(!geomErrors, `all ${allFeatures.length} features convert to ArcGIS geometry with closed rings${geomErrors ? ` (${geomErrors} bad)` : ''}`);
const infra = summary.infrastructure;
check(gisLayers.electricPoles.features.length === infra.electricPoles && infra.electricPoles === 2514, `${infra.electricPoles} electric poles (${infra.streetlights} with streetlight), as in the GDB`);
const polesInWards = wardFeatures.reduce((t, f) => t + f.properties.electricPoles, 0);
check(polesInWards > 0 && polesInWards <= infra.electricPoles, `${polesInWards} poles fall inside a ward (the rest lie in the development-plan area outside the town)`);
check(summary.gdbMissingLayers.includes('Built_up') === !sandbox.BUILDINGS_DATA.features.length,
  'missing Built_up layer is reported exactly when there are no footprints');
const ob = gisLayers.openBuildings;
if (ob) {
  const obf = ob.features;
  check(obf.length > 0 && obf.length === infra.openBuildings.count, `${obf.length} AI-detected building footprints (Google Open Buildings, confidence >= ${ob.minConfidence})`);
  check(obf.every(f => f.properties.confidence >= ob.minConfidence && f.properties.areaSqM > 0), 'every footprint meets the confidence threshold and has an area');
  const inWard = obf.filter(f => f.properties.wardNo);
  check(inWard.every(f => summary.wards.includes(String(f.properties.wardNo))), `${inWard.length} footprints are placed in a register ward`);
  check(wardFeatures.reduce((t, f) => t + f.properties.buildings, 0) === inWard.length, 'ward building counts add up to the footprints placed in wards');
} else {
  console.log('  - openBuildings layer not built (run scripts/fetch_open_buildings.py)');
}

console.log('\nBuilding links');
{
  const links = sandbox.BuildingLinks;
  const data = sandbox.BUILDING_LINKS;
  const feats = (gisLayers.openBuildings || { features: [] }).features;
  const wardOf = Object.fromEntries(feats.map(f => [f.properties.plusCode, f.properties.wardNo]));
  const activeProps = new Set(active.map(u => `${u.wardNo}-${u.propertyNo}`));
  const entries = Object.entries(data.links);
  check(entries.every(([code, keys]) => code in wardOf && keys.every(k => activeProps.has(k))), `${entries.length} buildings matched, every key a real footprint and an active property`);
  check(entries.every(([code, keys]) => keys.every(k => k.split('-')[0] === wardOf[code])), 'every property sits on a building in its own ward');
  const wardsWithBuildings = new Set(feats.map(f => f.properties.wardNo).filter(Boolean));
  const placeable = [...activeProps].filter(k => wardsWithBuildings.has(k.split('-')[0]));
  check(links.linkedProperties() === placeable.length, `all ${placeable.length} active properties are placed on a building`);
  const [code, keys] = entries.find(([, k]) => k.length > 1) || entries[0];
  check(links.unitsForBuilding(code).length >= keys.length && links.forProperty(keys[0])[0] === code, 'lookup works both ways (building -> units, property -> building)');
  check(entries.every(([c]) => links.isVerified(c) === (data.verified || []).includes(c)), `${(data.verified || []).length} verified links, the rest approximate`);
}

console.log('\nMedia files');
const missing = [];
all.forEach(u => {
  u.photos.forEach(p => { if (!fs.existsSync(path.join(root, sandbox.APP_CONFIG.media.photos, p))) missing.push(p); });
  u.plans.forEach(p => { if (!fs.existsSync(path.join(root, sandbox.APP_CONFIG.media.plans, p))) missing.push(p); });
});
check(!missing.length, `every linked photo / plan exists on disk${missing.length ? ' - missing: ' + missing.slice(0, 5).join(', ') : ''}`);
// File name W-P[-N][-A].jpg must name exactly this unit (numbers compared as numbers: 9-01-A = 9-1)
const fileKey = f => {
  const m = f.split('/').pop().match(/^(\d+)-(\d+)(?:-(\d+))?(?:-[A-Z])?(?:\s*\(\d+\))?\.jpg$/i);
  return m ? `${+m[1]}-${+m[2]}-${+(m[3] || 0)}` : null;
};
check(all.every(u => [...u.photos, ...u.plans].every(f => fileKey(f) === u.unitKey)), 'photos and plans are linked only to their own unit');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
