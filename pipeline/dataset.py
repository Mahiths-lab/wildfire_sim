"""Load aligned events into model-ready samples with explicit feature groups.

A sample is (event, day t) -> target active-fire mask on day t+1. Feature
groups exist so ablations can remove whole groups; a group that is removed is
absent from training, so no claim is made that the model "learned" it.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date

import numpy as np

from .common import DATA

PILOT = DATA / "pilot"

GROUPS = {
    "fire": ["active_fire", "burned_so_far"],
    "weather": ["wind_u_ms", "wind_v_ms", "tmax_c", "tmin_c", "precip_mm", "specific_humidity",
                "rh_min_pct", "rh_max_pct", "vpd_kpa", "srad_wm2", "fcst_temp_c", "fcst_specific_humidity", "pdsi"],
    "terrain": ["elevation_m", "slope_deg", "aspect_sin", "aspect_cos"],
    "fuels": ["frac_NB", "frac_GR", "frac_GS", "frac_SH", "frac_TU", "frac_TL", "frac_SB", "frac_water",
              "sb40_total_load_kg_m2", "sb40_dead_load_kg_m2", "sb40_live_load_kg_m2", "sb40_depth_m",
              "lf_cc", "lf_ch", "lf_cbh", "lf_cbd", "disturbed_since_2017_frac", "ndvi", "evi2"],
    "moisture": ["fm100_pct", "fm1000_pct", "fm1h_emc_est_pct", "erc"],
}


@dataclass
class Event:
    key: str
    days: list
    pairs: np.ndarray
    x: dict          # name -> (T,H,W) or (H,W)
    blocked: np.ndarray  # (H,W) bool, cells that cannot burn (water fraction > 0)
    meta: dict


def load_event(path, compact=False) -> Event:
    """compact=True stores day-varying channels as float16 (about 3 significant
    digits; ample for these inputs) to halve memory during evaluation."""
    z = np.load(path, allow_pickle=False)
    st, dy = z["static"], z["dynamic"]
    sn, dn = [str(s) for s in z["static_names"]], [str(s) for s in z["dynamic_names"]]
    x = {n: st[i] for i, n in enumerate(sn)}
    x.update({n: (dy[:, i].astype(np.float16) if compact and n != "detection_hhmm" else dy[:, i].copy()) for i, n in enumerate(dn)})
    del dy
    # derived, documented transforms
    rad = np.deg2rad(x["wind_from_deg"].astype(np.float32))
    ws = x["wind_speed_ms"].astype(np.float32)
    dt = np.float16 if compact else np.float32
    x["wind_u_ms"] = (-ws * np.sin(rad)).astype(dt)   # direction the air moves toward (east +)
    x["wind_v_ms"] = (-ws * np.cos(rad)).astype(dt)   # (north +)
    a = np.deg2rad(x["aspect_deg"])
    x["aspect_sin"], x["aspect_cos"] = np.sin(a), np.cos(a)
    meta = json.loads(path.with_suffix(".json").read_text(encoding="utf8"))
    # Water barrier on the 375 m grid: majority open water (LANDFIRE NB8) or
    # unknown fuel. The app blocks any ~30-80 m cell touching water; at 375 m
    # that rule would fence every river, so the majority rule is used here.
    blocked = (np.nan_to_num(x["frac_water"], nan=1.0) >= 0.5) | ~np.isfinite(x["fbfm40_majority"])
    return Event(meta["event"], [date.fromisoformat(str(d)) for d in z["days"]], z["pairs"], x, blocked, meta)


def pixel_area_km2(meta) -> float:
    """True ground area of one 375 m UTM-10N pixel at the event centre.
    WildfireSpreadTS stores every event in EPSG:32610, so east of zone 10 the
    nominal 375 m is stretched (point scale factor k > 1)."""
    from pyproj import Proj
    lon, lat = meta["centerLonLat"]
    f = Proj("EPSG:32610").get_factors(lon, lat)
    return (0.375 / f.meridional_scale) * (0.375 / f.parallel_scale)


def load_all():
    return [load_event(p) for p in sorted(PILOT.glob("*.npz"))]


def feature_names(groups):
    return [n for g in groups for n in GROUPS[g]]


def stack_inputs(ev: Event, t: int, names):
    """(C,H,W) float32 inputs for day t, plus (C,H,W) validity mask."""
    chans = []
    for n in names:
        a = ev.x[n]
        chans.append(a[t] if a.ndim == 3 else a)
    arr = np.stack(chans).astype(np.float32)
    valid = np.isfinite(arr)
    return arr, valid


def target(ev: Event, t: int):
    return ev.x["active_fire"][t + 1].astype(np.float32)
