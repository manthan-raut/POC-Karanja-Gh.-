# Karanja (Gh.) Property Tax GIS Portal

Static, client-side portal for **Karanja (Gh.) Nagar Panchayat** (Wardha): dashboard, GIS map,
searchable tax register with survey photos and floor plans, and printable / exportable reports.
Built on the Shahapur portal, reworked for Karanja's assessment register.

No server or build step: a Python script turns the source data into `data/*.js`, and the
pages load those files directly.

## Quick start

```bash
pip install openpyxl
python scripts/build_data.py            # Excel + photos + plans + shapefiles + GDB -> data/
node scripts/verify_syntax.js           # syntax check of every loaded script
node scripts/test_app_integration.js    # data / search / payments / reports / GIS / media checks
python -m http.server 8080              # then open http://localhost:8080
```

Demo login: `admin@gmail.com` / `112233` (set in `js/config.js`; POC only, not real security).

## Source data

| Source | Used for |
| --- | --- |
| `ALL WARD.xlsx` (sheet `correction`) | Assessment register, 17 wards |
| `RESIZED PHOTO KARANJA GHA/WARD-n/` | Survey photos `W-P-A.jpg`, `W-P-N-A.jpg` (partition N), `-B`/`-C` = more photos |
| `JPG/` | Floor plans `W-P.jpg`, `W-P-N.jpg` |
| `shapefile_bnd/` | `Karanja_council_boundary.shp` (council, 3.32 sq.km), `Ward_boundary.shp` (17 wards, field `Name` = ward no.), `outer_boundary.shp` (development-plan limit, 20.3 sq.km). UTM 44N |
| `Karanja_Ghadge/Karanja_Ghadge.gdb` | Reference layers: land use, water bodies, road polygons (surface, width), dividers, footpaths, wells, electric poles (streetlight, light type). The boundaries are used from here when the shapefiles are absent |
| GDB layer `Built_up` | *Missing from the supplied copy* (see below). Building footprints with `Property_No` |
| `open_buildings/karanja_open_buildings.csv` | Stand-in building footprints: [Google Open Buildings v3](https://sites.research.google/open-buildings/) (CC BY 4.0 / ODbL), extracted by `scripts/fetch_open_buildings.py`. AI-detected from satellite imagery, no property numbers |

One key links everything: **ward-property-partition** (e.g. `1-6-1` = ward 1, property 6/1).
A photo or plan is shown only for the unit with exactly that key.

### How the register is read

The sheet is a print layout: each property is a block of rows.

1. **Header row** (column A = ward): property no. (`6`, or `6/1` for a partition), old ward / old
   property no., zone, owner, occupant, building name, address, plot area (sq.ft).
2. **Floor rows**: owner ID (`KANR…`, first row only), category, floor, year, construction type,
   use, area, rate, ALV, depreciation, repairs, RV.
3. **Totals row** per category group (residential, commercial, penalty …): property tax, education
   cess, EGS cess, fire cess, tree cess, solid-waste charge, water tax, lighting tax, total.
4. **`संपूर्ण मालमत्तेवरील कर`** row: charges levied once per property.

Tax demand = all group totals + the whole-property row. Rows with only a name are co-owners;
text such as "missing name" is kept as a survey remark. Status: **Assessed** (demand > 0),
**Exempt** (every floor marked `N/T`), **Unassessed**, or **Deleted** ("Delete Property.").

### Data issues found (see `data/linkReport.json`)

- **The sheet is not the complete register.** 3,600 units have survey photos or plans but no
  row in the sheet (e.g. ward 16 has photos up to property 2309, the sheet has 528 entries;
  681 of the 952 plans). They are listed in Reports → *Surveyed Units Missing from the Register*.
- **Ward 13**: 191 blocks were pasted without the rate column, so their values sit one column
  to the left. The builder detects and realigns them (1,142 rows) and restores the rate from
  ALV = area (sq.m) × rate.
- **W17-444 / W17-450**: their totals rows appear swapped (floor ALVs 6,019.75 / 783.17 vs totals
  1,444.46 / 5,358.46). **W1-107/1** has floors but no totals row. Shown as in the sheet; flagged.
- 19 old property numbers were turned into dates by Excel (`2959/1` → 1-Jan-2959); recovered
  as `year/month` and listed under `oldNumbersRecoveredFromDates`.
- W16-3 appears twice (both deleted); 5 owner IDs are used on two properties.
- **`Built_up` is missing from the geodatabase.** The GDB catalogue describes a `Built_up` layer
  (building footprints, field `Property_No`), but its table files are not in
  `Karanja_Ghadge.gdb`. The layer was probably left out when the folder was copied. Until it is
  supplied, properties are placed on the map by ward (search zooms to the ward), not by building.
- `Road_L` (road centre lines) has no attributes and `LU_LC` is a coarser copy of `Land_Use`; both
  are left out. `Drainage` is empty. Ward polygons cover 3.28 of the council's 3.32 sq.km.

## Features

- **Dashboard** — active properties, tax demand, RV / ALV, assessment status, demand by tax
  head, category, construction type, zones, category by ward, survey coverage by ward, ward
  breakdown (with ward area) and highest demands. A ward filter scopes the KPIs and donuts. From
  the GIS survey: poles and streetlights by ward, and town assets (light types, wells, road
  surfaces and areas, water bodies).
- **Map** — council, ward and development-plan boundaries, with ward labels. **Wards are coloured
  by register figures**: tax demand, properties, properties / ha, assessed % or streetlight
  coverage. Layers: roads by surface, water bodies, land use, dividers, footpaths, wells, and
  electric poles with or without a streetlight. There is a legend, and clicking any feature opens
  a popup. A ward popup shows its area, register totals and asset counts, plus a *Select ward*
  button. The ward query gives a summary card with a link to Tax Records filtered to that ward.
  Property search opens the register panel (photos, plan, floors, tax) and zooms to the
  property's ward. The 100 m buffer counts poles and wells. Other tools: satellite, topographic
  and Google basemaps, MRSAC WMS, and measure. With footprints, identify, highlight and buffer
  also work per building.
- **Tax Records** — search by owner / occupant (Marathi or English), `W1-6`, `1-6-1`, old number,
  owner ID or address; filter by ward, status and category; full details with floor-wise
  assessment and tax heads; printable assessment card.
- **Payments** — download a template, fill *Paid Amount* (and optional date / receipt), import.
  Payments are stored in the browser as an overlay; the register is never modified.
- **Reports** — ward summary, ward area & infrastructure (GIS), demand by tax head, register, high demand, unassessed / exempt,
  floor-wise assessment, deleted entries, data gaps, surveyed-but-not-in-register. Export to
  Excel, CSV, or Print / PDF (rendered by the browser, so Marathi prints correctly).

## Code layout

```text
index.html, app.html        landing/login page and the application shell
css/                        shared design system (from Shahapur) + register.css for Karanja parts
js/config.js                everything council-specific (names, centre, media folders, login)
js/utils.js                 shared helpers: escaping, number formats, labels, tax heads
js/taxDataService.js        register access, search, payment overlay
js/router.js                hash router; pages register themselves
js/propertyView.js          floor table / tax heads / details, details modal, print card
js/mediaViewer.js           photo & plan viewer (zoom, pan, keyboard)
js/dashboard.js             dashboard page
js/map.js, mapTools.js      map view, layer catalogue, ward theme, popups, legend, ward query;
                            identify / search / buffer / measure
js/propertyPanel.js         map property panel
js/taxRecords.js            tax records page and payment import
js/reports.js               report definitions and preview
js/export/                  PDF (print), Excel, CSV
scripts/build_data.py       data builder (register, media, GIS layers, ward figures)
scripts/filegdb.py          dependency-free File Geodatabase reader (fields, points, lines,
                            polygons; true curves densified) - no GDAL needed
scripts/geo.py              shapefile reader, UTM -> WGS84, simplification, point-in-polygon
data/                       generated - do not edit by hand (all geometry in lon/lat, WGS84)
```

To adapt the portal to another council: edit `js/config.js` and the paths / constants at the top
of `scripts/build_data.py`, then rebuild.

## AI-detected buildings (stand-in)

Until the surveyed `Built_up` layer arrives, the map shows building outlines from Google Open
Buildings v3:

```
python scripts/fetch_open_buildings.py   # streams the 4.8 GB S2 tile 3bd once, keeps only Karanja (~10 min)
python scripts/build_data.py             # adds the layer "Buildings (AI-detected)"
```

Footprints with confidence below 0.70 are dropped; the rest are kept when their centre lies in the
development-plan limit, and are counted per ward (ward popup, ward theme "Building density",
dashboard Town Assets, report "Ward GIS profile", 100 m buffer). Remove the CSV and rebuild to
drop the layer.

### Buildings and houses

`scripts/build_data.py` places every active property on a building automatically
(`data/buildingLinks.js`). Neither the register nor the survey photos carry coordinates, so the
placement is **approximate**: in each ward the buildings are put in street order (a north-to-south
sweep in ~40 m bands, alternating direction) and the properties, in property-number order, are
spread over them in proportion (one or two houses per building). The portal labels these matches
"Approximate match".

- Choose a ward in the drop-down: the **Ward & houses** tab shows the ward's figures and every
  house (photo, owner, use, demand, status), with a filter and sort. Clicking a house opens its
  record and zooms to its building.
- Clicking a building opens the houses placed on it, with photos and plans.

Checked positions override the approximation: put `open_buildings/building_links.json`
(`{"links": {"<plus code>": ["<ward>-<property>", ...]}}`) next to the CSV and rebuild; those
buildings are marked "Verified". Unknown buildings or properties are dropped and listed in
`data/linkReport.json` → `buildingLinksDropped`.

## Adding footprints later

Any one of these is picked up by `scripts/build_data.py`, in this order:

1. A complete `Karanja_Ghadge.gdb` that includes the `Built_up` table files (`a0000000a.*` style).
2. `shapefile_bnd/Built_up.shp/.dbf/.prj`, exported from that layer.
3. Shahapur-style `Karanja Tagged Data/WARD_n.shp`, with the `newpropno` field.

The tag field (`Property_No`, `newpropno` or `Prop_No`) is read as follows:
- `W-P` or `W-P-N` (e.g. `5-10`, `W5-10/1`): names the ward itself.
- A plain property number (`279`, `279,279/1`, `562+563`): the ward is taken from the ward polygon
  that contains the footprint.

The footprint layer, identify, highlight and per-building buffer then switch on. Check
`data/linkReport.json` for untagged footprints (`footprintsWithoutUnits`) and footprints outside
every ward (`footprintsWithoutWard`).
