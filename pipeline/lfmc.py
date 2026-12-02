"""Observed live fuel moisture content (LFMC) reference data.

Source: Varga & Jones (2026), "A 32-year species-specific live fuel moisture
content dataset for southern California chaparral", Dryad,
doi:10.5061/dryad.rjdfn2zkw, version 3, CC0-1.0. The observation CSV compiles
field samples (National Fuel Moisture Database and Santa Barbara County Fire
Department) with site, date, lat/lon, fuel type and LFMC percent of dry mass.

Access status (2026-11-30): Dryad's API returns 401 and the web file stream
returns 403 to scripted clients. We do not bypass that. Download
lfmc_observations.csv manually from the dataset page in a browser and place
it in data/pipeline/lfmc/; this script then verifies it against Dryad's
published SHA-256 and summarises it. Only the 0.8 MB observation table is used. The 2.4 GB
random-forest prediction NetCDF is a modelled product and is not fetched.

LFMC is percent of dry mass and routinely exceeds 100 %; no upper clip is applied.

Usage: python -m pipeline.lfmc
"""
from __future__ import annotations

import csv
import io

from .common import DATA, fetch, sha256_bytes, utcnow, write_json

API = "https://datadryad.org"
FILES = {
    "lfmc_observations.csv": ("/api/v2/files/4548499/download", "4de77f928aa335d31d9dd038c95ee5e195ceead6e064da6e18c2157288f533ff"),
    "README.md": ("/api/v2/files/4548502/download", "d3072c8ade32e443d721300cb2809431eaef8b9367661d769482bc00646f54be"),
}
OUT = DATA / "lfmc"


def run() -> dict:
    OUT.mkdir(parents=True, exist_ok=True)
    name, (href, digest) = "lfmc_observations.csv", FILES["lfmc_observations.csv"]
    path = OUT / name
    if not path.exists():
        try:
            path.write_bytes(fetch(API + href, label=f"dryad:{name}"))
        except Exception as e:  # expected: 401/403 for scripted access
            msg = (f"BLOCKED: {name} not present and scripted download failed ({e}). "
                   f"Download it in a browser from https://datadryad.org/dataset/doi:10.5061/dryad.rjdfn2zkw "
                   f"and save it to {path}")
            write_json(OUT / "summary.json", {"status": "blocked", "reason": msg, "checkedAt": utcnow()})
            print(msg)
            return {"status": "blocked"}
    if sha256_bytes(path.read_bytes()) != digest:
        raise ValueError(f"{name}: SHA-256 mismatch with Dryad manifest")
    rows = list(csv.DictReader(io.StringIO((OUT / "lfmc_observations.csv").read_text(encoding="utf-8-sig"))))
    cols = list(rows[0].keys())
    summary = {"source": "doi:10.5061/dryad.rjdfn2zkw v3", "license": "CC0-1.0", "retrievedAt": utcnow(),
               "rows": len(rows), "columns": cols}
    write_json(OUT / "summary.json", summary)
    print(summary)
    return summary


if __name__ == "__main__":
    run()
