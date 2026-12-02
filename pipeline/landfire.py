"""LANDFIRE pre-fire fuels from LANDFIRE's public ArcGIS ImageServers.

Source: https://lfps.usgs.gov/arcgis/rest/services/Landfire_LF2016 (and
Landfire_Disturbance). No key or e-mail is required for exportImage. The newer
LFPS job API (lfps.usgs.gov/api/job) requires an e-mail address; we do not use it.
LANDFIRE products are US Government works; cite "LANDFIRE, U.S. Department of
the Interior, Geological Survey, and U.S. Department of Agriculture".

Native grid: EPSG:5070 (CONUS Albers), 30 m, origin (-2362425, 3177435).
Requests are snapped to that grid and sampled nearest-neighbour at 30 m, so no
values are interpolated. Aggregation to the 375 m event grid happens later in
pipeline.align with categorical-appropriate methods.

Version choice for 2018–2021 events: LANDFIRE fuel grids served here are LF2016
(Remap; conditions circa end of 2016) and LF2022+. LF2022 already includes the
2018–2021 fires (post-fire fuels => leakage), so LF2016 is used. LANDFIRE annual
disturbance grids for 2017..(event year − 1) flag where LF2016 fuels may be stale.

Usage: python -m pipeline.landfire --event 2020/fire_24461623
"""
from __future__ import annotations

import argparse
import json
import math
import urllib.parse

import numpy as np

from .common import DATA, fetch, sha256_bytes, utcnow, write_json

BASE = "https://lfps.usgs.gov/arcgis/rest/services"
ORIGIN_X, ORIGIN_Y, RES = -2362425.0, 3177435.0, 30.0
TILE = 2000  # pixels per side per request

# name -> (service path, scale to physical units, units, kind, provenance class)
LAYERS = {
    "fbfm40": ("Landfire_LF2016/LF2016_FBFM40_CONUS", None, "Scott & Burgan code", "categorical", "rule-assigned classification"),
    "fccs":   ("Landfire_LF2016/LF2016_FCCS_CONUS", None, "FCCS fuelbed id", "categorical", "rule-assigned classification"),
    "evt":    ("Landfire_LF2016/LF2016_EVT_CONUS", None, "EVT code", "categorical", "modelled from Landsat + plots"),
    "cc":     ("Landfire_LF2016/LF2016_CC_CONUS", 1.0, "percent", "continuous", "modelled estimate (Landsat + plots)"),
    "ch":     ("Landfire_LF2016/LF2016_CH_CONUS", 0.1, "m", "continuous", "modelled estimate (Landsat + plots)"),
    "cbh":    ("Landfire_LF2016/LF2016_CBH_CONUS", 0.1, "m", "continuous", "modelled estimate"),
    "cbd":    ("Landfire_LF2016/LF2016_CBD_CONUS", 0.01, "kg m-3", "continuous", "modelled estimate"),
}
DIST = {2017: "LF2020_Dist17", 2018: "LF2020_Dist18", 2019: "LF2020_Dist19", 2020: "LF2020_Dist20", 2021: "LF2022_Dist21"}
OUT = DATA / "landfire"


def layers_for(year: int) -> dict:
    out = dict(LAYERS)
    for y in range(2017, year):
        out[f"dist{y}"] = (f"Landfire_Disturbance/{DIST[y]}_CONUS", None, "disturbance code", "categorical", "mapped disturbance")
    return out


def snapped_bbox(bounds_5070):
    xmin, ymin, xmax, ymax = bounds_5070
    xmin = ORIGIN_X + math.floor((xmin - ORIGIN_X) / RES) * RES
    xmax = ORIGIN_X + math.ceil((xmax - ORIGIN_X) / RES) * RES
    ymax = ORIGIN_Y - math.floor((ORIGIN_Y - ymax) / RES) * RES
    ymin = ORIGIN_Y - math.ceil((ORIGIN_Y - ymin) / RES) * RES
    return xmin, ymin, xmax, ymax


def export(service: str, bbox, label: str) -> np.ndarray:
    import rasterio
    from rasterio.io import MemoryFile

    xmin, ymin, xmax, ymax = bbox
    W, H = int(round((xmax - xmin) / RES)), int(round((ymax - ymin) / RES))
    out = np.full((H, W), -9999, dtype=np.int16)
    for ty in range(0, H, TILE):
        for tx in range(0, W, TILE):
            w, h = min(TILE, W - tx), min(TILE, H - ty)
            bb = (xmin + tx * RES, ymax - (ty + h) * RES, xmin + (tx + w) * RES, ymax - ty * RES)
            q = {"bbox": ",".join(f"{v:.1f}" for v in bb), "bboxSR": 5070, "imageSR": 5070,
                 "size": f"{w},{h}", "format": "tiff", "pixelType": "S16", "noData": -9999,
                 "interpolation": "RSP_NearestNeighbor", "f": "image"}
            # cache=False: the assembled GeoTIFF written by run() is the cache
            body = fetch(f"{BASE}/{service}/ImageServer/exportImage?" + urllib.parse.urlencode(q),
                         label=f"landfire:{label}", timeout=300, cache=False)
            with MemoryFile(body) as mf, mf.open() as ds:
                a = ds.read(1)
                if a.shape != (h, w):
                    raise ValueError(f"{service}: tile shape {a.shape} != {(h, w)}")
                t = ds.transform
                if abs(t.a - RES) > 1e-6 or abs(t.c - bb[0]) > 0.01 or abs(t.f - bb[3]) > 0.01:
                    raise ValueError(f"{service}: returned grid not aligned with request {t}")
            out[ty:ty + h, tx:tx + w] = a
    return out


def run(event: str) -> None:
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import transform_bounds

    from .align import crop_bounds, extraction_complete

    loc = json.loads((DATA / "wsts" / "fire_locations.json").read_text(encoding="utf8"))[event]
    year = int(event.split("/")[0])
    # Request only the fire-activity crop used by alignment when the event's
    # rasters are complete; otherwise fall back to the whole event window.
    cb = crop_bounds(event) if extraction_complete(event) else None
    src_bounds = cb[1] if cb else loc["bounds"]
    b = transform_bounds(loc["epsg"], 5070, *src_bounds, densify_pts=21)
    pad = 750  # two coarse cells, so edge cells are fully covered after reprojection
    bbox = snapped_bbox((b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad))
    dest = OUT / event.replace("/", "_")
    dest.mkdir(parents=True, exist_ok=True)
    meta = {}
    for name, (service, scale, units, kind, prov) in layers_for(year).items():
        path = dest / f"{name}.tif"
        if not path.exists():
            a = export(service, bbox, f"{event}:{name}")
            tmp = path.with_suffix(".part.tif")
            with rasterio.open(tmp, "w", driver="GTiff", width=a.shape[1], height=a.shape[0], count=1,
                               dtype="int16", crs="EPSG:5070", nodata=-9999, compress="deflate",
                               transform=from_origin(bbox[0], bbox[3], RES, RES)) as ds:
                ds.write(a, 1)
            tmp.replace(path)  # atomic: a partial file never looks complete
        meta[name] = {"service": f"{BASE}/{service}/ImageServer", "scaleToUnits": scale, "units": units,
                      "kind": kind, "provenance": prov, "sha256": sha256_bytes(path.read_bytes())}
    write_json(dest / "provenance.json", {"event": event, "bbox5070": bbox, "resolutionM": RES,
                                          "extent": "fire-activity crop" if cb else "whole event window",
                                          "layers": meta, "retrievedAt": utcnow(),
                                          "version": "LF2016 Remap fuels; LANDFIRE annual disturbance 2017..event year-1"})
    print(event, "landfire layers:", ", ".join(meta))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--event", nargs="+", required=True)
    for ev in p.parse_args().event:
        run(ev)
