"""
Extract AI-detected building footprints for Karanja from Google Open Buildings v3.

Google publishes the footprints as one gzipped CSV per S2 level-4 cell; Karanja lies in cell
3bd (4.8 GB). This script streams that file once and keeps only the rows whose centre falls in
the bounding box of the development-plan limit (shapefile_bnd/outer_boundary.shp). Nothing large
is written to disk. It takes about 20 minutes on a 35 Mbit/s line.

    python scripts/fetch_open_buildings.py      ->  open_buildings/karanja_open_buildings.csv
    python scripts/build_data.py                    (adds the layer and the per-ward counts)

Licence: Google Open Buildings is CC BY 4.0 and ODbL; the portal shows the credit on the layer.
These footprints have no property numbers: they are placed by ward, not linked to register units.
The surveyed 'Built_up' layer (Property_No) remains the source for property-level linking.
"""
import os
import sys
import time
import urllib.request
import zlib

sys.path.insert(0, os.path.dirname(__file__))
import geo  # noqa: E402

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
TILE_URL = "https://storage.googleapis.com/open-buildings-data/v3/polygons_s2_level_4_gzip/3bd_buildings.csv.gz"
LIMIT_SHP = os.path.join(BASE_DIR, "shapefile_bnd", "outer_boundary")
OUT_PATH = os.path.join(BASE_DIR, "open_buildings", "karanja_open_buildings.csv")
MARGIN_DEG = 0.002   # ~200 m around the development-plan limit


def bounding_box():
    zone = geo.utm_zone_from_prj(LIMIT_SHP + ".prj")
    points = [geo.utm_to_latlon(x, y, zone) for shape in geo.read_shp(LIMIT_SHP + ".shp") if shape
              for part in shape[1] for x, y in part]
    xmin, ymin, xmax, ymax = geo.extent(points)
    return xmin - MARGIN_DEG, ymin - MARGIN_DEG, xmax + MARGIN_DEG, ymax + MARGIN_DEG


def main():
    xmin, ymin, xmax, ymax = bounding_box()
    print(f"Box: lon {xmin:.4f}..{xmax:.4f}, lat {ymin:.4f}..{ymax:.4f}")
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    tmp = OUT_PATH + ".part"
    request = urllib.request.Request(TILE_URL, headers={"User-Agent": "karanja-gis-portal/1.0"})
    decomp = zlib.decompressobj(16 + zlib.MAX_WBITS)
    buf, kept, rows, read, start = b"", 0, 0, 0, time.time()
    with urllib.request.urlopen(request, timeout=120) as resp, open(tmp, "wb") as out:
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            read += len(chunk)
            data = decomp.decompress(chunk)
            while decomp.unused_data:            # concatenated gzip members
                rest = decomp.unused_data
                decomp = zlib.decompressobj(16 + zlib.MAX_WBITS)
                data += decomp.decompress(rest)
            buf += data
            lines = buf.split(b"\n")
            buf = lines.pop()
            for line in lines:
                rows += 1
                if rows == 1:                    # header: latitude,longitude,area_in_meters,confidence,geometry,full_plus_code
                    out.write(line + b"\n")
                    continue
                c1 = line.find(b",")
                c2 = line.find(b",", c1 + 1)
                try:
                    lat, lon = float(line[:c1]), float(line[c1 + 1:c2])
                except ValueError:
                    continue
                if ymin <= lat <= ymax and xmin <= lon <= xmax:
                    out.write(line + b"\n")
                    kept += 1
            if read % (250 << 20) < (1 << 20):
                print(f"  {read / 1e6:,.0f} MB, {rows:,} rows scanned, {kept:,} kept, {time.time() - start:,.0f} s", flush=True)
    os.replace(tmp, OUT_PATH)
    print(f"Done: {kept:,} footprints -> {os.path.relpath(OUT_PATH, BASE_DIR)} ({time.time() - start:,.0f} s)")


if __name__ == "__main__":
    main()
