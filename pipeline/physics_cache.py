"""Precompute physical-baseline arrival times for every usable event day.

For each aligned event and each day t with day-t detections and a
consecutive day t+1, stores arrival minutes (float32, inf = not reached
within 48 h) from all day-t active pixels for:
  app        the simulator's exploratory solver (port)
  rothermel  Rothermel surface spread (consumed cells excluded)
and the dead-fuel-moisture state series used by the Rothermel baseline:
  fm10_state 10-h timelag model driven by daily EMC and precipitation,
             initialised at the first event day's EMC.

Usage: python -m pipeline.physics_cache [--workers 6]
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor

import numpy as np

from .common import DATA

OUT = DATA / "physics"
HORIZON_MIN = 48 * 60


def fm10_series(x):
    from .fuel_state import daily_emc, step_dead_moisture
    emc = daily_emc(x["tmax_c"], x["tmin_c"], x["rh_min_pct"], x["rh_max_pct"])
    out = np.empty_like(emc, dtype=np.float32)
    out[0] = emc[0]
    for t in range(1, emc.shape[0]):
        out[t] = step_dead_moisture(out[t - 1], emc[t], "10h", dt_h=24.0, precip_mm=np.nan_to_num(x["precip_mm"][t]))
    return out


def one(path):
    from . import baselines, dataset
    ev = dataset.load_event(path)
    dest = OUT / path.name
    if dest.exists():
        return path.name, "cached"
    T, (H, W) = len(ev.days), ev.blocked.shape
    fm10 = fm10_series(ev.x)
    app = np.full((T, H, W), np.inf, np.float32)
    rot = np.full((T, H, W), np.inf, np.float32)
    ts = [int(t) for t in ev.pairs if ev.x["active_fire"][t].sum() > 0]
    for t in ts:
        a = baselines.app_arrival(ev, t)
        r = baselines.rothermel_arrival(ev, t, fm10_state=fm10[t])
        app[t] = np.where(a <= HORIZON_MIN, a, np.inf)
        rot[t] = np.where(r <= HORIZON_MIN, r, np.inf)
    OUT.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".part.npz")
    np.savez_compressed(tmp, app=app, rothermel=rot, fm10_state=fm10, pairs=np.array(ts, np.int32))
    tmp.replace(dest)
    return path.name, len(ts)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--workers", type=int, default=6)
    a = p.parse_args()
    import json
    status_path = DATA / "run_status.json"
    status = json.loads(status_path.read_text(encoding="utf8")) if status_path.exists() else {}
    ready = {k.replace("/", "_") for k, v in status.items() if isinstance(v.get("align"), dict) and v["align"].get("ok")}
    # only events whose alignment finished (never read a file that is still being written)
    paths = [p for p in sorted((DATA / "pilot").glob("*.npz")) if p.stem in ready]
    with ProcessPoolExecutor(max_workers=a.workers) as pool:
        for name, n in pool.map(one, paths):
            print(name, n, flush=True)


if __name__ == "__main__":
    main()
