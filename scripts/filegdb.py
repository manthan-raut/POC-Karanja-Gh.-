"""
Minimal, dependency-free reader for Esri File Geodatabases (.gdb folders).

Reads what the portal needs: feature-class names, attribute fields and 2D
point / polyline / polygon geometry. True curves (circular arcs, Bezier
segments, full ellipses) are densified into vertices; Z / M values and raster fields are ignored. The binary layout follows the open specification at
https://github.com/rouault/dump_gdbtable/wiki/FGDB-Spec (the format GDAL's
OpenFileGDB driver reads).

    gdb = FileGDB("Karanja_Ghadge.gdb")
    gdb.layers()                       # {'Ward_Bnd': 'a0000000b', ...}
    for row in gdb.read("Ward_Bnd"):   # {'OBJECTID': 1, 'Name': '14', ..., 'SHAPE': {...}}
        ...

A geometry comes back as {"type": "Point" | "LineString" | "Polygon", "coordinates": ...}
in the layer's own coordinate system, using shapefile conventions: a polygon is a list of
rings and a polyline is a list of parts. Use FileGDB.wkt(name) to find out which CRS it is.
"""
import math
import os
import re
import struct

# Field type codes
INT16, INT32, FLOAT32, FLOAT64, STRING, DATETIME, OBJECTID, GEOMETRY, BINARY, RASTER, GUID, GLOBALID, XML, \
    INT64, DATEONLY, TIMEONLY, DATETIMEOFFSET = range(17)

# Base geometry types (shape-buffer codes & 0xff) -> point / line / polygon family
POINT_TYPES = {1, 9, 11, 21, 52}
LINE_TYPES = {3, 10, 13, 23, 50}
POLYGON_TYPES = {5, 19, 15, 25, 51}


class FileGDBError(Exception):
    pass


class _Cursor:
    """Little-endian reader over a bytes buffer."""

    def __init__(self, buf, pos=0):
        self.buf, self.pos = buf, pos

    def take(self, fmt):
        vals = struct.unpack_from("<" + fmt, self.buf, self.pos)
        self.pos += struct.calcsize("<" + fmt)
        return vals if len(vals) > 1 else vals[0]

    def raw(self, n):
        out = self.buf[self.pos:self.pos + n]
        self.pos += n
        return out

    def utf16(self, n_chars):
        return self.raw(n_chars * 2).decode("utf-16-le")

    def varuint(self):
        shift = result = 0
        while True:
            b = self.buf[self.pos]
            self.pos += 1
            result |= (b & 0x7F) << shift
            if not b & 0x80:
                return result
            shift += 7

    def varint(self):
        b = self.buf[self.pos]
        self.pos += 1
        result, negative, shift = b & 0x3F, b & 0x40, 6
        while b & 0x80:
            b = self.buf[self.pos]
            self.pos += 1
            result |= (b & 0x7F) << shift
            shift += 7
        return -result if negative else result


class FileGDB:
    def __init__(self, path):
        if not os.path.isdir(path):
            raise FileGDBError(f"Not a .gdb folder: {path}")
        self.path = path
        self._catalogue = None

    # -- catalogue -----------------------------------------------------------
    def catalogued(self):
        """{table name: file stem} for every user table in the system catalogue (table 1),
        including tables whose files are missing from the folder."""
        if self._catalogue is None:
            self._catalogue = {row["Name"]: f"a{oid:08x}"
                               for oid, row in self._read_table("a00000001", with_geometry=False)
                               if row.get("Name") and not row["Name"].startswith("GDB_")}
        return dict(self._catalogue)

    def layers(self):
        """{table name: file stem} for the tables whose files are present."""
        return {name: stem for name, stem in self.catalogued().items()
                if os.path.exists(self._file(stem, "gdbtable")) and os.path.exists(self._file(stem, "gdbtablx"))}

    def missing(self):
        """Feature classes described in the item catalogue (GDB_Items) whose table files are absent,
        e.g. a layer left out when the .gdb folder was copied."""
        items = self._file("a00000004", "gdbtable")
        if not os.path.exists(items):
            return []
        with open(items, "rb") as f:
            text = f.read().decode("utf-8", "ignore")
        named = re.findall(r"<Name>([^<]+)</Name><ChildrenExpanded>[^<]*</ChildrenExpanded>"
                           r"<DatasetType>esriDTFeatureClass</DatasetType>", text)
        return sorted(set(named) - set(self.layers()))

    def read(self, layer):
        """Yield one dict per live row of `layer`, including OBJECTID and SHAPE (or None)."""
        stem = self.layers().get(layer)
        if not stem:
            raise FileGDBError(f"Layer '{layer}' not found (or its table file is missing) in {self.path}")
        return (row for _oid, row in self._read_table(stem, with_geometry=True))

    def wkt(self, layer):
        stem = self.layers().get(layer)
        return self._schema(stem)["wkt"] if stem else None

    def fields(self, layer):
        return [f["name"] for f in self._schema(self.layers()[layer])["fields"]]

    # -- internals -------------------------------------------------------------
    def _file(self, stem, ext):
        return os.path.join(self.path, f"{stem}.{ext}")

    def _schema(self, stem):
        with open(self._file(stem, "gdbtable"), "rb") as f:
            buf = f.read()
        return self._parse_fields(buf)

    def _parse_fields(self, buf):
        cur = _Cursor(buf)
        cur.pos = 32
        cur.pos = cur.take("q")                     # offset of the field descriptors
        cur.take("i")                               # header size
        version = cur.take("i")                     # 3 = 9.x, 4 = 10.x
        flags = cur.take("I")
        n_fields = cur.take("h")
        schema = {"version": version, "geomType": flags & 0xFF, "fields": [], "wkt": None}
        for _ in range(n_fields):
            name = cur.utf16(cur.take("B"))
            cur.utf16(cur.take("B"))                # alias
            ftype = cur.take("B")
            nullable = True
            fld = {"name": name, "type": ftype}
            if ftype == OBJECTID:
                cur.raw(2)
                nullable = False
            elif ftype == GEOMETRY:
                cur.raw(1)
                nullable = bool(cur.take("B") & 1)
                schema["wkt"] = cur.raw(cur.take("H")).decode("utf-16-le")
                gflags = cur.take("B")
                has_m, has_z = bool(gflags & 2), bool(gflags & 4)
                fld["xOrigin"], fld["yOrigin"], fld["xyScale"] = cur.take("ddd")
                if has_m:
                    cur.take("dd")
                if has_z:
                    cur.take("dd")
                cur.take("d")                       # xy tolerance
                if has_m:
                    cur.take("d")
                if has_z:
                    cur.take("d")
                cur.take("dddd")                    # extent
                if version == 4:                     # 10.x: optional z/m extents, then spatial-index grid sizes
                    while True:
                        marker = cur.take("B")
                        if marker == 0:              # no grid sizes follow ... unless an extent pair precedes
                            n_grid = cur.take("I")
                            cur.raw(8 * n_grid)
                            break
                        if marker == 1:
                            n_grid = cur.take("I")
                            cur.raw(8 * n_grid)
                            break
                        cur.pos -= 1                 # z / m extent pairs precede the grid sizes
                        cur.take("dd")
            elif ftype in (STRING, XML):
                cur.take("I")
                nullable = bool(cur.take("B") & 1)
                cur.raw(cur.varuint())              # default value
            elif ftype in (BINARY, GUID, GLOBALID):
                cur.raw(1)
                nullable = bool(cur.take("B") & 1)
            elif ftype == RASTER:
                raise FileGDBError(f"Raster field '{name}' is not supported")
            else:                                   # fixed-width numbers and dates
                cur.raw(1)
                nullable = bool(cur.take("B") & 1)
                cur.raw(cur.take("B"))              # default value
            fld["nullable"] = nullable
            schema["fields"].append(fld)
        return schema

    def _row_offsets(self, stem):
        """[(objectid, offset)] for live rows, from the .gdbtablx index."""
        with open(self._file(stem, "gdbtablx"), "rb") as f:
            buf = f.read()
        n_blocks, _n_rows, width = struct.unpack_from("<iii", buf, 4)
        n_slots = n_blocks * 1024
        body = 16
        # Sparse indexes keep a bitmap of the 1024-row blocks that are present
        trailer = body + n_slots * width
        present = list(range(n_blocks))
        if len(buf) >= trailer + 16:
            n_words, n_total_blocks = struct.unpack_from("<ii", buf, trailer)
            if n_words:
                bits = buf[trailer + 16: trailer + 16 + n_words * 4]
                present = [i for i in range(n_total_blocks) if bits[i >> 3] >> (i & 7) & 1]
        out = []
        for block_idx, block in enumerate(present):
            for i in range(1024):
                slot = block_idx * 1024 + i
                pos = body + slot * width
                offset = int.from_bytes(buf[pos:pos + width], "little")
                if offset:
                    out.append((block * 1024 + i + 1, offset))
        return out

    def _read_table(self, stem, with_geometry):
        with open(self._file(stem, "gdbtable"), "rb") as f:
            buf = f.read()
        schema = self._parse_fields(buf)
        fields = schema["fields"]
        n_nullable = sum(f["nullable"] for f in fields)
        null_bytes = (n_nullable + 7) // 8
        for oid, offset in self._row_offsets(stem):
            size = struct.unpack_from("<i", buf, offset)[0]
            if size <= 0:
                continue
            cur = _Cursor(buf, offset + 4)
            nulls = cur.raw(null_bytes)
            row, nidx = {}, 0
            for fld in fields:
                if fld["type"] == OBJECTID:
                    row[fld["name"]] = oid
                    continue
                if fld["nullable"]:
                    is_null = nulls[nidx >> 3] >> (nidx & 7) & 1
                    nidx += 1
                    if is_null:
                        row[fld["name"]] = None
                        continue
                row[fld["name"]] = self._value(cur, fld, with_geometry)
            yield oid, row

    def _value(self, cur, fld, with_geometry):
        t = fld["type"]
        if t == INT16:
            return cur.take("h")
        if t == INT32:
            return cur.take("i")
        if t == FLOAT32:
            return cur.take("f")
        if t in (FLOAT64, DATETIME, DATEONLY, TIMEONLY):
            return cur.take("d")
        if t == INT64:
            return cur.take("q")
        if t == DATETIMEOFFSET:
            v = cur.take("d")
            cur.raw(2)
            return v
        if t in (STRING, XML):
            return cur.raw(cur.varuint()).decode("utf-8", "replace")
        if t in (GUID, GLOBALID):
            return cur.raw(16).hex()
        if t == BINARY:
            return cur.raw(cur.varuint())
        if t == GEOMETRY:
            blob = cur.raw(cur.varuint())
            return _decode_shape(blob, fld) if with_geometry else None
        raise FileGDBError(f"Unsupported field type {t}")


def _decode_shape(blob, fld):
    if not blob:
        return None
    cur = _Cursor(blob)
    gtype = cur.varuint()
    base = gtype & 0xFF
    ox, oy, scale = fld["xOrigin"], fld["yOrigin"], fld["xyScale"]

    if base in POINT_TYPES:
        vx = cur.varuint()
        if vx == 0:
            return None                              # empty point
        return {"type": "Point", "coordinates": [(vx - 1) / scale + ox, (cur.varuint() - 1) / scale + oy]}

    if base not in LINE_TYPES | POLYGON_TYPES:
        return None                                  # multipoint / multipatch: not needed by the portal
    n_points = cur.varuint()
    if n_points == 0:
        return None
    n_parts = cur.varuint()
    has_curves = bool(gtype & 0x20000000)
    n_curves = cur.varuint() if has_curves else 0
    for _ in range(4):                               # bounding box
        cur.varuint()
    counts = [cur.varuint() for _ in range(n_parts - 1)]
    counts.append(n_points - sum(counts))
    x = y = 0
    vertices = []
    for _ in range(n_points):
        x += cur.varint()
        y += cur.varint()
        vertices.append([x / scale + ox, y / scale + oy])

    # Curve descriptors follow the vertices (after Z / M arrays, which 2D layers do not have)
    curves = {}
    if n_curves and not gtype & 0xC0000000:
        for _ in range(n_curves):
            start = cur.varuint()
            seg_type = cur.varuint()
            if seg_type == 1:                        # circular arc
                curves[start] = ("arc", cur.take("dd"), cur.take("i"))
            elif seg_type == 4:                      # cubic Bezier: two control points
                curves[start] = ("bezier", cur.take("dddd"), 0)
            elif seg_type == 5:                      # elliptic arc: centre, rotation, semi-major, ratio, flags
                curves[start] = ("ellipse", cur.take("ddddd"), cur.take("i"))
            else:
                break                                # unknown segment type: keep straight chords

    parts, first = [], 0
    for n in counts:
        pts = []
        for i in range(first, first + n):
            pts.append(vertices[i])
            if i in curves and i + 1 < first + n:
                pts.extend(_densify(vertices[i], vertices[i + 1], *curves[i]))
        parts.append(pts)
        first += n
    return {"type": "Polygon" if base in POLYGON_TYPES else "LineString", "coordinates": parts}


ARC_CCW, ARC_MINOR, ARC_LINE, ARC_POINT, ARC_INTERIOR_POINT = 0x08, 0x10, 0x20, 0x40, 0x80


def _densify(p0, p1, kind, values, bits, steps=16):
    """Intermediate points (excluding both ends) of a curved segment from p0 to p1."""
    if kind == "bezier":
        c1, c2 = values[:2], values[2:]
        out = []
        for k in range(1, steps):
            t = k / steps
            a, b, c, d = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3
            out.append([a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0],
                        a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1]])
        return out

    if kind == "ellipse":
        if p0 != p1:                                  # partial elliptic arc: kept as a chord
            return []
        (cx, cy, rotation, semi_major, ratio), n = values, 64   # full ellipse
        cos_r, sin_r = math.cos(rotation), math.sin(rotation)
        a, b = semi_major, semi_major * ratio
        # start at the parameter angle of p0 so the ring stays closed on p0
        dx, dy = p0[0] - cx, p0[1] - cy
        t0 = math.atan2((-dx * sin_r + dy * cos_r) / b, (dx * cos_r + dy * sin_r) / a)
        out = []
        for k in range(1, n):
            t = t0 + 2 * math.pi * k / n
            ex, ey = a * math.cos(t), b * math.sin(t)
            out.append([cx + ex * cos_r - ey * sin_r, cy + ex * sin_r + ey * cos_r])
        return out

    if bits & (ARC_LINE | ARC_POINT):
        return []
    if p0 == p1:                                      # full circle (e.g. a round pond)
        center = ([(p0[0] + values[0]) / 2, (p0[1] + values[1]) / 2]   # values = opposite point
                  if bits & ARC_INTERIOR_POINT else values)
        a0 = math.atan2(p0[1] - center[1], p0[0] - center[0])
        sweep = 2 * math.pi if bits & ARC_CCW else -2 * math.pi
    elif bits & ARC_INTERIOR_POINT:                   # values = a point on the arc
        center = _circle_center(p0, values, p1)
        if center is None:
            return []
        a0, am, a1 = (math.atan2(p[1] - center[1], p[0] - center[0]) for p in (p0, values, p1))
        sweep = (a1 - a0) % (2 * math.pi)            # counter-clockwise sweep from p0 to p1
        if (am - a0) % (2 * math.pi) > sweep:         # interior point not on that sweep: go clockwise
            sweep -= 2 * math.pi
    else:                                             # values = the centre; flags give direction / size
        center = values
        a0 = math.atan2(p0[1] - center[1], p0[0] - center[0])
        a1 = math.atan2(p1[1] - center[1], p1[0] - center[0])
        sweep = (a1 - a0) % (2 * math.pi)
        if not bits & ARC_CCW:
            sweep -= 2 * math.pi
        if bool(bits & ARC_MINOR) != (abs(sweep) <= math.pi):
            sweep = sweep - 2 * math.pi if sweep > 0 else sweep + 2 * math.pi
    radius = math.hypot(p0[0] - center[0], p0[1] - center[1])
    n = max(2, min(64, int(abs(sweep) / (math.pi / 32)) + 1))
    return [[center[0] + radius * math.cos(a0 + sweep * k / n),
             center[1] + radius * math.sin(a0 + sweep * k / n)] for k in range(1, n)]


def _circle_center(a, b, c):
    d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
    if abs(d) < 1e-12:
        return None
    sa, sb, sc = a[0] ** 2 + a[1] ** 2, b[0] ** 2 + b[1] ** 2, c[0] ** 2 + c[1] ** 2
    return [(sa * (b[1] - c[1]) + sb * (c[1] - a[1]) + sc * (a[1] - b[1])) / d,
            (sa * (c[0] - b[0]) + sb * (a[0] - c[0]) + sc * (b[0] - a[0])) / d]
