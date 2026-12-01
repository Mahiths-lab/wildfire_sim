"""Rothermel (1972) surface rate of spread with Albini (1976) refinements.

A transparent physical baseline. Inputs per pixel are the Scott & Burgan
(2005) parameters of the LANDFIRE FBFM40 class (assigned parameters, not
measurements), dead fuel moisture by size class, live fuel moisture
(ASSUMED; no co-located observations), midflame wind and slope.

Units follow the original model (lb, ft, BTU, min) internally; results are
converted to m/min. Equations: Rothermel (1972) INT-115; Albini (1976)
INT-30; dynamic-model curing from Scott & Burgan (2005); wind adjustment
factor from Andrews (2012) RMRS-GTR-266.

Assumptions (stated, not fitted):
  * live herbaceous moisture 60 %, live woody moisture 90 % (late-season
    California values used for scenario defaults; real values vary widely)
  * 10-h and 100-h SAV = 109 and 30 ft^-1; particle density 32 lb/ft^3;
    total mineral 5.55 %, effective mineral 1 %; heat content 8000 BTU/lb
  * the wind limit (U <= 0.9 I_R) is applied
"""
from __future__ import annotations

import numpy as np

from .fuel_models import MODELS

KG_M2_TO_LB_FT2 = 0.204816
M_TO_FT = 3.28084
FT_TO_M = 0.3048
LIVE_HERB_ASSUMED_PCT = 60.0
LIVE_WOODY_ASSUMED_PCT = 90.0

_ST, _SE, _RHO_P, _HEAT = 0.0555, 0.010, 32.0, 8000.0


def _class_table():
    """Arrays indexed by FBFM40 code (0..255): loads (lb/ft2), SAV (1/ft), depth (ft), Mx (fraction)."""
    w = np.zeros((256, 5))
    sav = np.ones((256, 5))
    depth = np.zeros(256)
    mx = np.zeros(256)
    dyn = np.zeros(256, bool)
    for code, m in MODELS.items():
        w[code] = [m["load_1h_kg_m2"], m["load_10h_kg_m2"], m["load_100h_kg_m2"],
                   m["load_live_herb_kg_m2"], m["load_live_woody_kg_m2"]]
        w[code] *= KG_M2_TO_LB_FT2
        sav1 = m["sav_1h_per_m"] / M_TO_FT
        sav[code] = [sav1, 109.0, 30.0, _SAV_LIVE[code][0], _SAV_LIVE[code][1]]
        depth[code] = m["depth_m"] * M_TO_FT
        mx[code] = m["dead_extinction_moisture_pct"] / 100.0
        dyn[code] = m["dynamic"]
    return w, sav, depth, mx, dyn


# live herb / live woody SAV (1/ft) from Scott & Burgan; 9999 marks "no fuel"
from .fuel_models import _CSV as _SB_CSV, _GROUP_BASE  # noqa: E402

_SAV_LIVE = {}
for _line in _SB_CSV.splitlines():
    _c = _line.split(",")
    _SAV_LIVE[_GROUP_BASE[_c[0][:2]] + int(_c[0][2:])] = (float(_c[8]), float(_c[9]))

W0, SAV, DEPTH, MX_DEAD, DYNAMIC = _class_table()


def rate_of_spread(code, m1, m10, m100, wind_mid_ftmin, slope_tan, mherb=LIVE_HERB_ASSUMED_PCT,
                   mwoody=LIVE_WOODY_ASSUMED_PCT):
    """Vectorised head-fire ROS (m/min) and no-wind/no-slope ROS (m/min).

    code: FBFM40 integer array; moistures in percent of dry mass; wind is the
    midflame wind component in the spread direction (ft/min, >=0); slope_tan is
    tan(slope) in the spread direction (>=0 uphill; downhill treated as 0).
    Non-burnable or unknown codes return 0.
    """
    code = np.asarray(code).astype(int)
    shape = code.shape
    c = np.clip(code.ravel(), 0, 255)
    w = W0[c].copy()
    sav = SAV[c]
    delta = DEPTH[c]
    mxd = MX_DEAD[c]
    M = np.stack([np.ravel(np.broadcast_to(m1, shape)), np.ravel(np.broadcast_to(m10, shape)),
                  np.ravel(np.broadcast_to(m100, shape)),
                  np.ravel(np.broadcast_to(mherb, shape)), np.ravel(np.broadcast_to(mwoody, shape))], 1) / 100.0
    # dynamic models: herbaceous curing transfers load from live herb to dead (1-h SAV class)
    mh = M[:, 3]
    cured = np.clip((1.20 - mh) / 0.90, 0, 1) * DYNAMIC[c]
    transfer = w[:, 3] * cured
    w[:, 3] -= transfer
    # cured herb is tracked as a sixth "dead herb" class with herb SAV and 1-h moisture
    w = np.concatenate([w, transfer[:, None]], 1)
    sav = np.concatenate([sav, sav[:, 3:4]], 1)
    M = np.concatenate([M, M[:, 0:1]], 1)
    dead = np.array([True, True, True, False, False, True])
    burnable = (delta > 0) & (w.sum(1) > 0)
    delta_s = np.where(burnable, delta, 1.0)

    A = sav * w / _RHO_P
    A_dead = (A * dead).sum(1)
    A_live = (A * ~dead).sum(1)
    A_tot = A_dead + A_live
    with np.errstate(divide="ignore", invalid="ignore"):
        f_ij = np.where(dead, A / np.maximum(A_dead, 1e-12)[:, None], A / np.maximum(A_live, 1e-12)[:, None])
        f_dead = A_dead / np.maximum(A_tot, 1e-12)
        f_live = A_live / np.maximum(A_tot, 1e-12)
        sig_dead = (f_ij * sav * dead).sum(1)
        sig_live = (f_ij * sav * ~dead).sum(1)
        sigma = f_dead * sig_dead + f_live * sig_live
        rho_b = w.sum(1) / delta_s
        beta = rho_b / _RHO_P
        beta_op = 3.348 * sigma ** -0.8189
        ratio = beta / beta_op
        gmax = sigma ** 1.5 / (495.0 + 0.0594 * sigma ** 1.5)
        a_exp = 133.0 * sigma ** -0.7913
        gamma = gmax * ratio ** a_exp * np.exp(a_exp * (1 - ratio))
        wn = w * (1 - _ST)
        wn_dead = (f_ij * wn * dead).sum(1)
        wn_live = (f_ij * wn * ~dead).sum(1)
        # moisture of extinction for live fuels (Albini 1976)
        e_dead = w * np.exp(-138.0 / sav) * dead
        e_live = w * np.exp(-500.0 / sav) * ~dead
        mf_dead = (e_dead * M).sum(1) / np.maximum(e_dead.sum(1), 1e-12)
        wprime = e_dead.sum(1) / np.maximum(e_live.sum(1), 1e-12)
        mx_live = np.maximum(2.9 * wprime * (1 - mf_dead / np.maximum(mxd, 1e-6)) - 0.226, mxd)
        md = (f_ij * M * dead).sum(1)
        ml = (f_ij * M * ~dead).sum(1)

        def damp(m, mx):
            r = np.clip(m / np.maximum(mx, 1e-6), 0, 1)
            return np.where(r >= 1, 0.0, 1 - 2.59 * r + 5.11 * r ** 2 - 3.52 * r ** 3)  # exactly 0 at extinction

        eta_s = 0.174 * _SE ** -0.19
        ir = gamma * _HEAT * eta_s * (wn_dead * damp(md, mxd) + np.where(A_live > 0, wn_live * damp(ml, mx_live), 0))
        xi = np.exp((0.792 + 0.681 * sigma ** 0.5) * (beta + 0.1)) / (192.0 + 0.2595 * sigma)
        qig = 250.0 + 1116.0 * M
        eps = np.exp(-138.0 / sav)
        sink = rho_b * (f_dead * (f_ij * eps * qig * dead).sum(1) + f_live * (f_ij * eps * qig * ~dead).sum(1))
        r0 = ir * xi / np.maximum(sink, 1e-12)
        C = 7.47 * np.exp(-0.133 * sigma ** 0.55)
        B = 0.02526 * sigma ** 0.54
        E = 0.715 * np.exp(-3.59e-4 * sigma)
        U = np.minimum(np.ravel(np.broadcast_to(wind_mid_ftmin, shape)), 0.9 * ir)
        phi_w = C * np.maximum(U, 0) ** B * ratio ** -E
        tan = np.maximum(np.ravel(np.broadcast_to(slope_tan, shape)), 0)
        phi_s = 5.275 * beta ** -0.3 * tan ** 2
        ros = r0 * (1 + phi_w + phi_s)
    ok = burnable & np.isfinite(ros)
    ros = np.where(ok, ros, 0.0) * FT_TO_M
    r0 = np.where(ok, r0, 0.0) * FT_TO_M
    return ros.reshape(shape), r0.reshape(shape)


def wind_adjustment(depth_ft, cc_pct, ch_m, cbh_m):
    """Andrews (2012) WAF: unsheltered from fuel-bed depth, sheltered from canopy."""
    H = np.maximum(depth_ft, 0.1)
    unsh = 1.83 / np.log((20 + 0.36 * H) / (0.13 * H))
    chf = np.maximum(np.nan_to_num(ch_m) * M_TO_FT, 1.0)
    crown_ratio = np.clip((np.nan_to_num(ch_m) - np.nan_to_num(cbh_m)) / np.maximum(np.nan_to_num(ch_m), 1e-3), 0, 1)
    f = np.nan_to_num(cc_pct) / 100.0 * crown_ratio / 3.0
    sh = 0.555 / (np.sqrt(np.maximum(f, 1e-6) * chf) * np.log((20 + 0.36 * chf) / (0.13 * chf)))
    return np.where(f > 0.05, sh, unsh)
