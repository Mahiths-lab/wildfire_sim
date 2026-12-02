"""Export held-out evaluation results and replay files for the app's Evaluation tab.

Writes public/data/pilot/index.json (summary metrics copied from the
evaluation results, notes, source credits) and one compact file per selected
2021 test event: hillshade (uint8), water barrier, and for each forecast day
the observed detections, burned-so-far, next-day detections, the NIROPS
perimeter (if flown) and binary forecasts from each model. Masks are
run-length encoded; no raw source rasters or the unlicensed moisture
reanalysis are redistributed.

Usage: python -m pipeline.export_app [--events 3]
"""
from __future__ import annotations

import argparse
import base64
import json

import numpy as np

from . import baselines, dataset
from .common import DATA, ROOT, utcnow, write_json
from .evaluate import PERIM, PHYS, RES, Store, make_model, net_predictor, usable_pairs

OUT = ROOT / "public" / "data" / "pilot"
SCHEMA = "wildfire-pilot-evaluation/v1"
SOURCES = [
    "WildfireSpreadTS, Gerard, Zhao & Sullivan (2023), Zenodo 8006177, CC BY 4.0 (VIIRS VNP14IMG detections, GRIDMET, GFS, SRTM, MODIS, VIIRS VNP13A1)",
    "LANDFIRE LF2016 Remap fuels and annual disturbance (U.S. DOI / USDA)",
    "gridMET, Abatzoglou (2013), University of Idaho",
    "NIROPS perimeters, Magstadt et al., Mendeley Data 10.17632/95rj5d379g.2, CC BY 4.0",
    "FEDS California, Chen et al. (2022), figshare 10.6084/m9.figshare.c.5601537",
    "Scott & Burgan (2005) RMRS-GTR-153 fuel-model parameters",
    "Dead fuel moisture reanalysis, Farguell et al. (2024), used locally for evaluation only",
]
NOTES = {
    "metrics": "Targets are 375 m VIIRS active-fire detections; cloud and smoke cause missed detections, so negatives can be unobserved fire.",
    "ablations": "Each row is a CNN trained from scratch with only the listed input groups (seed 0). Differences smaller than the spread between seeds of the full model should not be interpreted.",
    "supervision": [
        "Supervised: next-day fire state (VIIRS detections) — every learned model is trained and scored on it.",
        "Independently evaluated: cumulative footprint against NIROPS airborne-infrared perimeters (2021) and FEDS perimeters (2018–2020).",
        "Physical assumption, not learned: remaining fuel. Burned, inactive cells are treated as consumed; no fuel-consumption measurements exist for these fires.",
        "Physical model, checked against a modelled reference: dead fuel moisture (timelag update vs a RAWS-assimilated reanalysis). Never trained from fire masks.",
        "Not modelled: live fuel moisture (assumed 60 % herb / 90 % woody in the Rothermel baseline); no co-located observations were obtainable.",
        "Not supported: urban/structure-to-structure spread. Structure-damage records have no time of ignition, so the evaluation is wildland-only.",
        "Learned inputs: the CNN received weather, terrain, fuels and moisture channels only in the runs whose ablation row lists them.",
    ],
}


def rle(mask):
    a = np.asarray(mask, np.uint8).ravel()
    if a.size == 0:
        return []
    change = np.flatnonzero(np.diff(a)) + 1
    starts = np.r_[0, change]
    lens = np.diff(np.r_[starts, a.size])
    out = np.empty(2 * len(starts), np.int64)
    out[0::2], out[1::2] = a[starts], lens
    return out.tolist()


def hillshade(elev, cell=375.0):
    z = np.nan_to_num(elev, nan=float(np.nanmean(elev)))
    gy, gx = np.gradient(z, cell)
    slope = np.arctan(np.hypot(gx, gy))
    aspect = np.arctan2(-gx, gy)
    az, alt = np.radians(315), np.radians(45)
    hs = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    return (150 + 90 * np.clip(hs, 0, 1)).astype(np.uint8)


def load_cnn():
    import torch
    ck = torch.load(RES / "cnn_all_seed0.pt", weights_only=False)
    info = ck["info"]
    m = make_model("cnn", len(info["channels"]))
    m.load_state_dict(ck["state"])
    m.eval()
    stats = {k: tuple(v) for k, v in info["normStats"].items()}
    return net_predictor(m, info["featureNames"], stats), ck["threshold"], ck["rothermelHorizonH"], ck["appHorizonH"]


def pick_events(results, store, n):
    ranked = []
    for k in results["eventIds"]["test"]:
        ev = store.get(k)
        nir = int(ev.perim.get("nirops_observed", np.zeros(1, bool)).sum())
        final = int((ev.x["burned_so_far"][-1] > 0).sum())
        ranked.append((nir > 0, final, k))
    ranked.sort(reverse=True)
    return [k for _, _, k in ranked[:n]]


def export_event(k, store, cnn, th, h_rot, h_app):
    ev = store.get(k)
    burned_last = ev.x["burned_so_far"][-1] > 0
    ys, xs = np.where(burned_last)
    pad = 12
    y0, y1 = max(0, ys.min() - pad), min(burned_last.shape[0], ys.max() + pad + 1)
    x0, x1 = max(0, xs.min() - pad), min(burned_last.shape[1], xs.max() + pad + 1)
    sl = (slice(y0, y1), slice(x0, x1))
    H, W = y1 - y0, x1 - x0
    z = np.load(dataset.PILOT / f"{k.replace('/', '_')}.npz")
    from rasterio.transform import Affine
    from pyproj import Transformer
    t = Affine(*z["transform"][:6]) * Affine.translation(x0, y0)
    tr = Transformer.from_crs(str(z["crs"]), 4326, always_xy=True)
    corners = [list(tr.transform(*(t * (cx, cy)))) for cx, cy in ((0, 0), (W, 0), (W, H), (0, H))]
    frames = []
    names = json.loads((PERIM / f"{k.replace('/', '_')}.json").read_text(encoding="utf8")) if (PERIM / f"{k.replace('/', '_')}.json").exists() else {}
    for ti in usable_pairs(ev):
        nir = None
        if "nirops_observed" in ev.perim and ev.perim["nirops_observed"][ti + 1]:
            nir = rle(ev.perim["nirops_perimeter"][ti + 1][sl] > 0)
        app = baselines.score_from_arrival(ev.phys["app"][ti], ev, ti, h_app) >= baselines.threshold_for(h_app)
        rot = baselines.score_from_arrival(ev.phys["rothermel"][ti], ev, ti, h_rot) >= baselines.threshold_for(h_rot)
        cnnb = cnn(ev, ti) >= th
        frames.append({"t": ti, "day": ev.days[ti].isoformat(), "nextDay": ev.days[ti + 1].isoformat(),
                       "observed": rle(ev.x["active_fire"][ti][sl] > 0), "burned": rle(ev.x["burned_so_far"][ti][sl] > 0),
                       "nextObserved": rle(ev.x["active_fire"][ti + 1][sl] > 0), "nirops": nir,
                       "forecasts": {"app": rle(app[sl]), "rothermel": rle(rot[sl]), "cnn": rle(cnnb[sl])}})
    nir_names = sorted({n for v in names.get("sources", {}).get("nirops", {}).get("incidentsByDay", {}).values() for n in v})
    label_names = names.get("sources", {}).get("nirops", {}).get("names", [])
    label = f"{k} · {ev.days[0]}–{ev.days[-1]}" + (f" · NIROPS: {', '.join(label_names[:3])}" if label_names else "")
    out = {"schema": SCHEMA, "id": k, "label": label, "shape": [int(H), int(W)], "crs": str(z["crs"]),
           "transform": list(t)[:6], "cornersLonLat": corners, "pixelAreaKm2": dataset.pixel_area_km2(ev.meta),
           "hillshade": base64.b64encode(hillshade(ev.x["elevation_m"][sl]).tobytes()).decode(),
           "water": rle(ev.blocked[sl]), "frames": frames, "niropsIncidents": nir_names,
           "thresholds": {"cnn": th, "rothermelHorizonH": h_rot, "appHorizonH": h_app}}
    name = f"{k.replace('/', '_')}.json"
    (OUT / name).write_text(json.dumps(out, separators=(",", ":")), encoding="utf8")
    return {"id": k, "label": label, "file": name, "days": len(frames), "bytes": (OUT / name).stat().st_size}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--events", type=int, default=3)
    p.add_argument("--ids", nargs="*", default=["2021/fire_25294714", "2021/fire_25410700", "2021/fire_25548047"],
                   help="test events to replay (default: Dixie, Caldor, KNP Complex — north, central, south Sierra)")
    a = p.parse_args()
    results = json.loads((RES / "results.json").read_text(encoding="utf8"))
    store = Store(results["eventIds"]["test"], keep=[])
    cnn, th, h_rot, h_app = load_cnn()
    OUT.mkdir(parents=True, exist_ok=True)
    chosen = [k for k in a.ids if k in results["eventIds"]["test"]] or pick_events(results, store, a.events)
    for old in OUT.glob("2*.json"):
        old.unlink()  # remove replays from earlier exports
    events = [export_event(k, store, cnn, th, h_rot, h_app) for k in chosen]
    summary = {k: results[k] for k in ("events", "pairs", "target", "ablations", "rollout", "moisture", "observationAgreement") if k in results}
    summary["models"] = {k: {kk: v[kk] for kk in ("test", "testNew", "ci", "ciNew", "perimeter", "threshold", "fit") if kk in v}
                         for k, v in results["models"].items()}
    summary["notes"] = NOTES
    write_json(OUT / "index.json", {"schema": SCHEMA, "createdAt": utcnow(), "sources": SOURCES, "summary": summary, "events": events})
    print(events)


if __name__ == "__main__":
    main()
