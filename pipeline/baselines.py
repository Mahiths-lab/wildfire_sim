"""Transparent baselines for next-day active fire (and multi-day rollouts).

persistence      day t+1 active fire = day t active fire (no growth).
app_solver       port of lib/fire-model.mjs `buildArrivalTimes`, the simulator's
                 existing exploratory weather/slope travel-time model, with its
                 constants and default user settings (fuel density 65 %, "fuel
                 moisture" 12 %), run from all day-t active pixels on the 375 m
                 grid. Evaluated as-is with a 24 h horizon ("app_solver") and
                 with a horizon fitted on training events ("app_solver_fit").
rothermel        Rothermel surface spread from LANDFIRE FBFM40 parameters,
                 modelled dead fuel moisture, assumed live moisture, gridMET wind
                 and SRTM slope. One parameter, the effective burning period per
                 day, is fitted on training events. Previously burned, inactive
                 cells are treated as consumed (no re-entry).
All use day-t inputs only. Water cells (LANDFIRE NB8) block spread.
Scores: arrival time is turned into a monotone score exp(-arrival/horizon) so
threshold-free ranking metrics (AP) can be computed; F1/IoU use the horizon.
"""
from __future__ import annotations

import numpy as np

from . import spread

HORIZONS_H = [0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24, 36, 48]  # physics cache stores arrivals up to 48 h


def persistence(ev, t):
    return ev.x["active_fire"][t].astype(np.float32)


def app_arrival(ev, t, seeds=None):
    seeds = (ev.x["active_fire"][t] > 0) if seeds is None else seeds
    return spread.travel_times(spread.app_solver_speeds(ev.x, t), ev.blocked, seeds)


def rothermel_arrival(ev, t, seeds=None, burned=None, fm10_state=None):
    x = ev.x
    active = (x["active_fire"][t] > 0) if seeds is None else seeds
    burned = (x["burned_so_far"][t] > 0) if burned is None else burned
    consumed = burned & ~active
    return spread.travel_times(spread.rothermel_speeds(x, t, consumed=consumed, fm10_state=fm10_state),
                               ev.blocked | consumed, active)


def score_from_arrival(arr, ev, t, horizon_h, seeds=None):
    """Score for active fire on day t+1: 1 for current activity, exp(-arrival/horizon)
    for cells the model reaches (excluding previously burned, inactive cells)."""
    active = (ev.x["active_fire"][t] > 0) if seeds is None else seeds
    burned = ev.x["burned_so_far"][t] > 0
    arr = np.asarray(arr, np.float32)
    s = np.where(np.isfinite(arr), np.exp(-arr / (horizon_h * 60.0)), 0.0)
    s = np.where(burned & ~active, 0.0, s)
    s = np.where(active, 1.0, s)
    return np.where(ev.blocked, 0.0, s).astype(np.float32)


def threshold_for(horizon_h):
    """Score at which arrival == horizon (exp(-1))."""
    return float(np.exp(-1.0)) - 1e-6
