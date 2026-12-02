"""Write the committed pilot manifest and example records (small JSON files).

  data/pilot/manifest.json        every aligned event: file, SHA-256, grid, days,
                                  pairs, split, perimeter coverage, missingness;
                                  plus the channel dictionary (units, source,
                                  version, provenance class, resampling).
  data/pilot/example-records.json real per-pixel records drawn from aligned
                                  events (fire-front and background pixels),
                                  with every field, units and missing masks.

The aligned tensors themselves (data/pipeline/pilot/*.npz) stay out of Git.
Usage: python -m pipeline.manifest
"""
from __future__ import annotations

import json
from datetime import date

import numpy as np

from . import dataset
from .common import DATA, ROOT, sha256_file, utcnow, write_json

OUT = ROOT / "data" / "pilot"

WSTS = "WildfireSpreadTS v1.0 (Zenodo 8006177)"
LF = "LANDFIRE LF2016 Remap (30 m)"
GM = "gridMET (Abatzoglou 2013), daily ~4 km"
CHANNELS = {
    # name: (units, source, provenance class, resampling to 375 m grid)
    "active_fire": ("0/1", WSTS + " VIIRS VNP14IMG", "observation (thermal hotspot)", "native 375 m"),
    "detection_hhmm": ("UTC HHMM", WSTS, "observation metadata", "native"),
    "burned_so_far": ("0/1", "derived: union of active_fire on days <= t", "derived from observations", "native"),
    "precip_mm": ("mm/day", WSTS + " GRIDMET", "modelled reanalysis", "WSTS resampled"),
    "wind_speed_ms": ("m/s", WSTS + " GRIDMET", "modelled reanalysis", "WSTS resampled"),
    "wind_from_deg": ("degrees, meteorological (from)", WSTS + " GRIDMET", "modelled reanalysis", "WSTS resampled"),
    "tmin_c": ("degC", WSTS + " GRIDMET (K converted)", "modelled reanalysis", "WSTS resampled"),
    "tmax_c": ("degC", WSTS + " GRIDMET (K converted)", "modelled reanalysis", "WSTS resampled"),
    "erc": ("NFDRS energy release component", WSTS + " GRIDMET", "modelled index", "WSTS resampled"),
    "specific_humidity": ("kg/kg", WSTS + " GRIDMET", "modelled reanalysis", "WSTS resampled"),
    "pdsi": ("index", WSTS + " GRIDMET", "modelled drought index", "WSTS resampled"),
    "ndvi": ("NDVI x 10000", WSTS + " VIIRS VNP13A1", "satellite index (last composite)", "WSTS resampled"),
    "evi2": ("EVI2 x 10000", WSTS + " VIIRS VNP13A1", "satellite index (last composite)", "WSTS resampled"),
    "fcst_temp_c": ("degC", WSTS + " GFS forecast for next day", "forecast", "WSTS resampled"),
    "fcst_specific_humidity": ("kg/kg", WSTS + " GFS forecast", "forecast", "WSTS resampled"),
    "fcst_precip": ("mixed daily-sum/hourly (excluded)", WSTS + " GFS", "forecast, inconsistent aggregation", "not used as input"),
    "fm100_pct": ("% of dry mass", GM + " fm100", "modelled (NFDRS 100-h)", "nearest 4 km cell"),
    "fm1000_pct": ("% of dry mass", GM + " fm1000", "modelled (NFDRS 1000-h)", "nearest 4 km cell"),
    "rh_min_pct": ("% (atmospheric)", GM + " rmin", "modelled reanalysis", "nearest 4 km cell"),
    "rh_max_pct": ("% (atmospheric)", GM + " rmax", "modelled reanalysis", "nearest 4 km cell"),
    "vpd_kpa": ("kPa", GM + " vpd", "modelled reanalysis", "nearest 4 km cell"),
    "srad_wm2": ("W/m2", GM + " srad", "modelled reanalysis", "nearest 4 km cell"),
    "fm1h_emc_est_pct": ("% of dry mass", "derived: Simard (1968) EMC at tmax / rh_min", "derived estimate", "per 375 m cell"),
    "slope_deg": ("degrees", WSTS + " SRTM", "observation-derived (DEM)", "WSTS resampled"),
    "aspect_deg": ("degrees from north", WSTS + " SRTM", "observation-derived (DEM)", "WSTS resampled"),
    "elevation_m": ("m", WSTS + " SRTM", "observation-derived (DEM)", "WSTS resampled"),
    "modis_lc_igbp": ("IGBP class", WSTS + " MODIS MCD12Q1", "modelled classification", "WSTS resampled"),
    "fuel_valid_frac": ("fraction", LF, "coverage", "mean of 30 m validity"),
    "fbfm40_majority": ("Scott & Burgan code", LF + " FBFM40", "rule-assigned class", "mode of 30 m"),
    **{f"frac_{g}": ("fraction of cell", LF + " FBFM40", "rule-assigned class fraction", "mean of 30 m one-hot")
       for g in ("NB", "GR", "GS", "SH", "TU", "TL", "SB", "water")},
    "sb40_total_load_kg_m2": ("kg/m2 dry mass", "Scott & Burgan (2005) table via FBFM40", "assigned parameter", "mean of 30 m"),
    "sb40_dead_load_kg_m2": ("kg/m2", "Scott & Burgan (2005) table", "assigned parameter", "mean of 30 m"),
    "sb40_live_load_kg_m2": ("kg/m2", "Scott & Burgan (2005) table", "assigned parameter", "mean of 30 m"),
    "sb40_load_1h_kg_m2": ("kg/m2", "Scott & Burgan (2005) table", "assigned parameter", "mean of 30 m"),
    "sb40_depth_m": ("m", "Scott & Burgan (2005) table", "assigned parameter", "mean of 30 m"),
    "sb40_dead_extinction_moisture_pct": ("% of dry mass", "Scott & Burgan (2005) table", "assigned parameter", "mean of burnable 30 m"),
    "lf_cc": ("% canopy cover", LF + " CC", "modelled estimate", "mean of 30 m"),
    "lf_ch": ("m", LF + " CH (x0.1 applied)", "modelled estimate", "mean of 30 m"),
    "lf_cbh": ("m", LF + " CBH (x0.1 applied)", "modelled estimate", "mean of 30 m"),
    "lf_cbd": ("kg/m3", LF + " CBD (x0.01 applied)", "modelled estimate", "mean of 30 m"),
    "disturbed_since_2017_frac": ("fraction", "LANDFIRE annual disturbance 2017..year-1", "mapped disturbance (staleness flag)", "mean of 30 m"),
}


def main():
    split = {}
    sp = DATA / "results" / "splits.json"
    if sp.exists():
        split = json.loads(sp.read_text(encoding="utf8"))["split"]
    events, records = [], []
    rng = np.random.default_rng(0)
    for p in sorted(dataset.PILOT.glob("*.npz")):
        meta = json.loads(p.with_suffix(".json").read_text(encoding="utf8"))
        per = DATA / "perimeters" / p.name.replace(".npz", ".json")
        perj = json.loads(per.read_text(encoding="utf8")) if per.exists() else {}
        events.append({"event": meta["event"], "file": f"data/pipeline/pilot/{p.name}", "sha256": meta["sha256"],
                       "bytes": p.stat().st_size, "split": split.get(meta["event"]), "centerLonLat": meta["centerLonLat"],
                       "shape": meta["shape"], "crs": meta["crs"], "days": meta["days"], "nDays": meta["nDays"],
                       "nPairs": meta["nPairs"], "pixelAreaKm2": round(dataset.pixel_area_km2(meta), 6),
                       "finalDetectedAreaKm2": round(meta["finalDetectedAreaKm2"], 2),
                       "perimeterDays": {k: v.get("observedDays", 0) for k, v in perj.get("sources", {}).items()},
                       "missingFrac": {**{k: round(v, 4) for k, v in meta["staticMissingFrac"].items() if v > 0},
                                       **{k: round(v, 4) for k, v in meta["dynamicMissingFrac"].items() if v > 0 and k != "detection_hhmm"}}})
    # example records from three events with different fuels/years
    picks = [e["event"] for e in sorted(events, key=lambda e: -e["finalDetectedAreaKm2"])[:3]]
    from pyproj import Transformer
    for key in picks:
        z = np.load(dataset.PILOT / f"{key.replace('/', '_')}.npz")
        ev = dataset.load_event(dataset.PILOT / f"{key.replace('/', '_')}.npz")
        tr = Transformer.from_crs(str(z["crs"]), 4326, always_xy=True)
        t = z["transform"]
        ts = [int(v) for v in ev.pairs if ev.x["active_fire"][v].sum() > 0]
        tsel = ts[len(ts) // 2]
        front = np.argwhere((ev.x["active_fire"][tsel] > 0))
        back = np.argwhere(ev.x["active_fire"][tsel] == 0)
        cells = [tuple(front[i]) for i in rng.choice(len(front), 3, replace=False)] + \
                [tuple(back[i]) for i in rng.choice(len(back), 2, replace=False)]
        for y, x in cells:
            lon, lat = tr.transform(t[2] + (x + 0.5) * t[0], t[5] + (y + 0.5) * t[4])
            rec = {"eventId": key, "date": ev.days[tsel].isoformat(), "dayIndex": tsel, "row": int(y), "col": int(x),
                   "lon": round(lon, 5), "lat": round(lat, 5), "crs": str(z["crs"]), "fields": {}, "missing": [],
                   "target": {"activeFireNextDay": int(ev.x["active_fire"][tsel + 1][y, x] > 0),
                              "date": ev.days[tsel + 1].isoformat()},
                   "waterBarrier": bool(ev.blocked[y, x])}
            for name in CHANNELS:
                if name not in ev.x:
                    continue
                a = ev.x[name]
                v = a[tsel][y, x] if a.ndim == 3 else a[y, x]
                if np.isfinite(v):
                    rec["fields"][name] = round(float(v), 4)
                else:
                    rec["fields"][name] = None
                    rec["missing"].append(name)
            records.append(rec)
    OUT.mkdir(parents=True, exist_ok=True)
    write_json(OUT / "manifest.json", {
        "schema": "wildfire-pilot-manifest/v1", "createdAt": utcnow(), "events": events,
        "eventCount": len(events), "grid": "per-event WildfireSpreadTS grid, EPSG:32610, 375 m nominal",
        "time": "daily; inputs for day t, target = VIIRS detections on day t+1 (consecutive days only)",
        "channels": {k: {"units": u, "source": s, "provenance": pv, "resampling": r} for k, (u, s, pv, r) in CHANNELS.items()},
        "missingValues": "NaN in float channels; derived validity mask per channel; detections NaN = no detection (cloud not separated)",
        "rawDataLocation": "data/pipeline/ (ignored by Git); rebuild with python -m pipeline.run_all"})
    write_json(OUT / "example-records.json", {"schema": "wildfire-pilot-records/v1", "createdAt": utcnow(),
                                              "units": {k: v[0] for k, v in CHANNELS.items()}, "records": records})
    print(len(events), "events;", len(records), "example records")


if __name__ == "__main__":
    main()
