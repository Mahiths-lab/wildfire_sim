"""NIROPS aerial-infrared fire perimeters, 2020–2024 (Magstadt et al., Mendeley Data
doi:10.17632/95rj5d379g.2, CC BY 4.0).

Perimeters were manually digitised by infrared interpreters from USFS National
Infrared Operations flights (usually night-time), so they are observed active
extents at the flight time, with interpreter and timing uncertainty. Collection
usually starts after ignition and is not daily for every fire.

The 1.39 GB archive is read with HTTP range requests: the ZIP directory and
the shapefile attribute table (DBF) and index (SHX) are fetched first; only
the needed shapes are then read from the SHP member (if it is stored
uncompressed) or the SHP member is inflated in one bounded pass.

Usage:
  python -m pipeline.nirops list
  python -m pipeline.nirops extract --state CA --years 2020 2021
"""
from __future__ import annotations

import argparse
import io
import json
import struct
import zipfile
import zlib

from .common import DATA, fetch, fetch_range, sha256_bytes, utcnow, write_json

URL = "https://data.mendeley.com/public-files/datasets/95rj5d379g/files/e9caf5e3-dcd1-4633-98a9-7f857d110b29/file_downloaded"
SHA256 = "b19fb16ce2792d9a9c01f1768d09962566b0f3cada8d1f23a9851ab3fce75615"
SIZE = 1387524228
OUT = DATA / "nirops"


class _Remote(io.RawIOBase):
    def __init__(self):
        self.size, self.at = SIZE, 0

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
        n = self.size - self.at if n < 0 else min(n, self.size - self.at)
        if n <= 0:
            return b""
        if n > 64_000_000:
            raise ValueError("refusing unbounded read")
        d = fetch_range(URL, self.at, self.at + n - 1, label="nirops-range")
        self.at += len(d)
        return d


def members():
    z = zipfile.ZipFile(_Remote())
    return z, [(i.filename, i.file_size, i.compress_size, i.compress_type, i.header_offset, i.CRC) for i in z.infolist()]


def _member_bytes(z, name, limit=600_000_000):
    info = z.getinfo(name)
    if info.compress_size > limit:
        raise ValueError(f"{name} too large for bounded read")
    head = fetch_range(URL, info.header_offset, info.header_offset + 29, label="nirops-local-header")
    n, m = struct.unpack("<HH", head[26:30])
    start = info.header_offset + 30 + n + m
    chunks, pos, step = [], start, 32_000_000
    while pos < start + info.compress_size:
        end = min(start + info.compress_size, pos + step) - 1
        chunks.append(fetch_range(URL, pos, end, label=f"nirops:{name}", cache=False))
        pos = end + 1
    comp = b"".join(chunks)
    data = zlib.decompress(comp, -15) if info.compress_type == 8 else comp
    if zlib.crc32(data) != info.CRC:
        raise ValueError(f"CRC mismatch for {name}")
    return data


def cmd_list():
    z, rows = members()
    for r in rows:
        print(r[:4])
    write_json(OUT / "members.json", {"source": URL, "members": rows, "at": utcnow()})


CA_BOX = (-124.6, 32.4, -114.0, 42.1)


def _download_member(z, name, dest, workers=8, step=24_000_000):
    """Parallel ranged download of one compressed member into dest (resumable)."""
    from concurrent.futures import ThreadPoolExecutor

    info = z.getinfo(name)
    head = fetch_range(URL, info.header_offset, info.header_offset + 29, label="nirops-local-header")
    n, m = struct.unpack("<HH", head[26:30])
    start = info.header_offset + 30 + n + m
    parts = [(k, start + k * step, min(start + info.compress_size, start + (k + 1) * step) - 1)
             for k in range((info.compress_size + step - 1) // step)]
    tmp = dest.with_suffix(".parts")
    tmp.mkdir(parents=True, exist_ok=True)

    def get(p):
        k, a, b = p
        f = tmp / f"{k:05d}"
        if f.exists() and f.stat().st_size == b - a + 1:
            return
        f.write_bytes(fetch_range(URL, a, b, label=f"nirops:{name}:{k}", cache=False))

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(get, parts))
    with open(dest, "wb") as out:
        for k, _, _ in parts:
            out.write((tmp / f"{k:05d}").read_bytes())
    for f in tmp.iterdir():
        f.unlink()
    tmp.rmdir()
    return info


def cmd_extract(state, years):
    import shapefile  # pyshp, attributes only

    z, rows = members()
    names = {r[0].rsplit(".", 1)[-1].lower(): r[0] for r in rows if not r[0].endswith("/")}
    OUT.mkdir(parents=True, exist_ok=True)
    dbf = _member_bytes(z, names["dbf"])
    shx = _member_bytes(z, names["shx"])
    recs = [r.as_dict() for r in shapefile.Reader(dbf=io.BytesIO(dbf)).iterRecords()]
    nrec = (len(shx) - 100) // 8
    if nrec != len(recs):
        raise ValueError("SHX/DBF record counts differ")
    index = [struct.unpack_from(">2i", shx, 100 + 8 * i) for i in range(nrec)]  # (offset words, length words)
    want = {i for i, r in enumerate(recs) if r.get("DateUTC") and r["DateUTC"].year in years}
    comp = OUT / "NIROPS_shp.deflate"
    info = z.getinfo(names["shp"])
    if not comp.exists() or comp.stat().st_size != info.compress_size:
        _download_member(z, names["shp"], comp)
    # inflate the SHP member to disk once (bounded memory), verify CRC, then let pyshp
    # random-access only the wanted records through the SHX index
    shp_path = OUT / "NIROPS_2020_2024_R1_R6.shp"
    if not shp_path.exists() or shp_path.stat().st_size != info.file_size:
        d, crc = zlib.decompressobj(-15), 0
        with open(comp, "rb") as f, open(shp_path.with_suffix(".part"), "wb") as out:
            while True:
                chunk = f.read(8 << 20)
                data = d.decompress(chunk) if chunk else d.flush()
                crc = zlib.crc32(data, crc)
                out.write(data)
                if not chunk:
                    break
        if crc != info.CRC:
            raise ValueError("SHP member CRC mismatch")
        shp_path.with_suffix(".part").replace(shp_path)
    feats = []
    with open(shp_path, "rb") as shp_f:
        reader = shapefile.Reader(shp=shp_f, shx=io.BytesIO(shx), dbf=io.BytesIO(dbf))
        for i in sorted(want):
            shp = reader.shape(i)
            if shp.shapeType == 0 or not shp.points:
                continue
            xmin, ymin, xmax, ymax = shp.bbox
            if state == "CA" and (xmax < CA_BOX[0] or xmin > CA_BOX[2] or ymax < CA_BOX[1] or ymin > CA_BOX[3]):
                continue
            props = {k: (str(v) if not isinstance(v, (int, float, str, type(None))) else v) for k, v in recs[i].items()}
            props["record"] = i
            props["bbox"] = [xmin, ymin, xmax, ymax]
            feats.append({"type": "Feature", "properties": props, "geometry": shp.__geo_interface__})
    out = OUT / f"nirops_{state or 'all'}_{'-'.join(map(str, years))}.geojson"
    out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}), encoding="utf8")
    (OUT / "attributes.json").write_text(json.dumps(recs, default=str), encoding="utf8")
    write_json(OUT / "provenance.json", {"source": "doi:10.17632/95rj5d379g.2", "license": "CC BY 4.0",
                                         "archiveSha256": SHA256, "shpCrc32Verified": True, "retrievedAt": utcnow(),
                                         "filter": {"bbox": CA_BOX if state == "CA" else None, "years": years},
                                         "records": len(recs), "kept": len(feats), "output": out.name,
                                         "outputSha256": sha256_bytes(out.read_bytes())})
    print("kept", len(feats), "perimeters ->", out.name)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("cmd", choices=["list", "extract"])
    p.add_argument("--state", default="CA")
    p.add_argument("--years", nargs="*", type=int, default=[2020, 2021])
    a = p.parse_args()
    cmd_list() if a.cmd == "list" else cmd_extract(a.state, a.years)
