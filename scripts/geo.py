"""
Small, dependency-free geometry helpers for scripts/build_data.py:
reading shapefiles, UTM -> WGS84, simplification, and point-in-polygon.

Geometry is passed around in shapefile terms:
  points   [x, y]
  lines    [[pt, pt, ...], ...]   one list per part
  polygons [[pt, pt, ...], ...]   one list per ring (Esri order: outer rings clockwise)
"""
import math
import re
import struct

# Shapefile shape codes, including the Z / M variants (only XY is read)
SHP_POINT = {1, 11, 21}
SHP_LINE = {3, 13, 23}
SHP_POLYGON = {5, 15, 25}


# ---------------------------------------------------------------------------
# Coordinate systems
# ---------------------------------------------------------------------------
def utm_zone(wkt):
    """'...WGS_1984_UTM_Zone_44N...' -> 44; None for geographic (lon/lat) data."""
    m = re.search(r"UTM[_ ]Zone[_ ](\d+)", wkt or "", re.I)
    return int(m[1]) if m else None


def utm_zone_from_prj(prj_path):
    try:
        with open(prj_path, encoding="utf-8", errors="ignore") as f:
            return utm_zone(f.read())
    except OSError:
        return None


def utm_to_latlon(easting, northing, zone, digits=7):
    """WGS84 / UTM (northern hemisphere) -> [lon, lat]."""
    a, f, k0 = 6378137.0, 1 / 298.257223563, 0.9996
    e = math.sqrt(2 * f - f * f)
    e1sq = e * e / (1 - e * e)
    x, m = easting - 500000.0, northing / k0
    mu = m / (a * (1 - e * e / 4 - 3 * e ** 4 / 64 - 5 * e ** 6 / 256))
    e1 = (1 - math.sqrt(1 - e * e)) / (1 + math.sqrt(1 - e * e))
    fp = (mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * math.sin(2 * mu)
          + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * math.sin(4 * mu)
          + (151 * e1 ** 3 / 96) * math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * math.sin(8 * mu))
    c1, t1 = e1sq * math.cos(fp) ** 2, math.tan(fp) ** 2
    r1 = a * (1 - e * e) / math.pow(1 - e * e * math.sin(fp) ** 2, 1.5)
    n1 = a / math.sqrt(1 - e * e * math.sin(fp) ** 2)
    d = x / (n1 * k0)
    lat = fp - (n1 * math.tan(fp) / r1) * (
        d * d / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * e1sq) * d ** 4 / 24
        + (61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * e1sq - 3 * c1 * c1) * d ** 6 / 720)
    lon = math.radians((zone - 1) * 6 - 180 + 3) + (
        d - (1 + 2 * t1 + c1) * d ** 3 / 6
        + (5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * e1sq + 24 * t1 * t1) * d ** 5 / 120) / math.cos(fp)
    return [round(math.degrees(lon), digits), round(math.degrees(lat), digits)]


def to_lonlat(geom, zone, digits=7):
    """Convert a point / parts geometry from UTM `zone` to lon/lat (or just round it when zone is None)."""
    def conv(p):
        return utm_to_latlon(p[0], p[1], zone, digits) if zone else [round(p[0], digits), round(p[1], digits)]
    if geom and isinstance(geom[0], (int, float)):
        return conv(geom)
    return [[conv(p) for p in part] for part in geom]


# ---------------------------------------------------------------------------
# Shapefiles (.shp + .dbf)
# ---------------------------------------------------------------------------
def read_dbf(path):
    """Rows of a dBASE table as dicts of stripped strings; '_deleted' flags deleted rows."""
    with open(path, "rb") as f:
        head = f.read(32)
        num_recs, header_len, rec_len = struct.unpack("<IHH", head[4:12])
        fields = []
        while True:
            fld = f.read(32)
            if not fld or fld[0] == 0x0D:
                break
            fields.append((fld[:11].split(b"\x00")[0].decode("ascii", "ignore"), fld[16]))
        f.seek(header_len)
        out = []
        for _ in range(num_recs):
            raw = f.read(rec_len)
            if not raw or raw[0] == 0x1A:
                break
            row, pos = {"_deleted": raw[0:1] == b"*"}, 1
            for name, length in fields:
                row[name] = raw[pos:pos + length].decode("utf-8", "replace").strip()
                pos += length
            out.append(row)
        return out


def read_shp(path):
    """Shapes of a .shp in file units: ('point', [x, y]) / ('line' | 'polygon', parts) / None."""
    shapes = []
    with open(path, "rb") as f:
        f.seek(100)
        while True:
            hdr = f.read(8)
            if len(hdr) < 8:
                break
            rec = f.read(struct.unpack(">II", hdr)[1] * 2)
            code = struct.unpack("<I", rec[:4])[0]
            if code in SHP_POINT:
                shapes.append(("point", list(struct.unpack("<dd", rec[4:20]))))
            elif code in SHP_LINE | SHP_POLYGON:
                n_parts, n_points = struct.unpack("<II", rec[36:44])
                bounds = list(struct.unpack(f"<{n_parts}I", rec[44:44 + n_parts * 4])) + [n_points]
                off = 44 + n_parts * 4
                pts = [list(struct.unpack("<dd", rec[off + i * 16: off + (i + 1) * 16])) for i in range(n_points)]
                parts = [pts[bounds[i]:bounds[i + 1]] for i in range(n_parts)]
                shapes.append(("polygon" if code in SHP_POLYGON else "line", parts))
            else:
                shapes.append(None)                  # null shape or an unsupported type
    return shapes


# ---------------------------------------------------------------------------
# Geometry operations
# ---------------------------------------------------------------------------
def simplify(points, tolerance):
    """Douglas-Peucker on one ring / part (endpoints kept; closed rings stay closed)."""
    if tolerance <= 0 or len(points) < 4:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (x1, y1), (x2, y2) = points[first][:2], points[last][:2]
        dx, dy = x2 - x1, y2 - y1
        seg_len = math.hypot(dx, dy)
        best, best_i = 0.0, None
        for i in range(first + 1, last):
            px, py = points[i][0], points[i][1]
            dist = (abs(dy * px - dx * py + x2 * y1 - y2 * x1) / seg_len if seg_len
                    else math.hypot(px - x1, py - y1))
            if dist > best:
                best, best_i = dist, i
        if best_i is not None and best > tolerance:
            keep[best_i] = True
            stack.extend([(first, best_i), (best_i, last)])
    out = [p for p, k in zip(points, keep) if k]
    if points[0] == points[-1] and len(out) < 4:     # a ring needs 4 points: keep the original
        return points
    return out


def ring_area(ring):
    """Signed planar area (shoelace); negative for clockwise rings."""
    return sum(ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1] for i in range(len(ring) - 1)) / 2


def polygon_area_m2(rings):
    """Area in m² of lon/lat rings (outer rings clockwise, holes counter-clockwise), using a local
    equirectangular projection - accurate to well under 0.5 % at town scale."""
    lat0 = math.radians(sum(p[1] for ring in rings for p in ring) / sum(len(ring) for ring in rings))
    kx, ky = 111320.0 * math.cos(lat0), 110574.0
    return abs(sum(ring_area([[p[0] * kx, p[1] * ky] for p in ring]) for ring in rings))


def ring_centroid(ring):
    a = ring_area(ring)
    if not a:
        n = len(ring)
        return [sum(p[0] for p in ring) / n, sum(p[1] for p in ring) / n]
    cx = cy = 0.0
    for i in range(len(ring) - 1):
        f = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
        cx += (ring[i][0] + ring[i + 1][0]) * f
        cy += (ring[i][1] + ring[i + 1][1]) * f
    return [cx / (6 * a), cy / (6 * a)]


def polygon_label_point(rings):
    """Centroid of the largest ring: a stable label / linking point for a polygon."""
    return ring_centroid(max(rings, key=lambda r: abs(ring_area(r))))


def point_in_rings(pt, rings):
    """Even-odd test against every ring, so holes are respected."""
    x, y = pt[0], pt[1]
    inside = False
    for ring in rings:
        for i in range(len(ring) - 1):
            (x1, y1), (x2, y2) = ring[i][:2], ring[i + 1][:2]
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                inside = not inside
    return inside


def extent(points):
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return [min(xs), min(ys), max(xs), max(ys)]


def convex_hull(points):
    pts = sorted(set((round(p[0], 7), round(p[1], 7)) for p in points))
    if len(pts) <= 2:
        return [list(p) for p in pts]

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = lower[:-1] + upper[:-1]
    return [list(p) for p in hull + [hull[0]]]
