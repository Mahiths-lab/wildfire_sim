"""Rasterise time-stamped fire perimeters onto each event grid (evaluation only).

Three observation types are kept separate:
  VIIRS active-fire detections (WildfireSpreadTS) : thermal hotspots per overpass,
      375 m, include smouldering interior and miss cloud-covered fire.
  NIROPS perimeters (2020–2024, CC BY 4.0)         : manually interpreted airborne
      infrared extent at flight time (mostly night), irregular days.
  FEDS perimeters (2012–2020, CC0)                 : concave-hull outlines of VIIRS
      detections tracked every half day; derived, not independently observed.

Local-day assignment (Pacific time ~ UTC-7/8):
  NIROPS: a perimeter acquired between D 12:00 UTC and D+1 12:00 UTC describes the
          state at the end of local day D; the latest such perimeter is used.
  FEDS:   the 12:00 ("PM") snapshot labelled D is the state after day-D overpasses;
          the 00:00 snapshot is used only if no PM snapshot exists.

For each event day we store: the union of matched perimeters (0/1), and a
region-of-interest (ROI) mask = 8 km buffer around perimeters of incidents
observed that day. Days without perimeters are absent (not zero-filled).

Usage: python -m pipeline.perimeters --event 2021/fire_25294714 [...]
"""
from __future__ import annotations

import argparse
import functools
import json
import threading
from datetime import date, datetime, timedelta

import numpy as np

from .common import DATA, utcnow, write_json

OUT = DATA / "perimeters"
BUFFER_M = 8000


def _grid(event):
    z = np.load(DATA / "pilot" / f"{event.replace('/', '_')}.npz")
    from rasterio.transform import Affine
    t = Affine(*z["transform"][:6])
    H, W = z["static"].shape[1:]
    days = [date.fromisoformat(str(d)) for d in z["days"]]
    return t, (H, W), str(z["crs"]), days


_lock = threading.Lock()


@functools.lru_cache(maxsize=1)
def _nirops_cached():
    import geopandas as gpd
    p = DATA / "nirops" / "nirops_CA_2018-2019-2020-2021.geojson"
    if not p.exists():
        return None
    g = gpd.read_file(p)
    g["utc"] = [datetime.fromisoformat(str(u)) for u in g["UTC"]]
    g["local_day"] = [(u - timedelta(hours=12)).date() for u in g["utc"]]
    g["incident"] = g["Inc Number"].fillna(g["Incident_C"])
    return g


def _nirops():
    with _lock:
        return _nirops_cached()


@functools.lru_cache(maxsize=8)
def _feds_cached(year):
    import geopandas as gpd
    p = DATA / "feds" / "Largefire" / f"LargeFires_{year}.gpkg"
    if not p.exists():
        return None
    g = gpd.read_file(p, layer="perimeter")
    g["t"] = [datetime.fromisoformat(str(v)) for v in g["time"]]
    g["local_day"] = [v.date() for v in g["t"]]
    g["pm"] = [v.hour == 12 for v in g["t"]]
    g["incident"] = g["fireID"].astype(str)
    return g


def _feds(year):
    with _lock:
        return _feds_cached(year)


def build(event: str) -> dict:
    import geopandas as gpd
    from rasterio.features import rasterize
    from shapely.geometry import box

    t, (H, W), crs, days = _grid(event)
    win = box(t.c, t.f + H * t.e, t.c + W * t.a, t.f)
    year = days[0].year
    sources = []
    nir = _nirops()
    if nir is not None and year >= 2020:
        sources.append(("nirops", nir))
    if year <= 2020:
        fd = _feds(year)
        if fd is not None:
            sources.append(("feds", fd))
    summary = {"event": event, "createdAt": utcnow(), "sources": {}}
    OUT.mkdir(parents=True, exist_ok=True)
    arrays = {}
    from pyproj import Transformer
    from shapely.ops import transform as shp_transform
    win_ll = shp_transform(Transformer.from_crs(crs, 4326, always_xy=True).transform, win)
    for name, g in sources:
        g = g[(g["local_day"] >= days[0] - timedelta(days=1)) & (g["local_day"] <= days[-1])]
        g = g[g.intersects(win_ll)]  # cheap pre-filter in lon/lat before reprojection
        if g.empty:
            summary["sources"][name] = {"matchedIncidents": 0}
            continue
        g = g.to_crs(crs)
        g = g[g.intersects(win)]
        if name == "feds":  # prefer the PM snapshot of each day per incident
            g = g.sort_values(["incident", "local_day", "pm", "t"])
        else:
            g = g.sort_values(["incident", "local_day", "utc"])
        g = g.groupby(["incident", "local_day"], as_index=False).last()
        g = gpd.GeoDataFrame(g, geometry="geometry", crs=crs)
        per = np.zeros((len(days), H, W), np.uint8)
        roi = np.zeros((len(days), H, W), np.uint8)
        observed = np.zeros(len(days), bool)
        incidents_by_day = {}
        for i, d in enumerate(days):
            sub = g[g["local_day"] == d]
            if sub.empty:
                continue
            geoms = [geom for geom in sub.geometry if geom is not None and not geom.is_empty]
            if not geoms:
                continue
            per[i] = rasterize([(geom, 1) for geom in geoms], out_shape=(H, W), transform=t, all_touched=False, dtype="uint8")
            roi[i] = rasterize([(geom.buffer(BUFFER_M), 1) for geom in geoms], out_shape=(H, W), transform=t, dtype="uint8")
            observed[i] = True
            incidents_by_day[d.isoformat()] = sorted(set(map(str, sub["incident"])))
        arrays[f"{name}_perimeter"] = per
        arrays[f"{name}_roi"] = roi
        arrays[f"{name}_observed"] = observed
        summary["sources"][name] = {"matchedIncidents": int(g["incident"].nunique()), "observedDays": int(observed.sum()),
                                    "incidentsByDay": incidents_by_day,
                                    "names": sorted(set(map(str, g.get("Inc Name", g["incident"])))) [:20]}
    np.savez_compressed(OUT / f"{event.replace('/', '_')}.npz", days=np.array([d.isoformat() for d in days]), **arrays)
    write_json(OUT / f"{event.replace('/', '_')}.json", summary)
    print(event, {k: (v.get("observedDays"), v.get("matchedIncidents")) for k, v in summary["sources"].items()})
    return summary


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--event", nargs="+", required=True)
    for ev in p.parse_args().event:
        build(ev)
