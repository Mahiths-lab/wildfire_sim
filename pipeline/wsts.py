"""WildfireSpreadTS (Gerard, Zhao & Sullivan 2023, Zenodo 8006177, CC BY 4.0).

The archive is one 48.4 GB ZIP. We never download it whole. HTTP range reads give:
  index    -> ZIP central directory (all 14,218 members, ~1.6 MB transferred)
  locate   -> first ~64 KB of one daily GeoTIFF per fire, inflated just far
              enough to read the GeoTIFF header: CRS, origin, pixel size, band
              names. Footprints let us choose California fires.
  extract  -> complete daily GeoTIFFs for selected fires, CRC-checked.

Usage:
  python -m pipeline.wsts index
  python -m pipeline.wsts locate
  python -m pipeline.wsts extract --fires fire_24461899 fire_24462610
"""
from __future__ import annotations

import argparse
import io
import json
import struct
import zipfile
import zlib
import xml.etree.ElementTree as ET
from collections import defaultdict

from .common import DATA, fetch_range, sha256_bytes, utcnow, write_json

URL = "https://zenodo.org/api/records/8006177/files/WildfireSpreadTS.zip/content"
ARCHIVE_MD5 = "dc1a04e63ccc70037b277d585b8fe761"  # published on the Zenodo record
OUT = DATA / "wsts"
INDEX = OUT / "index.json"
LOCATIONS = OUT / "fire_locations.json"

# California bounding box (WGS84) used only for candidate screening.
CA_BOX = (-124.5, 32.5, -114.1, 42.0)
# Simplified California outline (WGS84, ~10–30 km vertex accuracy). An event is
# Californian when the centre of its WildfireSpreadTS window is inside it.
# Events near the Nevada/Oregon border may be misassigned; this is a
# selection heuristic, not a jurisdictional boundary.
CA_OUTLINE = [(-124.4, 42.0), (-120.0, 42.0), (-120.0, 39.0), (-114.63, 35.0), (-114.6, 32.72),
              (-117.12, 32.53), (-118.6, 33.8), (-120.6, 34.4), (-121.9, 36.3), (-122.5, 37.5),
              (-123.8, 39.5), (-124.4, 40.3)]
CALIFORNIA = OUT / "california_events.json"


class _Remote(io.RawIOBase):
    def __init__(self):
        import urllib.request
        with urllib.request.urlopen(urllib.request.Request(URL, headers={"Range": "bytes=0-0", "User-Agent": "WildfireSim-research-pipeline/1.0"}), timeout=60) as r:
            self.size = int(r.headers["Content-Range"].split("/")[-1])
        self.at = 0

    def seek(self, o, w=0):
        self.at = o if w == 0 else self.at + o if w == 1 else self.size + o
        return self.at

    def tell(self):
        return self.at

    def seekable(self):
        return True

    def readable(self):
        return True

    def read(self, n=-1):
        if n < 0:
            n = self.size - self.at
        n = min(n, self.size - self.at)
        if n <= 0:
            return b""
        if n > 8_000_000:
            raise ValueError("refusing unbounded read from 48 GB archive")
        d = fetch_range(URL, self.at, self.at + n - 1, label="wsts-central-directory")
        self.at += len(d)
        return d


def build_index():
    z = zipfile.ZipFile(_Remote())
    rows = [{"name": i.filename, "offset": i.header_offset, "csize": i.compress_size,
             "size": i.file_size, "method": i.compress_type, "crc": i.CRC}
            for i in z.infolist() if i.filename.endswith(".tif")]
    fires = defaultdict(list)
    for r in rows:
        year, fire, day = r["name"].split("/")
        fires[f"{year}/{fire}"].append(day[:-4])
    write_json(INDEX, {"source": URL, "archiveMd5": ARCHIVE_MD5, "builtAt": utcnow(),
                       "members": rows, "fires": {k: sorted(v) for k, v in fires.items()}})
    print(f"{len(rows)} daily rasters in {len(fires)} fire folders")


def _local_member(row, nbytes, cache=True):
    """Fetch the local header plus up to nbytes of compressed data."""
    head = fetch_range(URL, row["offset"], row["offset"] + 29, label="wsts-local-header")
    if head[:4] != b"PK\x03\x04":
        raise ValueError("bad local header")
    n, m = struct.unpack("<HH", head[26:30])
    start = row["offset"] + 30 + n + m
    end = start + min(nbytes, row["csize"]) - 1
    return fetch_range(URL, start, end, label=f"wsts:{row['name']}", cache=cache)


def _tiff_header(raw: bytes) -> dict:
    if raw[:4] != b"II*\x00":
        raise ValueError("expected little-endian classic TIFF")
    o = struct.unpack_from("<I", raw, 4)[0]
    tags = {}
    for i in range(struct.unpack_from("<H", raw, o)[0]):
        tag, typ, cnt, val = struct.unpack_from("<HHII", raw, o + 2 + 12 * i)
        tags[tag] = (typ, cnt, val)

    def doubles(tag):
        _, c, v = tags[tag]
        return list(struct.unpack_from(f"<{c}d", raw, v))

    def shorts(tag):
        _, c, v = tags[tag]
        return list(struct.unpack_from(f"<{c}H", raw, v)) if c > 2 else [v & 0xFFFF, v >> 16][:c]

    width, height = tags[256][2], tags[257][2]
    scale, tie = doubles(33550), doubles(33922)
    geokeys = shorts(34735)
    epsg = None
    for k in range(4, len(geokeys), 4):
        if geokeys[k] in (3072, 2048) and geokeys[k + 1] == 0:
            epsg = geokeys[k + 3]
            if geokeys[k] == 3072:
                break
    names = {}
    if 42112 in tags:
        _, c, v = tags[42112]
        xml = raw[v:v + c].rstrip(b"\x00").decode("utf8", "replace")
        for item in ET.fromstring(xml):
            if item.attrib.get("role") == "description":
                names[int(item.attrib["sample"])] = item.text
    x0, y0 = tie[3], tie[4]
    return {"width": width, "height": height, "epsg": epsg, "pixel": [scale[0], scale[1]],
            "bounds": [x0, y0 - height * scale[1], x0 + width * scale[0], y0],
            "bands": [names.get(i) for i in range(tags[277][2])]}


def locate():
    from pyproj import Transformer

    idx = json.loads(INDEX.read_text(encoding="utf8"))
    by_name = {r["name"]: r for r in idx["members"]}
    out = {}
    for key, days in idx["fires"].items():
        row = by_name[f"{key}/{days[0]}.tif"]
        comp = _local_member(row, 65536)
        raw = zlib.decompressobj(-15).decompress(comp) if row["method"] == 8 else comp
        h = _tiff_header(raw)
        t = Transformer.from_crs(h["epsg"], 4326, always_xy=True)
        cx, cy = (h["bounds"][0] + h["bounds"][2]) / 2, (h["bounds"][1] + h["bounds"][3]) / 2
        lon, lat = t.transform(cx, cy)
        w, s, e, n = t.transform_bounds(*h["bounds"])
        out[key] = {**h, "center": [lon, lat], "bboxWgs84": [w, s, e, n],
                    "days": days, "nDays": len(days),
                    "inCalifornia": CA_BOX[0] <= lon <= CA_BOX[2] and CA_BOX[1] <= lat <= CA_BOX[3]}
    write_json(LOCATIONS, out)
    ca = [k for k, v in out.items() if v["inCalifornia"]]
    print(f"located {len(out)} fires; {len(ca)} with centres inside the California box")


def select_california():
    from shapely.geometry import Point, Polygon

    poly = Polygon(CA_OUTLINE)
    loc = json.loads(LOCATIONS.read_text(encoding="utf8"))
    ca = sorted(k for k, v in loc.items() if poly.contains(Point(*v["center"])))
    write_json(CALIFORNIA, ca)
    print(f"{len(ca)} California events, {sum(loc[k]['nDays'] for k in ca)} daily rasters")


def extract(fires):
    idx = json.loads(INDEX.read_text(encoding="utf8"))
    rows = [r for r in idx["members"] if any(f"/{f}/" in r["name"] for f in fires)]
    if not rows:
        raise SystemExit("no members matched")
    from concurrent.futures import ThreadPoolExecutor

    def one(r):
        dest = OUT / "raw" / r["name"]
        if dest.exists() and zlib.crc32(dest.read_bytes()) == r["crc"]:
            data = dest.read_bytes()
        else:
            comp = _local_member(r, r["csize"], cache=False)
            data = zlib.decompress(comp, -15) if r["method"] == 8 else comp
            if zlib.crc32(data) != r["crc"] or len(data) != r["size"]:
                raise ValueError(f"CRC/size mismatch for {r['name']}")
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp = dest.with_suffix(".part")
            tmp.write_bytes(data)
            tmp.replace(dest)
            print("ok", r["name"], flush=True)
        return {"member": r["name"], "bytes": len(data), "crc32": r["crc"], "sha256": sha256_bytes(data)}

    # Ten concurrent range streams; Zenodo gives ~0.4 MB/s per stream.
    failures = []

    def safe(r):
        try:
            return one(r)
        except Exception as e:  # keep going; failed members are listed and retried on rerun
            failures.append({"member": r["name"], "error": f"{type(e).__name__}: {e}"})
            print("FAILED", r["name"], e, flush=True)
            return None

    with ThreadPoolExecutor(max_workers=10) as pool:
        new = [m for m in pool.map(safe, sorted(rows, key=lambda r: r["name"])) if m]
    path = OUT / "extract_manifest.json"
    old = json.loads(path.read_text(encoding="utf8"))["files"] if path.exists() else []
    merged = {m["member"]: m for m in old + new}
    write_json(path, {"source": URL, "updatedAt": utcnow(), "files": sorted(merged.values(), key=lambda m: m["member"]),
                      "lastRunFailures": failures})
    print(f"extracted {len(new)} rasters, {sum(m['bytes'] for m in new)/1e6:.1f} MB; {len(failures)} failures")
    if failures:
        raise RuntimeError(f"{len(failures)} members failed; rerun to retry")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("cmd", choices=["index", "locate", "select-california", "extract"])
    p.add_argument("--fires", nargs="*", default=[])
    a = p.parse_args()
    {"index": build_index, "locate": locate, "select-california": select_california}.get(a.cmd, lambda: extract(a.fires))()
