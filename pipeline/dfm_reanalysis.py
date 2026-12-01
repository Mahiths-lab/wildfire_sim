"""Dead fuel moisture reanalysis for California, 2000–2020 (Farguell et al. 2024).

Farguell, A., Drucker, J.R., Mirocha, J., Cameron-Smith, P., Kochanski, A.K.
(2024) Fire 7(10), 358, doi:10.3390/fire7100358. Data: SJSU ScholarWorks,
doi:10.31979/data.fg9p-zqbx, files at http://www.met.sjsu.edu/~012762230/datasets/fmrp/.
Licence: not stated on the landing page -> used locally for evaluation only;
no derived grids are redistributed in Git.

What it is: hourly 2 km gridded 1-h, 10-h, 100-h and 1000-h dead fuel moisture
(g/g) from a simplified time-lag model with data assimilation of RAWS 10-h
fuel-stick observations. It is the closest available proxy to observed dead
fuel moisture for the pilot fires, but it is still a model product; only the
10-h class is directly constrained by sensors.

Access: files are 1.0–1.1 GB per month, HDF5 chunked one hour per chunk. We
read only the hour 22 UTC (~14–15 local, near the daily moisture minimum) of
each event day via HTTP range requests (fsspec + h5py), about 1.5 MB per
variable-day. Mapping to the 375 m event grid is nearest-neighbour from the
2 km cell centres (no interpolation).

Usage: python -m pipeline.dfm_reanalysis --event 2020/fire_24461623
"""
from __future__ import annotations

import argparse
import json
from datetime import date, datetime, timedelta, timezone

import numpy as np

from .common import DATA, fetch, sha256_bytes, utcnow, write_json

BASE = "http://www.met.sjsu.edu/~012762230/datasets/fmrp"
VARS = ["1h_FM", "10h_FM", "100h_FM", "1000h_FM"]
HOUR_UTC = 22
OUT = DATA / "dfm_reanalysis"


def _coords():
    path = OUT / "fmrp_coordinates.nc"
    if not path.exists():
        OUT.mkdir(parents=True, exist_ok=True)
        path.write_bytes(fetch(f"{BASE}/fmrp_coordinates.nc", label="fmrp-coords"))
    import h5py
    with h5py.File(path, "r") as h:
        names = list(h.keys())
        lat = next(h[k][:] for k in names if "lat" in k.lower())
        lon = next(h[k][:] for k in names if "lon" in k.lower())
    return np.squeeze(lat), np.squeeze(lon), sha256_bytes(path.read_bytes())


def run(event: str) -> None:
    import fsspec
    import h5py
    from scipy.spatial import cKDTree
    from pyproj import Transformer

    z = np.load(DATA / "pilot" / f"{event.replace('/', '_')}.npz")
    days = [date.fromisoformat(str(d)) for d in z["days"]]
    if days[0].year > 2020:
        raise ValueError("reanalysis ends in 2020")
    lat, lon, coord_sha = _coords()
    t = z["transform"]
    H, W = z["static"].shape[1:]
    xs = t[2] + (np.arange(W) + 0.5) * t[0]
    ys = t[5] + (np.arange(H) + 0.5) * t[4]
    X, Y = np.meshgrid(xs, ys)
    lo, la = Transformer.from_crs(str(z["crs"]), 4326, always_xy=True).transform(X, Y)
    tree = cKDTree(np.c_[lat.ravel(), lon.ravel() * np.cos(np.radians(37))])
    dist, idx = tree.query(np.c_[la.ravel(), lo.ravel() * np.cos(np.radians(37))])
    far = dist > 0.03  # > ~3 km from any 2 km cell centre -> outside product domain
    cube = np.full((len(days), len(VARS), H, W), np.nan, np.float32)
    opened = {}
    for i, d in enumerate(days):
        if d.year > 2020:
            continue
        key = f"{d.year}_{d.month:02d}"
        if key not in opened:
            f = fsspec.open(f"{BASE}/fmrp_{key}.nc", block_size=2 ** 20).open()
            h = h5py.File(f, "r")
            times = h["Times"][:]  # hours since 2000-01-01 00:00
            opened[key] = (h, {int(v): j for j, v in enumerate(times)})
        h, tmap = opened[key]
        hrs = int((datetime(d.year, d.month, d.day, HOUR_UTC, tzinfo=timezone.utc) - datetime(2000, 1, 1, tzinfo=timezone.utc)).total_seconds() // 3600)
        if hrs not in tmap:
            continue
        for v, name in enumerate(VARS):
            a = h[name][tmap[hrs]].astype(np.float32)
            a[a <= -9998] = np.nan
            vals = a.ravel()[idx] * 100.0  # g/g -> % of dry mass
            vals[far] = np.nan
            cube[i, v] = vals.reshape(H, W)
    for h, _ in opened.values():
        h.close()
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{event.replace('/', '_')}.npz"
    np.savez_compressed(path, dfm=cube, names=np.array([f"rean_{v.replace('_FM', '')}_pct" for v in VARS]),
                        days=z["days"])
    write_json(OUT / f"{event.replace('/', '_')}.json", {
        "event": event, "source": "doi:10.31979/data.fg9p-zqbx", "hourUTC": HOUR_UTC, "coordinatesSha256": coord_sha,
        "units": "% of dry mass (converted from g/g)", "mapping": "nearest 2 km cell centre",
        "missingFrac": float(np.isnan(cube).mean()), "retrievedAt": utcnow(),
        "licence": "not stated; local evaluation use only"})
    print(event, "reanalysis days", int(np.isfinite(cube[:, 1]).any((1, 2)).sum()), "of", len(days))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--event", nargs="+", required=True)
    for ev in p.parse_args().event:
        run(ev)
