"""
Karanja (Gh.) data builder.

Turns the source data supplied for Karanja (Ghadge) Nagar Panchayat into the static
JS / JSON files the portal loads (no server, no database):

  1. ALL WARD.xlsx                          -> property assessment register (sheet 'correction')
  2. RESIZED PHOTO KARANJA GHA/WARD-n/*.jpg -> survey photos   W-P-A.jpg, W-P-N-A.jpg, ...-B/-C
  3. JPG/*.jpg                              -> floor plans     W-P.jpg,   W-P-N.jpg
  4. shapefile_bnd/*.shp                    -> council, ward and development-plan boundaries
  5. Karanja_Ghadge/Karanja_Ghadge.gdb      -> reference layers (land use, roads, water bodies, wells,
                                               electric poles ...) and, when present, the 'Built_up'
                                               building footprints tagged with Property_No
                                               (read by scripts/filegdb.py - no GDAL needed)

Register layout
---------------
The sheet is an assessment *print layout*, not one row per property. Every property is a
block of rows that starts with a header row (column A = ward number):

  header row   ward, property no ('6' or '6/1' = partition 1), old ward / old property no,
               zone, old plot / tax / areas, owner, occupant, building name, address, plot area
  floor rows   owner ID (KANR...) on the first one, category, floor, year, construction type,
               use, area (sq.ft / sq.m), rate, ALV, depreciation, repairs, RV
  totals row   per category group: ALV / RV totals and the tax heads (property tax, cesses ...)
  'whole' row  'संपूर्ण मालमत्तेवरील कर' - charges levied once per property (fire, solid waste, water)
  other rows   co-owner names or survey remarks ('missing name', ...)

A property can hold several category groups (e.g. residential + commercial + penalty), each
followed by its own totals row. The property's tax = all group totals + the 'whole' row.

Every unit is identified by one key: ward-property-partition (partition 0 = main unit).
Photos and plans use the same numbering. No values are invented: missing data stays empty
and the UI shows "Not recorded". data/linkReport.json lists everything that did not link.

Run:  python scripts/build_data.py
"""
import os
import re
import sys
import json
import datetime
from collections import Counter, defaultdict

import openpyxl

import geo
from filegdb import FileGDB

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

# ---------------------------------------------------------------------------
# Paths & constants
# ---------------------------------------------------------------------------
BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
EXCEL_PATH = os.path.join(BASE_DIR, "ALL WARD.xlsx")
PHOTOS_DIR = os.path.join(BASE_DIR, "RESIZED PHOTO KARANJA GHA")
PLANS_DIR = os.path.join(BASE_DIR, "JPG")
GDB_PATH = os.path.join(BASE_DIR, "Karanja_Ghadge", "Karanja_Ghadge.gdb")
BOUNDARY_DIR = os.path.join(BASE_DIR, "shapefile_bnd")
TAGGED_DIR = os.path.join(BASE_DIR, "Karanja Tagged Data")  # optional, Shahapur-style footprints
OUTPUT_DIR = os.path.join(BASE_DIR, "data")

# Approximate town centre, used only when no boundary is available to compute an extent.
DEFAULT_CENTER = [78.4095, 21.1665]

# Boundaries: key -> (shapefile in shapefile_bnd/ (preferred), GDB layer (fallback), fields kept)
BOUNDARY_SOURCES = {
    "council": ("Karanja_council_boundary", "Karanja_Outer", ["Area"]),
    "wards": ("Ward_boundary", "Ward_Bnd", ["Name", "Zone"]),
    "dpLimit": ("outer_boundary", "DP_Outer", ["Area"]),
}
# Reference layers drawn on the map: (key, GDB layer, title, geometry type, attribute fields kept).
# Road_L (centre lines without attributes), LU_LC (a coarser copy of Land_Use) and the empty
# Drainage layer are left out.
REFERENCE_LAYERS = [
    ("landUse", "Land_Use", "Land use", "polygon", ["Type"]),
    ("waterbodies", "Waterbody", "Water bodies", "polygon", ["Type"]),
    ("roads", "Road_Polygon", "Roads", "polygon", ["Type", "Width"]),
    ("dividers", "Divider", "Road dividers", "polygon", []),
    ("footpaths", "Foothpath", "Footpaths & checkers", "polygon", ["Name"]),
    ("wells", "Well", "Wells", "point", ["Type"]),
    ("electricPoles", "Electric_Pole", "Electric poles", "point", ["Type", "Streetlight_Available", "Type_of_Light"]),
]
FOOTPRINT_TAG_FIELDS = ["Property_No", "newpropno", "Prop_No"]
SIMPLIFY_TOLERANCE_M = 0.25   # vertex simplification for the web (well below what the eye can see)

# AI-detected building footprints (Google Open Buildings v3, CC BY 4.0 / ODbL), extracted for the
# development-plan area by scripts/fetch_open_buildings.py. Used only while no surveyed footprints
# exist: they carry no property numbers, so they are placed by ward, never linked to a unit.
OPEN_BUILDINGS_CSV = os.path.join(BASE_DIR, "open_buildings", "karanja_open_buildings.csv")
# Building -> property links made on the map ("Link to property", then "Export links").
# {"version": 1, "links": {"<plus code>": ["<ward>-<property>", ...]}}
BUILDING_LINKS_JSON = os.path.join(BASE_DIR, "open_buildings", "building_links.json")
OPEN_BUILDINGS_MIN_CONFIDENCE = 0.70   # Google: >= 0.70 keeps precision high in rural India
OPEN_BUILDINGS_CREDIT = "Google Open Buildings v3 (CC BY 4.0 / ODbL)"

WHOLE_PROPERTY_LABEL = "संपूर्ण मालमत्तेवरील कर"
SQFT_PER_SQM = 10.7639

# Column indexes of the register (row 1 is the header; verified in read_register()).
C = {
    "ward": 0, "prop": 1, "oldWard": 2, "oldProp": 3, "zone": 4, "oldPlot": 5, "oldTax": 6,
    "oldPlotArea": 7, "oldBuiltArea": 8, "owner": 9, "occupant": 10, "category": 11,
    "building": 12, "address": 13, "plotArea": 14, "floor": 15, "year": 16, "construction": 17,
    "use": 18, "areaSqFt": 19, "areaSqM": 20, "rate": 21, "alv": 22, "depreciation": 23,
    "repairs": 24, "rv": 25,
    # tax heads (totals rows and the 'whole property' row)
    "propertyTax": 26, "educationCess": 27, "egsCess": 28, "fireCess": 29, "treeCess": 30,
    "solidWaste": 31, "waterTax": 32, "lightingTax": 33, "total": 34,
}
NUM_COLS = 35
TAX_HEADS = ["propertyTax", "educationCess", "egsCess", "fireCess", "treeCess",
             "solidWaste", "waterTax", "lightingTax"]
EXPECTED_HEADERS = {C["ward"]: "वार्ड क्र.", C["prop"]: "मालमत्ता क्र.", C["owner"]: "मालमत्ता धारकाचे नाव",
                    C["total"]: "एकूण"}

# Text in the owner column of a floor/extra row that is a survey remark, not a person's name.
REMARK_RE = re.compile(r"miss|mistek|mising|name|delete|open plot|not avail|नाही", re.I)
OWNER_ID_RE = re.compile(r"KANR\d+", re.I)
DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")

os.makedirs(OUTPUT_DIR, exist_ok=True)
report = {"warnings": []}


def warn(msg):
    report["warnings"].append(msg)
    print("  WARNING:", msg)


# ---------------------------------------------------------------------------
# Small value helpers
# ---------------------------------------------------------------------------
def text(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return re.sub(r"\s+", " ", str(v)).strip()


def num(v, digits=2):
    try:
        return round(float(v), digits) if text(v) not in ("", "-") else 0.0
    except ValueError:
        return 0.0


def is_blank(v):
    return text(v) in ("", "-", "0")


def old_property_no(v, ward, prop):
    """Old numbers look like '1157/0'; Excel turned a few ('2959/1') into dates - undo that."""
    if isinstance(v, datetime.datetime):
        fixed = f"{v.year}/{v.month}" if v.day == 1 else f"{v.year}/{v.month}/{v.day}"
        warn(f"W{ward}-{prop}: old property no was stored as a date by Excel; read as '{fixed}'.")
        report.setdefault("oldNumbersRecoveredFromDates", []).append(f"W{ward}-{prop}: {fixed}")
        return fixed
    return text(v)


# ---------------------------------------------------------------------------
# 1. Media index:  (ward, prop, partition) -> [relative file paths]
# ---------------------------------------------------------------------------
PHOTO_RE = re.compile(r"^(\d+)-(\d+)(?:-(\d+))?(?:-([A-Z]))?(?:\s*\((\d+)\))?$", re.I)
PLAN_RE = re.compile(r"^(\d+)-(\d+)(?:-(\d+))?$")


def index_photos():
    """Photos live in one folder per ward. Order per unit: A, B, C, then extra shots '(1)'."""
    found, unparsed = defaultdict(list), []
    for root, _, files in os.walk(PHOTOS_DIR):
        for fn in files:
            if not fn.lower().endswith(".jpg"):
                continue
            m = PHOTO_RE.match(os.path.splitext(fn)[0].strip())
            rel = os.path.relpath(os.path.join(root, fn), PHOTOS_DIR).replace(os.sep, "/")
            if not m:
                unparsed.append(rel)
                continue
            key = (int(m[1]), int(m[2]), int(m[3]) if m[3] else 0)
            letter = (m[4] or "A").upper()          # '13-189.jpg' has no letter -> photo A
            found[key].append(((letter, int(m[5] or 0)), rel))
    if unparsed:
        warn(f"{len(unparsed)} photo file names could not be parsed: {unparsed[:10]}")
    photos = {k: [rel for _, rel in sorted(v)] for k, v in found.items()}
    print(f"  Photos: {sum(map(len, photos.values()))} files for {len(photos)} units.")
    return photos


def index_plans():
    plans, unparsed = defaultdict(list), []
    for fn in sorted(os.listdir(PLANS_DIR)) if os.path.isdir(PLANS_DIR) else []:
        if not fn.lower().endswith(".jpg"):
            continue
        m = PLAN_RE.match(os.path.splitext(fn)[0].strip())
        if not m:
            unparsed.append(fn)
            continue
        plans[(int(m[1]), int(m[2]), int(m[3]) if m[3] else 0)].append(fn)
    if unparsed:
        warn(f"{len(unparsed)} plan file names could not be parsed: {unparsed[:10]}")
    print(f"  Plans: {sum(map(len, plans.values()))} files for {len(plans)} units.")
    return dict(plans)


# ---------------------------------------------------------------------------
# 2. Register: split the sheet into property blocks and read each block
# ---------------------------------------------------------------------------
def realign(row):
    """Some blocks (ward 13) were pasted without the rate column, so every value from
    'rate' onwards sits one column to the left: RV in col 24 instead of 25, total in 33
    instead of 34. Put such rows back in place; the rate is restored in parse_floor()."""
    rate = C["rate"]
    shifted_floor = row[C["rv"]] is None and row[C["rv"] - 1] is not None and text(row[C["construction"]])
    shifted_total = row[C["total"]] is None and row[C["total"] - 1] is not None
    if shifted_floor or shifted_total:
        report["realignedRows"] = report.get("realignedRows", 0) + 1
        return row[:rate] + [None] + row[rate:NUM_COLS - 1]
    return row


def classify(row):
    if text(row[C["category"]]) == WHOLE_PROPERTY_LABEL:
        return "whole"
    if not is_blank(row[C["floor"]]) or text(row[C["construction"]]):
        return "floor"
    if row[C["total"]] is not None or row[C["propertyTax"]] is not None:
        return "total"
    if all(v is None or text(v) == "" for v in row):
        return "blank"
    return "extra"


def parse_floor(row):
    floor = text(row[C["floor"]])
    construction = text(row[C["construction"]])
    area_sqm, alv = num(row[C["areaSqM"]], 6), num(row[C["alv"]])
    rate = num(row[C["rate"]])
    if row[C["rate"]] is None and area_sqm:
        rate = round(alv / area_sqm, 2)   # realigned row: the register defines ALV = area (sq.m) x rate
    return {
        "category": text(row[C["category"]]),
        "floor": "G" if floor in ("", "0") else floor,  # G ground, 1/2/3 upper, B basement, M mezzanine
        "year": int(num(row[C["year"]], 0)) or None,
        "construction": construction,
        "use": text(row[C["use"]]),
        "areaSqFt": num(row[C["areaSqFt"]]),
        "areaSqM": num(row[C["areaSqM"]]),
        "rate": rate,
        "alv": alv,
        "depreciation": num(row[C["depreciation"]]),
        "repairs": num(row[C["repairs"]]),
        "rv": num(row[C["rv"]]),
        # '-N/T' = not taxable, '-G/T' = government taxable (as written in the register)
        "taxable": not construction.upper().endswith("N/T"),
        "openLand": construction.startswith("खुल"),   # खुले भूखंड / खुली जागा = open land
    }


def parse_block(header, rows):
    ward = int(num(header[C["ward"]], 0))
    prop_txt = text(header[C["prop"]]).replace(" ", "")
    m = re.fullmatch(r"(\d+)(?:/(\d+))?", prop_txt)
    if not m:
        warn(f"Ward {ward}: unreadable property number '{prop_txt}'; block skipped.")
        return None
    prop, part = int(m[1]), int(m[2]) if m[2] else 0

    floors, taxes = [], dict.fromkeys(TAX_HEADS, 0.0)
    group_total = whole_total = 0.0
    totals = {"alv": 0.0, "depreciation": 0.0, "repairs": 0.0, "rv": 0.0}
    owner_ids, co_owners, remarks = [], [], []

    def owner_cell(value):
        """The owner column of a non-header row holds an owner ID, a co-owner or a remark."""
        val = text(value)
        if not val or val == "-":
            return
        ids = OWNER_ID_RE.findall(val)
        if ids:
            owner_ids.extend(i.upper() for i in ids)
        elif REMARK_RE.search(val) or re.fullmatch(r"[\d\s.]+", val):
            remarks.append(val)
        else:
            co_owners.append(val)

    for r in rows:
        kind = classify(r)
        if kind == "floor":
            floors.append(parse_floor(r))
            owner_cell(r[C["owner"]])
        elif kind == "total":
            for k in totals:
                totals[k] += num(r[C[k]])
            for k in TAX_HEADS:
                taxes[k] += num(r[C[k]])
            group_total += num(r[C["total"]])
        elif kind == "whole":
            for k in TAX_HEADS:
                taxes[k] += num(r[C[k]])
            whole_total += num(r[C["total"]])
        elif kind == "extra":
            owner_cell(r[C["owner"]])
            for v in r[C["category"]:]:       # an owner ID sometimes sits in a later column
                owner_ids.extend(i.upper() for i in OWNER_ID_RE.findall(text(v)))

    owner = text(header[C["owner"]])
    deleted = bool(re.match(r"delete", owner, re.I)) or any(re.match(r"delete", x, re.I) for x in remarks)
    total_tax = round(group_total + whole_total, 2)
    if abs(sum(taxes.values()) - total_tax) > 1:
        warn(f"W{ward}-{prop_txt}: tax heads add up to {sum(taxes.values()):.0f} "
             f"but the 'एकूण' column says {total_tax:.0f}.")

    floor_alv = sum(f["alv"] for f in floors)
    if floors and abs(floor_alv - totals["alv"]) >= 0.5:
        warn(f"W{ward}-{prop_txt}: floors add up to ALV {floor_alv:.2f} but the totals row says "
             f"{totals['alv']:.2f} (totals row missing or belongs to another property?).")
        report.setdefault("alvMismatch", []).append(f"W{ward}-{prop_txt}")

    built = [f for f in floors if not f["openLand"]]
    categories = list(dict.fromkeys(f["category"] for f in floors if f["category"]))
    uses = Counter(f["use"] for f in built if f["use"]) or Counter(f["use"] for f in floors if f["use"])
    zone = text(header[C["zone"]]).translate(DEVANAGARI_DIGITS)
    plot_sqft = num(header[C["plotArea"]])

    if deleted:
        status = "Deleted"
    elif total_tax > 0:
        status = "Assessed"
    elif floors and not any(f["taxable"] for f in floors):
        status = "Exempt"          # every floor marked N/T (temples, public land ...)
    else:
        status = "Unassessed"

    return {
        "wardNo": str(ward),
        "propertyNo": str(prop),
        "partitionNo": str(part) if part else "",
        "unitKey": f"{ward}-{prop}-{part}",
        "propIdentifier": f"W{ward}-{prop}" + (f"/{part}" if part else ""),
        "ownerID": owner_ids[0] if owner_ids else "",
        "ownerName": "" if deleted else owner,
        "occupantName": "" if text(header[C["occupant"]]) == "-" else text(header[C["occupant"]]),
        "coOwners": co_owners,
        "remarks": remarks + (["Property marked for deletion in the register"] if deleted and not remarks else []),
        "shopBuildingName": "" if is_blank(header[C["building"]]) else text(header[C["building"]]),
        "address": "" if is_blank(header[C["address"]]) else text(header[C["address"]]),
        "zone": re.sub(r"\D", "", zone),
        "oldWardNo": "" if is_blank(header[C["oldWard"]]) else text(header[C["oldWard"]]),
        "propertyNoOld": old_property_no(header[C["oldProp"]], ward, prop_txt),
        "oldPlotNo": "" if is_blank(header[C["oldPlot"]]) else text(header[C["oldPlot"]]),
        "oldTotalTax": num(header[C["oldTax"]]),
        "category": categories[0] if categories else "",
        "categories": categories,
        "primaryUse": uses.most_common(1)[0][0] if uses else "",
        "plotAreaSqFt": plot_sqft,
        "plotAreaSqMtr": round(plot_sqft / SQFT_PER_SQM, 2) if plot_sqft else 0.0,
        "builtUpAreaSqFt": round(sum(f["areaSqFt"] for f in built), 2),
        "builtUpAreaSqMtr": round(sum(f["areaSqM"] for f in built), 2),
        "floorsCount": len({f["floor"] for f in built}),
        "constructionYear": min((f["year"] for f in built if f["year"]), default=None),
        "floors": floors,
        "alv": round(totals["alv"], 2),
        "depreciation": round(totals["depreciation"], 2),
        "repairs": round(totals["repairs"], 2),
        "rv": round(totals["rv"], 2),
        "taxes": {k: round(v, 2) for k, v in taxes.items()},
        "wholePropertyCharges": round(whole_total, 2),
        "totalTax": total_tax,
        # Generic fields every portal module understands
        "assessedAmount": total_tax,
        "paidAmount": 0.0,          # the register has no payment columns
        "pendingAmount": total_tax,
        "status": status,
    }


def read_register():
    ws = openpyxl.load_workbook(EXCEL_PATH, read_only=True, data_only=True).worksheets[0]
    rows = ws.iter_rows(values_only=True)
    header = list(next(rows))
    for col, expected in EXPECTED_HEADERS.items():
        if text(header[col]) != expected:
            sys.exit(f"Register column {col} is '{text(header[col])}', expected '{expected}'. "
                     "The Excel layout changed - update C in scripts/build_data.py.")

    blocks, current = [], None
    for raw in rows:
        r = realign((list(raw) + [None] * NUM_COLS)[:NUM_COLS])
        if r[C["ward"]] is not None and text(r[C["ward"]]).isdigit():
            current = (r, [])
            blocks.append(current)
        elif current:
            current[1].append(r)

    records, seen = [], set()
    for head, body in blocks:
        rec = parse_block(head, body)
        if not rec:
            continue
        if rec["unitKey"] in seen:
            warn(f"Duplicate register entry {rec['propIdentifier']} (status {rec['status']}); keeping the first.")
            continue
        seen.add(rec["unitKey"])
        rec["propertyId"] = len(records) + 1   # stable sequential id in register order
        records.append(rec)

    dup_ids = [i for i, c in Counter(r["ownerID"] for r in records if r["ownerID"]).items() if c > 1]
    if dup_ids:
        warn(f"{len(dup_ids)} owner IDs appear on more than one property: {dup_ids[:10]}")
    print(f"  Register: {len(records)} units in {len({r['wardNo'] for r in records})} wards "
          f"({sum(r['status'] == 'Deleted' for r in records)} marked deleted).")
    return records


# ---------------------------------------------------------------------------
# 3. GIS layers: boundaries, reference layers and (when supplied) building footprints
# ---------------------------------------------------------------------------
def gis_feature(kind, geom, props):
    """GeoJSON feature from shapefile-style geometry (lon/lat). Esri polygon rings are grouped
    into Polygon / MultiPolygon: clockwise rings are outer rings, the others are their holes."""
    if kind == "point":
        geometry = {"type": "Point", "coordinates": geom}
    elif kind == "line":
        geometry = ({"type": "LineString", "coordinates": geom[0]} if len(geom) == 1
                    else {"type": "MultiLineString", "coordinates": geom})
    else:
        polygons = []
        for ring in geom:
            if geo.ring_area(ring) <= 0 or not polygons:       # clockwise (or first) ring: outer
                polygons.append([ring])
            else:
                host = next((p for p in polygons if geo.point_in_rings(ring[0], [p[0]])), polygons[-1])
                host.append(ring)
        geometry = ({"type": "Polygon", "coordinates": polygons[0]} if len(polygons) == 1
                    else {"type": "MultiPolygon", "coordinates": polygons})
    return {"type": "Feature", "geometry": geometry, "properties": props}


def prepare(kind, geom, zone, tolerance=SIMPLIFY_TOLERANCE_M, digits=6):
    """Simplify (in metres, while still projected) and convert to lon/lat."""
    if kind != "point" and zone:
        geom = [geo.simplify(part, tolerance) for part in geom]
    return geo.to_lonlat(geom, zone, digits)


KIND_OF = {"Point": "point", "LineString": "line", "Polygon": "polygon"}


def gdb_layer(gdb, layer, fields):
    """[(attributes, kind, lon/lat geometry)] of a File Geodatabase layer."""
    zone = geo.utm_zone(gdb.wkt(layer))
    out = []
    for row in gdb.read(layer):
        shape = row.get("SHAPE")
        if shape:
            kind = KIND_OF[shape["type"]]
            attrs = {f: row.get(f) for f in fields}
            out.append((attrs, kind, prepare(kind, shape["coordinates"], zone)))
    return out


def shapefile_layer(base, fields):
    zone = geo.utm_zone_from_prj(base + ".prj")
    out = []
    for attrs, shape in zip(geo.read_dbf(base + ".dbf"), geo.read_shp(base + ".shp")):
        if shape and not attrs["_deleted"]:
            kind, geom = shape
            out.append(({f: attrs.get(f, "") for f in fields}, kind, prepare(kind, geom, zone)))
    return out


def open_gdb():
    if not os.path.isdir(GDB_PATH):
        print(f"  GDB: '{os.path.relpath(GDB_PATH, BASE_DIR)}' not found - reference layers skipped.")
        return None
    gdb = FileGDB(GDB_PATH)
    print(f"  GDB: {len(gdb.layers())} layers in {os.path.relpath(GDB_PATH, BASE_DIR)}")
    for name in gdb.missing():
        warn(f"GDB layer '{name}' is described in the geodatabase but its table files are missing from the folder.")
        report.setdefault("gdbMissingLayers", []).append(name)
    return gdb


def read_boundary(gdb, key):
    """A boundary layer from shapefile_bnd/ (preferred) or the GDB; [] when neither has it."""
    shp_name, gdb_name, fields = BOUNDARY_SOURCES[key]
    base = os.path.join(BOUNDARY_DIR, shp_name)
    if os.path.exists(base + ".shp") and os.path.exists(base + ".dbf"):
        layer, source = shapefile_layer(base, fields), f"shapefile_bnd/{shp_name}.shp"
    elif gdb and gdb_name in gdb.layers():
        layer, source = gdb_layer(gdb, gdb_name, fields), f"GDB {gdb_name}"
    else:
        warn(f"No {key} boundary found (looked for shapefile_bnd/{shp_name}.shp and GDB layer {gdb_name}).")
        return []
    print(f"  {key}: {len(layer)} feature(s) from {source}")
    return [(a, g) for a, kind, g in layer if kind == "polygon"]


def read_reference_layers(gdb):
    """Reference (infrastructure / land) layers from the GDB, as GeoJSON collections with display metadata."""
    layers = {}
    for key, gdb_name, title, geometry_type, fields in REFERENCE_LAYERS:
        if not gdb or gdb_name not in gdb.layers():
            continue
        feats = [gis_feature(kind, g, {"OBJECTID": i + 1, **{f: text(a[f]) for f in fields}})
                 for i, (a, kind, g) in enumerate(gdb_layer(gdb, gdb_name, fields))]
        if feats:
            layers[key] = {"title": title, "geometryType": geometry_type, "fields": fields,
                           "type": "FeatureCollection", "features": feats}
            print(f"  layer {key}: {len(feats)} features")
    return layers


# -- building footprints -------------------------------------------------------
def parse_tag(raw):
    """'279,279/1' -> [(279, None), (279, 1)];  '562+563' -> two properties; '0' = untagged."""
    claims = []
    for tok in re.split(r"[,+.]|\bTO\b", raw.strip(), flags=re.I):
        tok = tok.strip()
        if not tok or tok.endswith("/"):
            continue
        m = re.fullmatch(r"(\d+)\s*(?:/\s*(\d+))?", tok)
        if not m:
            warn(f"Unreadable token '{tok}' in footprint tag '{raw}'.")
        elif int(m[1]):
            claims.append((int(m[1]), int(m[2]) if m[2] else None))
    return claims


WARD_PREFIXED_TAG = re.compile(r"^\s*W?\s*(\d+)\s*-\s*(\d+)(?:\s*[-/]\s*(\d+))?\s*$", re.I)


def read_footprints(gdb, ward_polygons, wards):
    """Footprint polygons with the register properties their tag names.

    Sources, first found wins:
      * GDB layer 'Built_up' (field Property_No) or a Built_up.shp next to the boundaries;
        the ward comes from a 'W-P' / 'W-P-N' tag, otherwise from the ward polygon holding the footprint;
      * the Shahapur-style per-ward shapefiles Karanja Tagged Data/WARD_n.shp (field newpropno).
    """
    shapes = []

    def add(ward, rings, tag):
        m = WARD_PREFIXED_TAG.match(tag)
        if m:
            ward = int(m[1])
            claims = [(int(m[2]), int(m[3]) if m[3] else None)]
        else:
            claims = parse_tag(tag)
        shapes.append({"ward": ward, "rings": rings, "tag": tag, "claims": claims})

    def ward_at(rings):
        pt = geo.polygon_label_point(rings)
        return next((w for w, polys in ward_polygons.items() if any(geo.point_in_rings(pt, p) for p in polys)), None)

    builtup_shp = os.path.join(BOUNDARY_DIR, "Built_up")
    source = None
    if gdb and "Built_up" in gdb.layers():
        source = [(a, g) for a, kind, g in gdb_layer(gdb, "Built_up", FOOTPRINT_TAG_FIELDS) if kind == "polygon"]
    elif os.path.exists(builtup_shp + ".shp"):
        source = [(a, g) for a, kind, g in shapefile_layer(builtup_shp, FOOTPRINT_TAG_FIELDS) if kind == "polygon"]
    if source is not None:
        for attrs, rings in source:
            tag = next((text(attrs[f]) for f in FOOTPRINT_TAG_FIELDS if text(attrs.get(f))), "")
            add(ward_at(rings), rings, tag)
    elif os.path.isdir(TAGGED_DIR):
        for w in map(int, wards):
            base = os.path.join(TAGGED_DIR, f"WARD_{w}")
            if os.path.exists(base + ".shp"):
                for attrs, kind, rings in shapefile_layer(base, FOOTPRINT_TAG_FIELDS):
                    if kind == "polygon":
                        add(w, rings, next((text(attrs[f]) for f in FOOTPRINT_TAG_FIELDS if text(attrs.get(f))), ""))
    if shapes:
        print(f"  Footprints: {len(shapes)} polygons read.")
    else:
        print("  Footprints: none supplied (GDB layer 'Built_up' is missing) - the map shows boundaries and reference layers.")
    return shapes


def link_footprints(shapes, records):
    """Attach each register unit to the footprint(s) whose tag names it."""
    by_prop = defaultdict(list)
    for r in records:
        by_prop[(int(r["wardNo"]), int(r["propertyNo"]))].append(r)
    claims = defaultdict(lambda: {"bare": set(), "parts": defaultdict(set)})
    for idx, s in enumerate(shapes):
        if s["ward"] is None:
            continue
        for prop, part in s["claims"]:
            c = claims[(s["ward"], prop)]
            (c["parts"][part] if part is not None else c["bare"]).add(idx)

    shape_units = defaultdict(list)
    for key, units in by_prop.items():
        c = claims.get(key)
        if not c:
            continue
        for u in units:
            part = int(u["partitionNo"] or 0)
            exact = c["parts"].get(part) if part else c["bare"]
            if exact:
                targets, link = exact, "tagged"
            elif not c["parts"]:
                targets, link = c["bare"], "tagged"
            else:  # partition missing from a (truncated) tag: nearest lower tagged partition
                lower = [p for p in sorted(c["parts"]) if p < part] or sorted(c["parts"])[:1]
                targets, link = c["parts"][lower[-1]], "inferred"
            u["linkType"] = link
            for idx in sorted(targets):
                shape_units[idx].append(u)
    return shape_units


# Unit fields copied onto each footprint so the map panel needs no second lookup
FOOTPRINT_UNIT_FIELDS = ["propertyId", "unitKey", "wardNo", "propertyNo", "partitionNo", "propIdentifier",
                         "ownerName", "totalTax", "status", "linkType"]


def build_buildings(shapes, records):
    shape_units = link_footprints(shapes, records)
    buildings = []
    for idx, s in enumerate(shapes):
        oid = idx + 1
        units = shape_units.get(idx, [])
        for u in units:
            u["buildingIds"].append(oid)
        label = geo.polygon_label_point(s["rings"])
        props = sorted({int(u["propertyNo"]) for u in units})
        buildings.append(gis_feature("polygon", s["rings"], {
            "OBJECTID": oid, "wardNo": str(s["ward"] or ""), "newPropNo": s["tag"],
            "propNo": ", ".join(map(str, props[:6])) + (" ..." if len(props) > 6 else "") if props else "Untagged",
            "unitsCount": len(units),
            "ownerName": units[0]["ownerName"] if units else "",
            "totalAssessed": round(sum(u["totalTax"] for u in units), 2),
            "centroid": [round(label[0], 7), round(label[1], 7)],
            "units": [{k: u.get(k, "") for k in FOOTPRINT_UNIT_FIELDS} for u in units],
        }))
    report["footprintsWithoutUnits"] = [{"ward": s["ward"], "tag": s["tag"]}
                                        for i, s in enumerate(shapes) if not shape_units.get(i)]
    report["footprintsWithoutWard"] = sum(s["ward"] is None for s in shapes)
    return buildings


# -- wards ---------------------------------------------------------------------
def ward_infrastructure(ward_polys, layers):
    """Per-ward counts of point assets (electric poles, streetlights, wells) and water bodies."""
    def ward_of(pt):
        return next((w for w, polys in ward_polys.items() if any(geo.point_in_rings(pt, p) for p in polys)), None)

    stats = {w: Counter() for w in ward_polys}
    for f in layers.get("electricPoles", {}).get("features", []):
        w = ward_of(f["geometry"]["coordinates"])
        if w:
            p = f["properties"]
            stats[w]["electricPoles"] += 1
            stats[w]["streetlights"] += p.get("Streetlight_Available") == "Y"
    for f in layers.get("wells", {}).get("features", []):
        w = ward_of(f["geometry"]["coordinates"])
        if w:
            stats[w]["wells"] += 1
            stats[w]["publicWells"] += f["properties"].get("Type") == "Public Well"
    for f in layers.get("waterbodies", {}).get("features", []):
        g = f["geometry"]
        outer = g["coordinates"][0] if g["type"] == "Polygon" else g["coordinates"][0][0]
        w = ward_of(geo.ring_centroid(outer))
        if w:
            stats[w]["waterbodies"] += 1
    for f in layers.get("openBuildings", {}).get("features", []):
        w = f["properties"]["wardNo"]                 # assigned when the layer was read
        if w in stats:
            stats[w]["buildings"] += 1
            stats[w]["buildingAreaSqM"] += f["properties"]["areaSqM"]
    for c in stats.values():
        if "buildingAreaSqM" in c:
            c["buildingAreaSqM"] = round(c["buildingAreaSqM"])
    return {w: dict(c) for w, c in stats.items()}


def parse_wkt_polygon(wkt):
    """'POLYGON((x y, ...), (...))' / 'MULTIPOLYGON(((...)), ...)' -> list of rings (lon/lat)."""
    return [[[float(v) for v in pt.split()] for pt in ring.split(",")]
            for ring in re.findall(r"\(([^()]+)\)", wkt)]


def read_open_buildings(dp_polys, ward_polys):
    """AI-detected footprints inside the development-plan limit, each tagged with its ward."""
    if not os.path.exists(OPEN_BUILDINGS_CSV):
        print("  Open buildings: open_buildings/karanja_open_buildings.csv not found - layer skipped.")
        return None
    import csv
    feats, low = [], 0
    with open(OPEN_BUILDINGS_CSV, encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            conf = float(row["confidence"])
            if conf < OPEN_BUILDINGS_MIN_CONFIDENCE:
                low += 1
                continue
            pt = [float(row["longitude"]), float(row["latitude"])]
            if dp_polys and not any(geo.point_in_rings(pt, rings) for rings in dp_polys):
                continue
            rings = [[[round(x, 7), round(y, 7)] for x, y in ring] for ring in parse_wkt_polygon(row["geometry"])]
            ward = next((w for w, polys in ward_polys.items() if any(geo.point_in_rings(pt, p) for p in polys)), "")
            # Google rings are counter-clockwise; reverse to the Esri convention used everywhere else
            rings = [r[::-1] if geo.ring_area(r) > 0 else r for r in rings]
            feats.append(gis_feature("polygon", rings, {
                "OBJECTID": len(feats) + 1, "wardNo": ward,
                "areaSqM": round(float(row["area_in_meters"]), 1), "confidence": round(conf, 3),
                "plusCode": row.get("full_plus_code", "")}))
    print(f"  Open buildings: {len(feats)} footprints in the development-plan area "
          f"({sum(1 for f in feats if f['properties']['wardNo'])} inside wards; {low} below confidence {OPEN_BUILDINGS_MIN_CONFIDENCE} skipped)")
    return {"title": "Building footprints (AI-detected)", "geometryType": "polygon",
            "fields": ["wardNo", "areaSqM", "confidence", "plusCode"], "credit": OPEN_BUILDINGS_CREDIT,
            "minConfidence": OPEN_BUILDINGS_MIN_CONFIDENCE, "type": "FeatureCollection", "features": feats}


def area_sq_km(attrs):
    """The boundary's 'Area' attribute (sq.km in the supplied data), or None."""
    try:
        return round(float(attrs.get("Area")), 3)
    except (TypeError, ValueError):
        return None


def rings_of(geometry):
    return geometry["coordinates"] if geometry["type"] == "Polygon" else [r for poly in geometry["coordinates"] for r in poly]


def infrastructure_summary(layers):
    """Town-wide counts / areas by type, for the dashboard."""
    def by_type(key, field="Type", area=False):
        out = defaultdict(lambda: {"count": 0, "areaSqM": 0.0})
        for f in layers.get(key, {}).get("features", []):
            t = out[f["properties"].get(field) or "Not recorded"]
            t["count"] += 1
            if area:
                t["areaSqM"] += geo.polygon_area_m2(rings_of(f["geometry"]))
        return {k: ({"count": v["count"], "areaSqM": round(v["areaSqM"])} if area else v["count"])
                for k, v in sorted(out.items(), key=lambda kv: -kv[1]["count"])}

    poles = layers.get("electricPoles", {}).get("features", [])
    return {
        "electricPoles": len(poles),
        "streetlights": sum(f["properties"].get("Streetlight_Available") == "Y" for f in poles),
        "poleTypes": by_type("electricPoles"),
        "lightTypes": by_type("electricPoles", "Type_of_Light"),
        "wells": by_type("wells"),
        "waterbodies": by_type("waterbodies", area=True),
        "roads": by_type("roads", area=True),
        "landUse": by_type("landUse", area=True),
        "openBuildings": {
            "count": len(layers.get("openBuildings", {}).get("features", [])),
            "areaSqM": round(sum(f["properties"]["areaSqM"] for f in layers.get("openBuildings", {}).get("features", []))),
            "credit": layers.get("openBuildings", {}).get("credit", ""),
        },
    }


def build_wards(boundaries, wards):
    """Ward polygons keyed by ward number (as in the register), from the 'Name' field."""
    polys = defaultdict(list)
    for attrs, rings in boundaries:
        w = text(attrs.get("Name")).translate(DEVANAGARI_DIGITS)
        m = re.search(r"\d+", w)
        if not m:
            warn(f"Ward boundary without a ward number in 'Name': {attrs}")
            continue
        polys[str(int(m[0]))].append(rings)
    extra = sorted(set(polys) - set(wards), key=int)
    missing = sorted(set(wards) - set(polys), key=int)
    if extra:
        warn(f"Ward boundaries with no register entries: {', '.join(extra)}")
    if missing:
        warn(f"Register wards with no boundary polygon: {', '.join(missing)}")
    return dict(polys)


# ---------------------------------------------------------------------------
# 4. Summary statistics (everything the dashboard / reports aggregate)
# ---------------------------------------------------------------------------
def summarise(records, buildings, wards, extent):
    active = [r for r in records if r["status"] != "Deleted"]

    def totals(units):
        return {
            "totalProperties": len(units),
            "totalTax": round(sum(u["totalTax"] for u in units), 2),
            "totalAlv": round(sum(u["alv"] for u in units), 2),
            "totalRv": round(sum(u["rv"] for u in units), 2),
            "assessedCount": sum(u["status"] == "Assessed" for u in units),
            "exemptCount": sum(u["status"] == "Exempt" for u in units),
            "unassessedCount": sum(u["status"] == "Unassessed" for u in units),
            "withPhoto": sum(bool(u["photos"]) for u in units),
            "withPlan": sum(bool(u["plans"]) for u in units),
            "onMap": sum(bool(u["buildingIds"]) for u in units),
            "builtUpAreaSqFt": round(sum(u["builtUpAreaSqFt"] for u in units), 2),
            "taxes": {k: round(sum(u["taxes"][k] for u in units), 2) for k in TAX_HEADS},
        }

    def count(values):
        return dict(Counter(v or "Not recorded" for v in values).most_common())

    floors = [f for r in active for f in r["floors"]]
    ward_totals = {w: totals([r for r in active if r["wardNo"] == w]) for w in wards}
    for w in wards:
        ward_totals[w]["deletedCount"] = sum(r["wardNo"] == w and r["status"] == "Deleted" for r in records)

    summary = {
        "council": "Karanja (Gh.)",
        "generatedAt": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
        "wards": wards,
        **totals(active),
        "registerEntries": len(records),
        "deletedCount": len(records) - len(active),
        "totalBuildings": len(buildings),
        "hasFootprints": bool(buildings),
        "wardTotals": ward_totals,
        "categoryCounts": count(r["category"] for r in active),
        "useCounts": count(r["primaryUse"] for r in active),
        "zoneCounts": count(("Zone " + r["zone"]) if r["zone"] else "" for r in active),
        "constructionAreaSqFt": {k: round(v, 2) for k, v in sorted(
            ((c, sum(f["areaSqFt"] for f in floors if f["construction"] == c)) for c in {f["construction"] for f in floors}),
            key=lambda kv: -kv[1])},
        "wardCategory": {w: count(r["category"] for r in active if r["wardNo"] == w) for w in wards},
        "center": DEFAULT_CENTER,
        "extent": extent,                          # [xmin, ymin, xmax, ymax] lon/lat, for the map's home view
    }
    return summary


# ---------------------------------------------------------------------------
# 5. Main
# ---------------------------------------------------------------------------
def _num_key(v):
    m = re.match(r"\d+", str(v))
    return (int(m.group()) if m else 10 ** 9, str(v))


def _centre(geom):
    ring = geom["coordinates"][0]
    return sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)


# Street-order sweep: bands of this height (about 40 m), north to south, alternating direction
SWEEP_BAND_DEG = 0.00036


def auto_link_buildings(open_buildings, records):
    """Approximate building -> property links, ward by ward.

    Neither the register nor the photos carry coordinates, so the only ordering available is
    the property number, which follows the survey route through the ward. The ward's buildings
    are put in street order (a serpentine sweep in ~40 m bands) and the active properties, in
    property-number order, are spread over them in proportion: with more properties than
    buildings a building gets several (houses in one structure); with fewer, some stay empty.
    These links are approximate; verified links (building_links.json) override them.
    """
    by_ward = defaultdict(list)
    for f in (open_buildings or {}).get("features", []):
        w = f["properties"].get("wardNo")
        if w:
            by_ward[str(w)].append((f["properties"]["plusCode"], _centre(f["geometry"])))
    props = defaultdict(set)
    for r in records:
        if r["status"] != "Deleted":
            props[str(r["wardNo"])].add(str(r["propertyNo"]))
    links = {}
    for w, blds in by_ward.items():
        plist = sorted(props.get(w, ()), key=_num_key)
        if not plist:
            continue
        top = max(c[1] for _code, c in blds)
        def order(item):
            lon, lat = item[1]
            band = int((top - lat) / SWEEP_BAND_DEG)
            return (band, lon if band % 2 == 0 else -lon)
        blds.sort(key=order)
        n_b, n_p = len(blds), len(plist)
        for i, prop in enumerate(plist):
            code = blds[min(n_b - 1, i * n_b // n_p)][0]
            links.setdefault(code, []).append(f"{w}-{prop}")
    return links


def read_building_links(open_buildings, records):
    """Approximate links for every ward, overridden by verified links from building_links.json."""
    links = auto_link_buildings(open_buildings, records)
    verified = []
    if os.path.exists(BUILDING_LINKS_JSON):
        with open(BUILDING_LINKS_JSON, encoding="utf-8") as f:
            raw = json.load(f)
        raw = raw.get("links", raw) if isinstance(raw, dict) else {}
        codes = {f["properties"]["plusCode"] for f in (open_buildings or {}).get("features", [])}
        properties = {f'{r["wardNo"]}-{r["propertyNo"]}' for r in records}
        dropped = []
        for code, keys in raw.items():
            keys = [str(k) for k in (keys if isinstance(keys, list) else [keys])]
            good = [k for k in keys if k in properties]
            dropped += [f"{code}: {k}" for k in keys if k not in properties]
            if code not in codes:
                dropped.append(f"{code}: footprint not in the open-buildings layer")
                continue
            if not good:
                continue
            # A verified property leaves its approximate building
            for other in list(links):
                links[other] = [k for k in links[other] if k not in good]
                if not links[other]:
                    del links[other]
            links[code] = sorted(set(good), key=lambda k: [_num_key(x) for x in k.split("-")])
            verified.append(code)
        if dropped:
            warn(f"building_links.json: {len(dropped)} link(s) dropped (see linkReport.buildingLinksDropped)")
        report["buildingLinksDropped"] = dropped
    n_props = len({k for v in links.values() for k in v})
    print(f"  Building links: {len(links)} buildings matched to {n_props} properties "
          f"({len(verified)} verified, the rest approximate by property-number order)")
    return {"links": links, "verified": sorted(verified),
            "method": "Approximate: properties in property-number order spread over the ward's "
                      "buildings in street order. Verified links come from open_buildings/building_links.json."}


def write_js(js_name, var, obj, json_name):
    """<name>.js is loaded by app.html; the matching .json / .geojson is for other tools."""
    payload = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUTPUT_DIR, json_name), "w", encoding="utf-8") as f:
        f.write(payload)
    with open(os.path.join(OUTPUT_DIR, js_name), "w", encoding="utf-8") as f:
        f.write("// Autogenerated by scripts/build_data.py - do not edit by hand\n")
        f.write(f"window.{var} = {payload};\n")


def main():
    print("[Karanja Data Builder] Indexing media...")
    photos, plans = index_photos(), index_plans()

    print("[Karanja Data Builder] Reading register...")
    records = read_register()
    wards = sorted({r["wardNo"] for r in records}, key=int)
    for r in records:
        key = tuple(int(x) for x in r["unitKey"].split("-"))
        r["photos"] = photos.get(key, [])
        r["plans"] = plans.get(key, [])
        r["buildingIds"], r["linkType"] = [], ""

    print("[Karanja Data Builder] Reading GIS layers...")
    gdb = open_gdb()
    council = read_boundary(gdb, "council")
    dp_limit = read_boundary(gdb, "dpLimit")
    ward_polys = build_wards(read_boundary(gdb, "wards"), wards)
    layers = read_reference_layers(gdb)
    if dp_limit:
        layers = {"dpLimit": {"title": "Development plan limit", "geometryType": "polygon", "fields": ["areaSqKm"],
                              "type": "FeatureCollection",
                              "features": [gis_feature("polygon", g, {"OBJECTID": i + 1, "areaSqKm": area_sq_km(a)})
                                           for i, (a, g) in enumerate(dp_limit)]},
                  **layers}
    buildings = build_buildings(read_footprints(gdb, ward_polys, wards), records)
    open_buildings = read_open_buildings([g for _a, g in dp_limit], ward_polys)
    if open_buildings:
        layers["openBuildings"] = open_buildings

    keys = {tuple(int(x) for x in r["unitKey"].split("-")) for r in records}
    report["photosWithoutUnit"] = sorted(f for k, fs in photos.items() if k not in keys for f in fs)
    report["plansWithoutUnit"] = sorted(f for k, fs in plans.items() if k not in keys for f in fs)
    active = [r for r in records if r["status"] != "Deleted"]
    report["activeUnitsWithoutPhoto"] = sum(not r["photos"] for r in active)
    report["activeUnitsWithoutPlan"] = sum(not r["plans"] for r in active)
    report["propertiesWithoutOwnerName"] = [r["propIdentifier"] for r in active if not r["ownerName"]]

    # Map extent: council boundary, else wards, else footprints
    outline = ([p for _a, g in council for ring in g for p in ring]
               or [p for polys in ward_polys.values() for rings in polys for ring in rings for p in ring]
               or [b["properties"]["centroid"] for b in buildings])
    summary = summarise(records, buildings, wards, geo.extent(outline) if outline else None)

    # Ward polygons carry the register figures and infrastructure counts, so the map needs no join
    infra = ward_infrastructure(ward_polys, layers)
    ward_features = []
    for w in sorted(ward_polys, key=int):
        rings = [ring for rings in ward_polys[w] for ring in rings]
        t = summary["wardTotals"].get(w, {})
        area_m2 = geo.polygon_area_m2(rings)
        label = geo.polygon_label_point(rings)
        ward_features.append(gis_feature("polygon", rings, {
            "OBJECTID": int(w), "Ward_No": w, "Ward_Name": f"Ward {w}",
            "areaHa": round(area_m2 / 10000, 2),
            "labelPoint": [round(label[0], 6), round(label[1], 6)],
            "extent": geo.extent([p for ring in rings for p in ring]),
            "totalProperties": t.get("totalProperties", 0), "assessedCount": t.get("assessedCount", 0),
            "totalTax": t.get("totalTax", 0), "withPhoto": t.get("withPhoto", 0),
            **{k: infra.get(w, {}).get(k, 0) for k in ("electricPoles", "streetlights", "wells", "publicWells", "waterbodies", "buildings", "buildingAreaSqM")},
        }))
        if w in summary["wardTotals"]:
            summary["wardTotals"][w]["areaHa"] = ward_features[-1]["properties"]["areaHa"]
            summary["wardTotals"][w]["infrastructure"] = infra.get(w, {})
    summary["hasWardBoundaries"] = bool(ward_features)
    summary["infrastructure"] = infrastructure_summary(layers)
    summary["gdbMissingLayers"] = report.get("gdbMissingLayers", [])
    council_features = [gis_feature("polygon", g, {"OBJECTID": i + 1, "name": "Karanja (Gh.) Nagar Panchayat",
                                                   "areaSqKm": area_sq_km(a)})
                        for i, (a, g) in enumerate(council)]

    # Units photographed / drawn in the survey that the register sheet does not contain
    summary["surveyedNotInRegister"] = [
        {"unitKey": "-".join(map(str, k)), "wardNo": str(k[0]), "propertyNo": str(k[1]),
         "partitionNo": str(k[2]) if k[2] else "", "photos": photos.get(k, []), "plans": plans.get(k, [])}
        for k in sorted((set(photos) | set(plans)) - keys)]
    write_js("taxRecordsData.js", "TAX_RECORDS", records, "taxRecords.json")
    write_js("summaryStats.js", "SUMMARY_STATS", summary, "summaryStats.json")
    write_js("buildingsData.js", "BUILDINGS_DATA", {"type": "FeatureCollection", "features": buildings}, "buildings.geojson")
    write_js("wardsData.js", "WARDS_DATA", {"type": "FeatureCollection", "features": ward_features}, "wards.geojson")
    write_js("councilData.js", "COUNCIL_DATA", {"type": "FeatureCollection", "features": council_features}, "council.geojson")
    write_js("gisLayers.js", "GIS_LAYERS", layers, "gisLayers.json")
    building_links = read_building_links(layers.get("openBuildings"), records)
    write_js("buildingLinks.js", "BUILDING_LINKS", building_links, "buildingLinks.json")

    report["summary"] = {k: summary[k] for k in (
        "registerEntries", "totalProperties", "deletedCount", "assessedCount", "exemptCount",
        "unassessedCount", "totalTax", "withPhoto", "withPlan", "onMap", "totalBuildings")}
    report["summary"]["wardBoundaries"] = len(ward_features)
    report["summary"]["referenceLayers"] = {k: len(v["features"]) for k, v in layers.items()}
    with open(os.path.join(OUTPUT_DIR, "linkReport.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    print("\n[Karanja Data Builder] Done.")
    for k, v in report["summary"].items():
        print(f"  {k}: {v}")
    print(f"  photos without register unit: {len(report['photosWithoutUnit'])}")
    print(f"  plans without register unit:  {len(report['plansWithoutUnit'])}")
    print(f"  warnings: {len(report['warnings'])}  (see data/linkReport.json)")


if __name__ == "__main__":
    main()
