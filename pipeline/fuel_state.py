"""Physically motivated state updates for dead fuel moisture and remaining fuel.

These are transparent assumptions, NOT learned from fuel-moisture or
consumption measurements (none are co-located with the pilot fires).

Dead fuel moisture (timelag model, Fosberg/NFDRS concept):
    m(t+dt) = EMC + (m(t) - EMC) * exp(-dt / tau)
with tau = 1, 10, 100, 1000 h for the size classes. Daily EMC is a weighted
mix of afternoon (tmax, rh_min) and night (tmin, rh_max) EMC (Simard 1968).
Rain resets toward a wetted value with a simple cap. Moisture is % of dry
mass and is not clipped to 100.

Consistency check (model vs model): the 100-h update can be compared with
gridMET's fm100 product. Agreement shows the update behaves like the NFDRS
model; it is not validation against field measurements.

Remaining surface fuel:
    remaining = nominal_load * (1 - consumption_fraction * burned)
nominal_load is the Scott & Burgan class load (kg m-2). The default
consumption fraction per class (1-h 1.0, 10-h 0.9, 100-h 0.6, live 0.8) is an
assumption in the spirit of FOFEM-type ranges; there is no consumption
observation in the pilot data to fit it. Remaining fuel is always >= 0.
"""
from __future__ import annotations

import numpy as np

from .align import emc_simard

TAU_H = {"1h": 1.0, "10h": 10.0, "100h": 100.0, "1000h": 1000.0}
CONSUMPTION = {"1h": 1.0, "10h": 0.9, "100h": 0.6, "live": 0.8}


def daily_emc(tmax_c, tmin_c, rh_min, rh_max, day_weight=0.5):
    f = lambda c: np.asarray(c, dtype=np.float32) * 9 / 5 + 32  # float32 even if inputs are float16
    day = emc_simard(f(tmax_c), np.asarray(rh_min, dtype=np.float32))
    night = emc_simard(f(tmin_c), np.asarray(rh_max, dtype=np.float32))
    return day_weight * day + (1 - day_weight) * night


def step_dead_moisture(m, emc, cls="100h", dt_h=24.0, precip_mm=0.0, wet_cap=35.0):
    m = np.asarray(m, dtype=np.float64)
    nxt = emc + (m - emc) * np.exp(-dt_h / TAU_H[cls])
    rain = np.asarray(precip_mm) > 0.5
    if np.any(rain):
        # Wetting: move part of the way toward wet_cap, scaled by rain amount
        # and by how quickly the class responds. A simplification of NFDRS.
        frac = np.clip(np.asarray(precip_mm) / 25.0, 0, 1) * (1 - np.exp(-dt_h / TAU_H[cls]))
        nxt = np.where(rain, nxt + (wet_cap - nxt) * frac, nxt)
    return np.maximum(nxt, 0.0)


def remaining_load(loads: dict, burned_fraction):
    """loads: dict of class -> kg m-2 arrays; burned_fraction in [0,1]."""
    b = np.clip(np.nan_to_num(burned_fraction), 0, 1)
    out = {}
    for k, v in loads.items():
        c = CONSUMPTION["live" if k.startswith("live") else k]
        out[k] = np.maximum(np.asarray(v) * (1 - c * b), 0.0)
    return out


def check_fm100(events):
    """Compare the 100-h timelag update with gridMET fm100, one day ahead."""
    model, persist, n = [], [], 0
    for ev in events:
        x = ev.x
        for t in range(x["fm100_pct"].shape[0] - 1):
            if (ev.days[t + 1] - ev.days[t]).days != 1:
                continue
            emc = daily_emc(x["tmax_c"][t + 1], x["tmin_c"][t + 1], x["rh_min_pct"][t + 1], x["rh_max_pct"][t + 1])
            pred = step_dead_moisture(x["fm100_pct"][t], emc, "100h", precip_mm=x["precip_mm"][t + 1])
            ref, prev = x["fm100_pct"][t + 1], x["fm100_pct"][t]
            ok = np.isfinite(pred) & np.isfinite(ref) & np.isfinite(prev)
            model.append(np.abs(pred[ok] - ref[ok]))
            persist.append(np.abs(prev[ok] - ref[ok]))
            n += 1
    m = np.concatenate(model) if model else np.array([])
    p = np.concatenate(persist) if persist else np.array([])
    return {"pairs": n, "pixels": int(m.size),
            "timelag_mae_pct": float(m.mean()) if m.size else None,
            "persistence_mae_pct": float(p.mean()) if p.size else None,
            "note": "model-vs-model consistency with gridMET fm100; not field validation"}
