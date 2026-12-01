"""Build aligned per-event pilot tensors on the WildfireSpreadTS 375 m grid.

Grid: each event keeps its WildfireSpreadTS UTM grid (375 m, the VIIRS active
fire resolution), cropped to the union of observed active-fire pixels plus a
margin. Finer data are aggregated to it; coarser data are copied (nearest),
never interpolated into false detail.

  LANDFIRE 30 m categorical (FBFM40, disturbance) -> majority class and
      per-group area fractions (average of one-hot masks).
  LANDFIRE 30 m continuous (CC, CH, CBH, CBD) and class-assigned fuel loads
      -> mean of valid 30 m pixels, plus valid fraction.
  gridMET ~4 km daily (fm100, fm1000, rmin, rmax, vpd) -> nearest neighbour.

Time: day t inputs use WildfireSpreadTS day-t layers (VIIRS detections of day t,
GRIDMET day t, GFS forecast issued for t+1) and gridMET of day t. The target
is the VIIRS active-fire mask of day t+1. Pairs are only formed for
consecutive calendar days. "Burned so far" is the union of detections on days
<= t; it is a detection-derived proxy, not a mapped burn scar.

Missing data stay NaN in float channels, and every channel has a validity mask.
VIIRS NaN means "no detection"; WildfireSpreadTS does not separate cloud from
no-fire, so a negative label can be an unobserved fire (label noise, recorded).

Usage: python -m pipeline.align --event 2020/fire_24461623 [...]
"""
from __future__ import annotations

import argparse
import json
from datetime import date, timedelta
from pathlib import Path

import numpy as np

from .common import DATA, sha256_file, utcnow, write_json
from .fuel_models import GROUPS, MODELS, NONBURNABLE, group_of

OUT = DATA / "pilot"
MARGIN = 24  # 9 km around the union of detections

WSTS_DYNAMIC = {  # band index (1-based) -> (name, units, transform)
    6: ("precip_mm", "mm/day", None),
    7: ("wind_speed_ms", "m s-1", None),
    8: ("wind_from_deg", "degrees (meteorological, from)", None),
    9: ("tmin_c", "degC", lambda a: a - 273.15),
    10: ("tmax_c", "degC", lambda a: a - 273.15),
    11: ("erc", "NFDRS ERC (index, BTU ft-2)", None),
    12: ("specific_humidity", "kg kg-1", None),
    16: ("pdsi", "index", None),
    4: ("ndvi", "NDVI x 10000 (VIIRS VNP13A1 last composite)", None),
    5: ("evi2", "EVI2 x 10000", None),
    21: ("fcst_temp_c", "degC (GFS forecast, per WSTS doc)", None),
    22: ("fcst_specific_humidity", "kg kg-1 (GFS forecast)", None),
    18: ("fcst_precip", "GFS total precipitation surface sum (WSTS units)", None),
}
# Excluded after inspection: forecast wind speed (band 19, values 0.1–1.8) and
# forecast wind direction (band 20, values about −65..60) do not match m/s or
# degrees from-north as labelled; units unverified, so not used as inputs.
WSTS_STATIC = {13: ("slope_deg", "degrees"), 14: ("aspect_deg", "degrees"), 15: ("elevation_m", "m"),
               17: ("modis_lc_igbp", "MODIS MCD12Q1 IGBP class (categorical)")}
GRIDMET = {"fm100": ("fm100_pct", "% of dry mass (modelled NFDRS 100-h)"),
           "fm1000": ("fm1000_pct", "% of dry mass (modelled NFDRS 1000-h)"),
           "rmin": ("rh_min_pct", "% (atmospheric relative humidity)"),
           "rmax": ("rh_max_pct", "% (atmospheric relative humidity)"),
           "vpd": ("vpd_kpa", "kPa"),
           "srad": ("srad_wm2", "W m-2 (daily mean downward shortwave)")}


def emc_simard(temp_f, rh):
    """Equilibrium moisture content (Simard 1968), % dry mass. NFDRS uses this
    to drive 1-h fuels; EMC at afternoon tmax/rhmin is used here as a derived
    *estimate* of 1-h dead fuel moisture, not an observation."""
    return np.where(rh < 10, 0.03229 + 0.281073 * rh - 0.000578 * temp_f * rh,
           np.where(rh < 50, 2.22749 + 0.160107 * rh - 0.01478 * temp_f,
                    21.0606 + 0.005565 * rh ** 2 - 0.00035 * rh * temp_f - 0.483199 * rh))


def _read_wsts(event):
    import rasterio
    folder = DATA / "wsts" / "raw" / event
    files = sorted(folder.glob("*.tif"))
    if not files:
        raise FileNotFoundError(f"no extracted rasters for {event}")
    with rasterio.open(files[0]) as ds:
        crs, transform, shape, names = ds.crs, ds.transform, ds.shape, ds.descriptions
    stack, days = [], []
    for f in files:
        with rasterio.open(f) as ds:
            if ds.crs != crs or ds.transform != transform:
                raise ValueError(f"{f.name}: grid differs within event")
            stack.append(ds.read().astype(np.float32))
            days.append(date.fromisoformat(f.stem))
    return np.stack(stack), days, crs, transform, shape, names


def extraction_complete(event) -> bool:
    idx = json.loads((DATA / "wsts" / "fire_locations.json").read_text(encoding="utf8"))[event]
    folder = DATA / "wsts" / "raw" / event
    return folder.exists() and len(list(folder.glob("*.tif"))) == idx["nDays"]


def crop_bounds(event):
    """Crop (row/col box and CRS bounds) from the union of all active-fire
    detections, read from band 23 only. Shared by LANDFIRE and alignment."""
    import rasterio
    files = sorted((DATA / "wsts" / "raw" / event).glob("*.tif"))
    seen, t = None, None
    for f in files:
        with rasterio.open(f) as ds:
            a = np.isfinite(ds.read(23))
            t = ds.transform
            seen = a if seen is None else (seen | a)
    if seen is None or not seen.any():
        return None
    box = _crop(seen[None])
    y0, y1, x0, x1 = box
    return box, (t.c + x0 * t.a, t.f + y1 * t.e, t.c + x1 * t.a, t.f + y0 * t.e)


def _crop(af):
    seen = np.isfinite(af).any(0)
    if not seen.any():
        return None
    ys, xs = np.where(seen)
    H, W = af.shape[1:]
    return (max(0, ys.min() - MARGIN), min(H, ys.max() + MARGIN + 1),
            max(0, xs.min() - MARGIN), min(W, xs.max() + MARGIN + 1))


def _landfire(event, crs, transform, shape):
    import rasterio
    from rasterio.warp import Resampling, reproject

    folder = DATA / "landfire" / event.replace("/", "_")
    prov = json.loads((folder / "provenance.json").read_text(encoding="utf8"))

    def load(name):
        with rasterio.open(folder / f"{name}.tif") as ds:
            return ds.read(1), ds.transform, ds.crs

    def agg(src, st, sc, method, nodata=np.nan):
        dst = np.full(shape, np.nan, np.float32)
        reproject(src.astype(np.float32), dst, src_transform=st, src_crs=sc, dst_transform=transform,
                  dst_crs=crs, resampling=method, src_nodata=nodata, dst_nodata=np.nan)
        return dst

    out, meta = {}, {}
    fb, st, sc = load("fbfm40")
    valid = fb != -9999
    out["fuel_valid_frac"] = agg(valid.astype(np.float32), st, sc, Resampling.average)
    fbm = np.where(valid, fb, -9999).astype(np.float32)
    out["fbfm40_majority"] = agg(fbm, st, sc, Resampling.mode, nodata=-9999)
    for g in GROUPS:
        codes = [c for c in list(MODELS) + list(NONBURNABLE) if group_of(c) == g]
        m = np.where(valid, np.isin(fb, codes), np.nan).astype(np.float32)
        out[f"frac_{g}"] = agg(m, st, sc, Resampling.average)
    out["frac_water"] = agg(np.where(valid, fb == 98, np.nan).astype(np.float32), st, sc, Resampling.average)
    lut = {k: np.zeros(256, np.float32) for k in ("total_load_kg_m2", "dead_load_kg_m2", "live_load_kg_m2", "load_1h_kg_m2", "depth_m", "dead_extinction_moisture_pct")}
    for code, m in MODELS.items():
        for k in lut:
            lut[k][code] = m[k]
    idx = np.clip(np.where(valid, fb, 0), 0, 255)
    for k, table in lut.items():
        v = np.where(valid, table[idx], np.nan).astype(np.float32)
        if k == "dead_extinction_moisture_pct":  # undefined for non-burnable classes
            v = np.where(np.isin(fb, list(MODELS)), v, np.nan).astype(np.float32)
        out[f"sb40_{k}"] = agg(v, st, sc, Resampling.average)
    for name, scale, units in (("cc", 1.0, "%"), ("ch", 0.1, "m"), ("cbh", 0.1, "m"), ("cbd", 0.01, "kg m-3")):
        a, st, sc = load(name)
        a = np.where(a == -9999, np.nan, a * scale).astype(np.float32)
        out[f"lf_{name}"] = agg(a, st, sc, Resampling.average)
    dist = None
    for name in sorted(k for k in prov["layers"] if k.startswith("dist")):
        a, st, sc = load(name)
        d = (a > 0) & (a != -9999)
        dist = d if dist is None else (dist | d)
    if dist is not None:
        out["disturbed_since_2017_frac"] = agg(np.where(valid, dist, np.nan).astype(np.float32), st, sc, Resampling.average)
    return out, prov


def _gridmet(event, days, crs, transform, shape):
    import netCDF4
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject

    folder = DATA / "gridmet" / event.replace("/", "_")
    out = {}
    for v, (name, _) in GRIDMET.items():
        series = {}
        for f in sorted(folder.glob(f"{v}_*.nc")):
            ds = netCDF4.Dataset(f)
            var = [k for k in ds.variables if k not in ("lat", "lon", "day", "crs")][0]
            arr = ds.variables[var][:]  # masked, scaled
            lat, lon = ds.variables["lat"][:], ds.variables["lon"][:]
            t0 = date(1900, 1, 1)
            for i, dnum in enumerate(ds.variables["day"][:]):
                series[t0 + timedelta(days=int(dnum))] = (np.ma.filled(arr[i].astype(np.float32), np.nan), lat, lon)
            ds.close()
        cube = np.full((len(days),) + shape, np.nan, np.float32)
        for i, d in enumerate(days):
            if d not in series:
                continue
            a, lat, lon = series[d]
            if lat[0] < lat[-1]:
                a, lat = a[::-1], lat[::-1]
            res = float(abs(lon[1] - lon[0]))
            st = from_origin(float(lon[0]) - res / 2, float(lat[0]) + res / 2, res, res)
            reproject(a, cube[i], src_transform=st, src_crs="EPSG:4326", dst_transform=transform, dst_crs=crs,
                      resampling=Resampling.nearest, src_nodata=np.nan, dst_nodata=np.nan)
        out[name] = cube
    return out


def build(event: str) -> dict:
    from rasterio.transform import Affine
    from rasterio.warp import transform as warp_xy

    cube, days, crs, transform, shape, names = _read_wsts(event)
    af = cube[:, 22]
    box = _crop(af)
    if box is None:
        raise ValueError(f"{event}: no active-fire detections")
    y0, y1, x0, x1 = box

    lf, lf_prov = _landfire(event, crs, transform, shape)
    gm = _gridmet(event, days, crs, transform, shape)

    sl = (slice(y0, y1), slice(x0, x1))
    T = len(days)
    dyn_names, dyn = [], []
    detected = np.isfinite(af).astype(np.float32)
    burned = np.maximum.accumulate(detected, axis=0)
    dyn_names += ["active_fire", "detection_hhmm", "burned_so_far"]
    dyn += [detected, np.where(np.isfinite(af), af, np.nan), burned]
    for b, (n, _, fn) in WSTS_DYNAMIC.items():
        a = cube[:, b - 1]
        dyn_names.append(n)
        dyn.append(fn(a) if fn else a)
    for n, a in gm.items():
        dyn_names.append(n)
        dyn.append(a)
    tmax_f = dyn[dyn_names.index("tmax_c")] * 9 / 5 + 32
    rhmin = dyn[dyn_names.index("rh_min_pct")]
    dyn_names.append("fm1h_emc_est_pct")
    dyn.append(emc_simard(tmax_f, rhmin).astype(np.float32))
    dynamic = np.stack(dyn, 1)[:, :, sl[0], sl[1]]

    st_names = [n for n, _ in WSTS_STATIC.values()] + list(lf)
    static = np.stack([cube[0, b - 1] for b in WSTS_STATIC] + list(lf.values()))[:, sl[0], sl[1]]

    # Consecutive-day pairs only
    pairs = [i for i in range(T - 1) if days[i + 1] - days[i] == timedelta(days=1)]
    t = transform * Affine.translation(x0, y0)
    H, W = int(y1 - y0), int(x1 - x0)
    xs = t.c + (np.arange(W) + 0.5) * t.a
    ys = t.f + (np.arange(H) + 0.5) * t.e
    cx, cy = warp_xy(crs, "EPSG:4326", [xs[W // 2]], [ys[H // 2]])

    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{event.replace('/', '_')}.npz"
    np.savez_compressed(path, static=static.astype(np.float32), dynamic=dynamic.astype(np.float32),
                        days=np.array([d.isoformat() for d in days]), pairs=np.array(pairs, np.int32),
                        transform=np.array(t)[:6], crs=str(crs), static_names=np.array(st_names),
                        dynamic_names=np.array(dyn_names))
    af_c = dynamic[:, 0]
    summary = {"event": event, "file": path.name, "sha256": sha256_file(path), "crs": str(crs),
               "pixelM": 375, "shape": [int(H), int(W)], "days": [days[0].isoformat(), days[-1].isoformat()],
               "nDays": T, "nPairs": len(pairs), "centerLonLat": [float(cx[0]), float(cy[0])],
               "activePixelsPerDay": [int(v) for v in af_c.sum((1, 2))],
               "finalDetectedAreaKm2": float(burned[-1][sl].sum() * 0.140625),
               "landfire": lf_prov.get("version"),
               "staticMissingFrac": {n: float(np.isnan(static[i]).mean()) for i, n in enumerate(st_names)},
               "dynamicMissingFrac": {n: float(np.isnan(dynamic[:, i]).mean()) for i, n in enumerate(dyn_names)}}
    write_json(OUT / f"{event.replace('/', '_')}.json", summary)
    print(event, summary["shape"], "days", T, "pairs", len(pairs), "final km2", round(summary["finalDetectedAreaKm2"]))
    return summary


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--event", nargs="+", required=True)
    for ev in p.parse_args().event:
        build(ev)
