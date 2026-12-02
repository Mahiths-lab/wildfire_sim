"""Graph travel-time spread on the 375 m event grid (SciPy Dijkstra).

Both physical baselines use the same 8-neighbour graph and the simulator's
corner rule (a diagonal move is not allowed past a blocked orthogonal cell).
Weather is constant within a daily step, so a static graph per day is exact.

app_solver_speeds : a faithful port of lib/fire-model.mjs speeds (source-cell
                    based, the app's constants and default user settings).
rothermel_speeds  : Rothermel head-fire ROS projected on each move direction
                    (wind component and uphill slope along the move; a
                    cosine-projection approximation, not an elliptical fire
                    shape). Travel time uses half a cell at the source ROS and
                    half at the destination ROS, so non-burnable or consumed
                    cells cannot be entered.
"""
from __future__ import annotations

import math

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra

from . import rothermel

CELL_M = 375.0
DIRS = [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]


def _shift(a, dy, dx, fill):
    out = np.full_like(a, fill)
    H, W = a.shape
    ys, yd = (slice(dy, H), slice(0, H - dy)) if dy >= 0 else (slice(0, H + dy), slice(-dy, H))
    xs, xd = (slice(dx, W), slice(0, W - dx)) if dx >= 0 else (slice(0, W + dx), slice(-dx, W))
    out[yd, xd] = a[ys, xs]
    return out  # out[y,x] = a[y+dy, x+dx]


def travel_times(times_per_dir, blocked, seeds):
    """times_per_dir[k][y,x]: minutes to move from (y,x) to its neighbour in DIRS[k]
    (inf = impossible). Returns arrival minutes from the seed cells."""
    H, W = blocked.shape
    idx = np.arange(H * W).reshape(H, W)
    rows, cols, vals = [], [], []
    for k, (dy, dx) in enumerate(DIRS):
        t = times_per_dir[k].copy()
        dest_blocked = _shift(blocked, dy, dx, True)
        t[dest_blocked | blocked] = np.inf
        if dy and dx:
            t[_shift(blocked, 0, dx, True) | _shift(blocked, dy, 0, True)] = np.inf
        ok = np.isfinite(t) & (t > 0)
        ys, xs = np.where(ok)
        rows.append(idx[ys, xs])
        cols.append(idx[ys + dy, xs + dx])
        vals.append(t[ys, xs])
    g = csr_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(H * W, H * W))
    src = np.flatnonzero(seeds.ravel() & ~blocked.ravel())
    if src.size == 0:
        return np.full((H, W), np.inf)
    d = dijkstra(g, directed=True, indices=src, min_only=True)
    return d.reshape(H, W)


def app_solver_speeds(x, t, density=65.0, moisture=12.0):
    """Per-direction minutes for the simulator's exploratory solver (port)."""
    ws = np.nan_to_num(x["wind_speed_ms"][t], nan=float(np.nanmean(x["wind_speed_ms"][t])) if np.isfinite(x["wind_speed_ms"][t]).any() else 0.0)
    wd = np.nan_to_num(x["wind_from_deg"][t], nan=0.0)
    tc = np.nan_to_num(x["tmax_c"][t], nan=20.0)
    rh = np.nan_to_num(x["rh_min_pct"][t], nan=30.0)
    elev = np.nan_to_num(x["elevation_m"], nan=0.0)
    dry = max(0.04, (1 - moisture / 100) ** 2) * (0.45 + 0.55 * (1 - rh / 100))
    base = (10 + np.maximum(0.0, tc - 10) * 0.18) * (density / 65) * dry  # m/min
    rad = np.deg2rad(wd + 180)
    vx, vy = np.sin(rad), -np.cos(rad)  # toward; grid rows increase southward like the app's y
    wf = np.minimum(1.7, ws * 3.6 / 26)
    out = []
    for dy, dx in DIRS:
        dist = math.hypot(dx * CELL_M, dy * CELL_M)
        align = (dx * CELL_M * vx + dy * CELL_M * vy) / dist
        slope = (_shift(elev, dy, dx, np.nan) - elev) / dist
        sf = np.exp(np.clip(3 * np.nan_to_num(slope), math.log(0.5), math.log(2)))
        speed = base * np.exp(wf * align) * sf
        out.append(np.where(speed > 0, dist / np.maximum(speed, 0.01), np.inf))
    return out


def rothermel_inputs(x, t, fm10_state=None):
    """Dead moisture by class (percent): 1-h from afternoon EMC estimate; 10-h
    from the supplied state (timelag model) or the EMC estimate; 100-h gridMET."""
    m1 = np.nan_to_num(x["fm1h_emc_est_pct"][t], nan=6.0)
    m10 = np.nan_to_num(fm10_state if fm10_state is not None else x["fm1h_emc_est_pct"][t] + 1.0, nan=7.0)
    m100 = np.nan_to_num(x["fm100_pct"][t], nan=8.0)
    return m1, m10, m100


def rothermel_speeds(x, t, consumed=None, fm10_state=None):
    code = np.nan_to_num(x["fbfm40_majority"], nan=0).astype(int)
    if consumed is not None:
        code = np.where(consumed, 0, code)  # consumed fine fuel: treated as non-burnable this step
    m1, m10, m100 = rothermel_inputs(x, t, fm10_state)
    ws = np.nan_to_num(x["wind_speed_ms"][t], nan=0.0)
    wd = np.nan_to_num(x["wind_from_deg"][t], nan=0.0)
    waf = rothermel.wind_adjustment(rothermel.DEPTH[np.clip(code, 0, 255)], x["lf_cc"], x["lf_ch"], x["lf_cbh"])
    u_mid = ws / 1.15 * 196.85 * waf  # 10 m -> 20 ft (÷1.15), m/s -> ft/min, then WAF
    rad = np.deg2rad(wd + 180)
    vx, vy = np.sin(rad), -np.cos(rad)
    elev = np.nan_to_num(x["elevation_m"], nan=0.0)
    out = []
    for dy, dx in DIRS:
        dist = math.hypot(dx * CELL_M, dy * CELL_M)
        ux, uy = dx * CELL_M / dist, dy * CELL_M / dist
        u_par = np.maximum(0.0, u_mid * (ux * vx + uy * vy))
        tan = np.maximum(0.0, np.nan_to_num((_shift(elev, dy, dx, np.nan) - elev) / dist))
        ros_src, _ = rothermel.rate_of_spread(code, m1, m10, m100, u_par, tan)
        ros_dst = _shift(ros_src, dy, dx, 0.0)  # destination's ROS in the same direction
        with np.errstate(divide="ignore"):
            tt = 0.5 * dist / ros_src + 0.5 * dist / ros_dst
        out.append(np.where((ros_src > 0) & (ros_dst > 0), tt, np.inf))
    return out
