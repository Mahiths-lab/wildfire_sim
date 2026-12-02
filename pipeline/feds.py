"""California Fire Event Data Suite (FEDS) 2012–2020, half-daily fire perimeters.

Chen, Y., Hantson, S., Andela, N. et al. (2022) California wildfire spread
derived using VIIRS satellite observations and an object-based tracking
system. Scientific Data 9, 249. Data: figshare collection 10.6084/m9.figshare.c.5601537
(CC0). This is the product behind the UC Irvine / CECS fire-progression viewer.

Only the small files are fetched: Readme (1.6 kB), Summary (1.9 MB) and
Largefire (98.7 MB, per-fire half-daily time series). The 13 GB Snapshot and
15 GB Serialization archives are not needed for the pilot.

Perimeters are derived from 375 m VIIRS active-fire detections with a
concave-hull tracking algorithm; they are modelled outlines of detections,
not ground-mapped perimeters. Each perimeter is valid at the overpass-based
half-day time step (approximately 00 and 12 UTC labels in the product).

Usage: python -m pipeline.feds
"""
from __future__ import annotations

import hashlib
import json
import tarfile

from .common import DATA, fetch, utcnow, write_json

FILES = {  # name: (figshare file URL, md5)
    "Readme.txt": ("https://ndownloader.figshare.com/files/34382966", "11f137a09903c668f385fae14ae77181"),
    "Summary.tar.gz": ("https://ndownloader.figshare.com/files/34062410", "e47bd9d5a55f80cafcd071a0556ab07f"),
    "Largefire.tar.gz": ("https://ndownloader.figshare.com/files/34062368", "fdb5f5130194b2d12e544d9672a1a43c"),
}
OUT = DATA / "feds"


def _safe_extract(tar: tarfile.TarFile, dest):
    root = dest.resolve()
    for m in tar.getmembers():
        target = (dest / m.name).resolve()
        if not str(target).startswith(str(root)) or m.issym() or m.islnk():
            raise ValueError(f"unsafe archive member {m.name}")
    tar.extractall(dest)


def run():
    OUT.mkdir(parents=True, exist_ok=True)
    manifest = []
    for name, (url, md5) in FILES.items():
        path = OUT / name
        if not path.exists():
            body = fetch(url, label=f"feds:{name}", timeout=900, cache=False)
            if hashlib.md5(body).hexdigest() != md5:
                raise ValueError(f"{name}: MD5 mismatch with figshare metadata")
            path.write_bytes(body)
        elif hashlib.md5(path.read_bytes()).hexdigest() != md5:
            raise ValueError(f"{name}: cached file fails MD5")
        manifest.append({"name": name, "url": url, "md5": md5, "bytes": path.stat().st_size})
        if name.endswith(".tar.gz") and not (OUT / name.replace(".tar.gz", "")).exists():
            with tarfile.open(path) as t:
                _safe_extract(t, OUT)
    write_json(OUT / "manifest.json", {"source": "doi:10.6084/m9.figshare.c.5601537", "license": "CC0",
                                       "retrievedAt": utcnow(), "files": manifest})
    print("FEDS files:", [m["name"] for m in manifest])


if __name__ == "__main__":
    run()
