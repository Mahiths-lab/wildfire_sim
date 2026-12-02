"""Train and evaluate next-day fire models on whole-event splits.

Scoring domain: pixels within ~10 km (27 cells) of the day-t fire. Detections
farther away are new ignitions no model here can forecast; their count is
reported per model ("domain").

Run order (after pipeline.run_all and pipeline.physics_cache):
    python -m pipeline.evaluate splits
    python -m pipeline.evaluate run [--epochs 8] [--seeds 3] [--quick]

Splits: events whose windows are within 60 km and whose date ranges are within
30 days are grouped (overlapping patches never cross splits). Test = every
group containing a 2021 event (temporal hold-out); validation = a fixed 20 %
of the remaining 2018–2020 groups (sha1 of the group id); training = rest.

Prediction setting: issued at the end of local day t from day-t inputs only
(VIIRS detections of day t, gridMET day t, GFS forecast temperature/humidity
for t+1, pre-fire LANDFIRE fuels, static terrain). Target: VIIRS active-fire
detections on day t+1 at 375 m. Later-day weather used in multi-day rollouts is
observed reanalysis ("perfect prognosis"), which flatters every model equally.

Three evaluation targets are reported separately:
  all     every day-(t+1) detection (persistence scores well: fires smoulder)
  new     detections outside the day-t burned area (spread); burned pixels are
          removed from the evaluation domain
  perim   independent perimeters: NIROPS (2021 test) or FEDS (2018–2020 val),
          cumulative footprint IoU inside the observed incidents' ROI
Every number in the output is computed here; nothing is filled in by hand.
"""
from __future__ import annotations

import argparse
import gc
import hashlib
import json
import time
from datetime import date, timedelta

import numpy as np

from . import baselines, dataset
from .common import DATA, ROOT, utcnow, write_json

RES = DATA / "results"
PHYS = DATA / "physics"
PERIM = DATA / "perimeters"
CROP = 64
ALL = ["fire", "weather", "terrain", "fuels", "moisture"]


# ------------------------------------------------------------------ splits
def make_splits(metas):
    keys = sorted(metas)
    parent = {k: k for k in keys}

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for i, a in enumerate(keys):
        la, pa = metas[a]["centerLonLat"]
        sa, ea = (date.fromisoformat(d) for d in metas[a]["days"])
        for b in keys[i + 1:]:
            lb, pb = metas[b]["centerLonLat"]
            sb, eb = (date.fromisoformat(d) for d in metas[b]["days"])
            dkm = np.hypot((la - lb) * 111 * np.cos(np.radians((pa + pb) / 2)), (pa - pb) * 111)
            if dkm < 60 and sa <= eb + timedelta(days=30) and sb <= ea + timedelta(days=30):
                parent[find(a)] = find(b)
    groups = {}
    for k in keys:
        groups.setdefault(find(k), []).append(k)
    split = {}
    for root, members in groups.items():
        if any(m.startswith("2021") for m in members):
            s = "test"
        else:
            s = "val" if int(hashlib.sha1(root.encode()).hexdigest(), 16) % 5 == 0 else "train"
        for m in members:
            split[m] = s
    return split, list(groups.values())


def cmd_splits():
    metas = {}
    for p in sorted(dataset.PILOT.glob("*.json")):
        m = json.loads(p.read_text(encoding="utf8"))
        metas[m["event"]] = m
    split, groups = make_splits(metas)
    counts = {s: sum(v == s for v in split.values()) for s in ("train", "val", "test")}
    write_json(RES / "splits.json", {"createdAt": utcnow(), "counts": counts, "split": split, "groups": groups,
                                     "rule": "group: centres <60 km and date ranges within 30 d; test = groups with 2021 events; val = sha1(group)%5==0"})
    print(counts, "groups", len(groups))


# ------------------------------------------------------------------ data access
class Store:
    """Loads events lazily; keeps evaluation events in memory."""

    def __init__(self, keys, keep):
        self.paths = {k: dataset.PILOT / f"{k.replace('/', '_')}.npz" for k in keys}
        self.keep = set(keep)
        self.mem = {}
        self.domains = {}

    def domain(self, k, ev, t):
        """Scoring domain for (event, day): within DOMAIN_PX cells of the day-t fire."""
        key = (k, t)
        if key not in self.domains:
            from scipy.ndimage import distance_transform_edt
            fire = (ev.x["burned_so_far"][t] > 0) | (ev.x["active_fire"][t] > 0)
            d = distance_transform_edt(~fire) <= DOMAIN_PX
            d &= ~ev.blocked
            if k not in self.keep:
                return d
            self.domains[key] = d
        return self.domains[key]

    def get(self, k):
        if k in self.mem:
            return self.mem[k]
        ev = dataset.load_event(self.paths[k], compact=True)
        ph = PHYS / self.paths[k].name
        if ph.exists():
            z = np.load(ph)
            ev.phys = {n: (z[n].astype(np.float16) if n in ("app", "rothermel") else z[n]) for n in z.files}
        else:
            ev.phys = None
        pe = PERIM / self.paths[k].name
        ev.perim = dict(np.load(pe)) if pe.exists() else {}
        if k in self.keep:
            self.mem[k] = ev
        return ev


def usable_pairs(ev):
    af = ev.x["active_fire"]
    return [int(t) for t in ev.pairs if af[t].sum() > 0]


# ------------------------------------------------------------------ features
def norm_stats(store, keys, names, rng):
    vals = {n: [] for n in names}
    for k in keys:
        ev = store.get(k)
        for n in names:
            a = ev.x[n].reshape(-1).astype(np.float64)  # float16 storage would overflow in std
            a = a[np.isfinite(a)]
            if a.size:
                vals[n].append(rng.choice(a, size=min(a.size, 5000), replace=False))
    st = {n: (float(np.median(np.concatenate(v))), float(max(np.std(np.concatenate(v)), 1e-6))) if v else (0.0, 1.0)
          for n, v in vals.items()}
    for n in ("active_fire", "burned_so_far"):
        if n in st:
            st[n] = (0.0, 1.0)
    return st


def physics_score(ev, t, horizon_h):
    arr = ev.phys["rothermel"][t] if ev.phys is not None else np.full(ev.blocked.shape, np.inf)
    return baselines.score_from_arrival(arr, ev, t, horizon_h)


def features(ev, t, names, stats, prior_h=None):
    arr, valid = dataset.stack_inputs(ev, t, names)
    for i, n in enumerate(names):
        mu, sd = stats[n]
        arr[i] = (arr[i] - mu) / sd
    missing = (~valid).any(0, keepdims=True).astype(np.float32)
    arr = np.where(valid, arr, 0.0)
    extra = [missing]
    if prior_h is not None:
        extra.append(physics_score(ev, t, prior_h)[None])
    return np.concatenate([arr] + extra).astype(np.float32)


# ------------------------------------------------------------------ models
def make_model(kind, cin, width=16):
    import torch.nn as nn

    class LogFire(nn.Module):
        """logit = w·x per pixel + learned 9x9 kernel over the two fire-state channels."""
        def __init__(s):
            super().__init__()
            s.pix = nn.Conv2d(cin, 1, 1)
            s.fire = nn.Conv2d(2, 1, 9, padding=4, bias=False)

        def forward(s, x):
            return s.pix(x) + s.fire(x[:, :2])

    class CNN(nn.Module):
        """Dilated residual CNN, receptive field ~35 px (~13 km)."""
        def __init__(s):
            super().__init__()
            s.inp = nn.Conv2d(cin, width, 3, padding=1)
            s.blocks = nn.ModuleList([nn.Sequential(nn.GELU(), nn.Conv2d(width, width, 3, padding=d, dilation=d))
                                      for d in (1, 2, 4, 8, 1)])
            s.out = nn.Conv2d(width, 1, 1)

        def forward(s, x):
            h = s.inp(x)
            for b in s.blocks:
                h = h + b(h)
            return s.out(h)

    return LogFire() if kind == "logistic" else CNN()


def build_crop_cache(store, keys, stats, seed, prior_h, per_pair=2):
    """Training crops with every channel, built once. Layout: all feature
    channels (ALL groups, in order), one any-missing flag per group, then the
    Rothermel prior. Ablations select channels from this cache."""
    names = dataset.feature_names(ALL)
    rng = np.random.default_rng(seed)
    X, Y, B = [], [], []
    for k in keys:
        ev = store.get(k)
        H, W = ev.blocked.shape
        if H < CROP or W < CROP:
            continue
        for t in usable_pairs(ev):
            arr, valid = dataset.stack_inputs(ev, t, names)
            for i, n in enumerate(names):
                mu, sd = stats[n]
                arr[i] = (arr[i] - mu) / sd
            arr = np.where(valid, arr, 0.0)
            gmiss, at = [], 0
            for g in ALL:
                n_g = len(dataset.GROUPS[g])
                gmiss.append((~valid[at:at + n_g]).any(0))
                at += n_g
            f = np.concatenate([arr, np.stack(gmiss).astype(np.float32), physics_score(ev, t, prior_h)[None]]).astype(np.float16)
            y = dataset.target(ev, t)
            ys, xs = np.where((ev.x["active_fire"][t] > 0) | (y > 0))
            for _ in range(per_pair):
                i = rng.integers(len(ys))
                cy = int(np.clip(ys[i] + rng.integers(-24, 25) - CROP // 2, 0, H - CROP))
                cx = int(np.clip(xs[i] + rng.integers(-24, 25) - CROP // 2, 0, W - CROP))
                X.append(f[:, cy:cy + CROP, cx:cx + CROP])
                Y.append(y[cy:cy + CROP, cx:cx + CROP].astype(np.uint8))
                B.append(ev.blocked[cy:cy + CROP, cx:cx + CROP])
        if k not in store.keep:
            gc.collect()
    return np.stack(X), np.stack(Y), np.stack(B)


def select_channels(Xc, groups, prior):
    """Same channel semantics as features(): chosen groups, one any-missing flag, optional prior."""
    names = dataset.feature_names(ALL)
    idx = [names.index(n) for n in dataset.feature_names(groups)]
    base = len(names)
    miss = np.zeros((len(Xc), 1, CROP, CROP), np.float16)
    for g in groups:
        miss = np.maximum(miss, Xc[:, base + ALL.index(g):base + ALL.index(g) + 1])
    parts = [Xc[:, idx], miss] + ([Xc[:, base + len(ALL):base + len(ALL) + 1]] if prior else [])
    return np.concatenate(parts, 1)


def train_model(kind, X, Y, B, epochs, seed, lr=2e-3):
    import torch
    import torch.nn.functional as F

    torch.manual_seed(seed)
    m = make_model(kind, X.shape[1])
    opt = torch.optim.AdamW(m.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, epochs))
    pos = float(Y.mean())
    pw = torch.tensor(min(20.0, (1 - pos) / max(pos, 1e-6)))
    rng = np.random.default_rng(seed)
    losses = []
    for _ in range(epochs):
        idx = rng.permutation(len(X))
        tot = 0.0
        for s in range(0, len(X), 32):
            b = idx[s:s + 32]
            x = torch.from_numpy(X[b].astype(np.float32))
            y = torch.from_numpy(Y[b].astype(np.float32))[:, None]
            keep = torch.from_numpy(~B[b])[:, None].float()
            loss = (F.binary_cross_entropy_with_logits(m(x), y, pos_weight=pw, reduction="none") * keep).sum() / keep.sum().clamp(min=1)
            opt.zero_grad()
            loss.backward()
            opt.step()
            tot += loss.item() * len(b)
        sched.step()
        losses.append(round(tot / len(X), 4))
    m.eval()
    return m, losses


def net_predictor(m, names, stats, prior_h=None):
    import torch

    def f(ev, t):
        with torch.no_grad():
            p = torch.sigmoid(m(torch.from_numpy(features(ev, t, names, stats, prior_h))[None]))[0, 0].numpy()
        return np.where(ev.blocked, 0.0, p).astype(np.float32)
    return f


# ------------------------------------------------------------------ metrics
DOMAIN_PX = 27  # ~10 km: pixels scored around the day-t fire (burned or active)


def average_precision(score, y):
    """Average precision with tied scores grouped (scikit-learn definition):
    sum over distinct thresholds of (R_k - R_{k-1}) * P_k."""
    score = np.asarray(score, np.float64)
    y = np.asarray(y).astype(bool)
    npos = int(y.sum())
    if npos == 0:
        return None
    o = np.argsort(-score, kind="stable")
    s, yy = score[o], y[o]
    tp = np.cumsum(yy)
    last = np.r_[np.flatnonzero(np.diff(s)), len(s) - 1]  # last index of each distinct score
    tp_k, n_k = tp[last], last + 1
    prec, rec = tp_k / n_k, tp_k / npos
    return float(np.sum(np.diff(np.r_[0.0, rec]) * prec))


def _perim_acc():
    return {src: {"I": 0, "U": 0, "pn": 0, "on": 0, "n": 0, "ev": set()} for src in ("nirops", "feds")}


def _perim_add(acc, ev, t, s_full, th, key):
    P = ev.perim
    burned = ev.x["burned_so_far"][t] > 0
    for src, a in acc.items():
        if f"{src}_observed" not in P or not P[f"{src}_observed"][t + 1]:
            continue
        per1 = P[f"{src}_perimeter"][t + 1] > 0
        roi = (P[f"{src}_roi"][t + 1] > 0) & ~ev.blocked
        foot = (burned | (s_full >= th)) & roi
        a["I"] += int((foot & per1).sum())
        a["U"] += int(((foot | per1) & roi).sum())
        if P[f"{src}_observed"][t]:
            per0 = P[f"{src}_perimeter"][t] > 0
            a["on"] += int((per1 & ~per0 & roi).sum())
            a["pn"] += int((foot & ~(per0 | burned) & roi).sum())
        a["n"] += 1
        a["ev"].add(key)


def _perim_out(acc):
    return {src: {"pairs": a["n"], "events": len(a["ev"]), "footprintIoU": a["I"] / max(1, a["U"]),
                  "growthAreaBias": (a["pn"] - a["on"]) / a["on"] if a["on"] else None, "observedGrowthPixels": a["on"]}
            for src, a in acc.items() if a["n"]}


def collect(pred_fn, store, keys, th=None):
    """Score each usable pair inside the 10 km domain. If a threshold is given,
    perimeter agreement is accumulated on the full maps in the same pass."""
    rows, acc, outside = [], _perim_acc(), [0, 0]
    for k in keys:
        ev = store.get(k)
        for t in usable_pairs(ev):
            s_full = pred_fn(ev, t)
            y_full = dataset.target(ev, t) > 0
            dom = store.domain(k, ev, t)
            outside[0] += int((y_full & ~dom & ~ev.blocked).sum())
            outside[1] += int((y_full & ~ev.blocked).sum())
            rows.append({"event": k, "t": t, "s": s_full[dom].astype(np.float32), "y": y_full[dom],
                         "burned": (ev.x["burned_so_far"][t] > 0)[dom]})
            if th is not None:
                _perim_add(acc, ev, t, s_full, th, k)
    return rows, (_perim_out(acc) if th is not None else None), {"positivesOutsideDomain": outside[0], "positivesTotal": outside[1]}


def _flat(rows, mode):
    if mode == "new":
        return np.concatenate([r["s"][~r["burned"]] for r in rows]), np.concatenate([r["y"][~r["burned"]] for r in rows])
    return np.concatenate([r["s"] for r in rows]), np.concatenate([r["y"] for r in rows])


def best_threshold(rows, mode="all"):
    s, y = _flat(rows, mode)
    cands = np.unique(np.quantile(s[s > 0], np.linspace(0.3, 0.999, 80))) if (s > 0).any() else np.array([0.5])
    best = (0.5, -1.0)
    for th in cands:
        p = s >= th
        tp = int((p & y).sum())
        f1 = 2 * tp / max(1, int(p.sum()) + int(y.sum()))
        if f1 > best[1]:
            best = (float(th), f1)
    return best[0]


def scores(rows, th, mode="all"):
    s, y = _flat(rows, mode)
    p = s >= th
    tp, fp, fn = int((p & y).sum()), int((p & ~y).sum()), int((~p & y).sum())
    return {"ap": average_precision(s, y), "baseRate": float(y.mean()) if y.size else None,
            "precision": tp / max(1, tp + fp), "recall": tp / max(1, tp + fn),
            "f1": 2 * tp / max(1, 2 * tp + fp + fn), "iou": tp / max(1, tp + fp + fn),
            "areaBias": (int(p.sum()) - int(y.sum())) / max(1, int(y.sum())),
            "pairs": len(rows), "events": len({r["event"] for r in rows}), "positives": int(y.sum())}


def _binned_ap(pos, neg):
    """AP from score histograms (descending bins = distinct thresholds)."""
    P = pos[::-1].cumsum()
    N = neg[::-1].cumsum()
    npos = P[-1]
    if npos == 0:
        return None
    keep = (pos[::-1] + neg[::-1]) > 0
    tp, n = P[keep], (P + N)[keep]
    rec = tp / npos
    return float(np.sum(np.diff(np.r_[0.0, rec]) * (tp / n)))


def bootstrap(rows, th, mode="all", n=300, seed=0, bins=2000):
    """Event-cluster bootstrap. AP uses per-event histograms over bin edges taken
    from quantiles of the pooled scores (rank-preserving even when scores crowd
    near 0, as exp(-arrival/horizon) does). The binned AP of the full sample is
    recorded next to the exact AP so binning error is visible."""
    rng = np.random.default_rng(seed)
    evs = sorted({r["event"] for r in rows})
    s_all, y_all = _flat(rows, mode)
    edges = np.unique(np.quantile(s_all, np.linspace(0, 1, bins + 1)))
    nb = len(edges)

    def idx(s):
        return np.clip(np.searchsorted(edges, s, side="right") - 1, 0, nb - 1)

    H = {}
    for e in evs:
        s, y = _flat([r for r in rows if r["event"] == e], mode)
        b = idx(s)
        p = s >= th
        H[e] = (np.bincount(b[y], minlength=nb), np.bincount(b[~y], minlength=nb),
                np.array([int((p & y).sum()), int((p & ~y).sum()), int((~p & y).sum())]))
    full_binned = _binned_ap(sum(h[0] for h in H.values()), sum(h[1] for h in H.values()))
    exact = average_precision(s_all, y_all)
    ap, iou = [], []
    for _ in range(n):
        pick = rng.choice(evs, size=len(evs), replace=True)
        pos = sum(H[e][0] for e in pick)
        neg = sum(H[e][1] for e in pick)
        c = sum(H[e][2] for e in pick)
        a = _binned_ap(pos, neg)
        if a is not None:
            ap.append(a)
        iou.append(c[0] / max(1, c.sum()))
    q = lambda v: [round(float(np.quantile(v, 0.025)), 4), round(float(np.quantile(v, 0.975)), 4)] if v else None
    return {"ap95": q(ap), "iou95": q(iou), "resamples": n, "unit": "event (cluster bootstrap)",
            "apBins": int(nb), "binnedMinusExactAP": None if exact is None or full_binned is None else round(full_binned - exact, 5)}


def evaluate_model(name, fn, store, val_keys, test_keys, th=None, threshold_mode="all"):
    rv = None
    if th is None:
        rv, _, _ = collect(fn, store, val_keys)
        th = best_threshold(rv, threshold_mode)
    rt, perim, dom = collect(fn, store, test_keys, th=th)
    res = {"threshold": th, "test": scores(rt, th, "all"), "testNew": scores(rt, th, "new"),
           "ci": bootstrap(rt, th, "all"), "ciNew": bootstrap(rt, th, "new"), "perimeter": perim, "domain": dom,
           "perEvent": {e: {k: v for k, v in scores([r for r in rt if r["event"] == e], th, "all").items() if k in ("ap", "iou", "areaBias", "pairs")}
                        for e in sorted({r["event"] for r in rt})}}
    _, vperim, _ = collect(fn, store, val_keys, th=th)  # FEDS perimeters exist for 2018–2020 validation events
    res["valPerimeter"] = vperim
    if rv is not None:
        res["val"] = scores(rv, th, "all")
    print(f"{name:30s} AP {res['test']['ap']:.4f}  IoU {res['test']['iou']:.3f}  newAP {res['testNew']['ap']:.4f}  bias {res['test']['areaBias']:+.2f}", flush=True)
    return res


# ------------------------------------------------------------------ rollouts
def rollout(step_fn, store, keys, k=3, max_starts=6):
    """Iterate one-day steps for k days; compare newly burned area with later
    VIIRS detections (union) and, where available, NIROPS perimeters."""
    out = {h: {"I": 0, "U": 0, "P": 0, "O": 0, "n": 0, "ev": set(), "pI": 0, "pU": 0, "pn": 0} for h in range(1, k + 1)}
    for key in keys:
        ev = store.get(key)
        pairs = set(int(v) for v in ev.pairs)
        starts = [t for t in usable_pairs(ev) if all(t + j in pairs for j in range(k))]
        if len(starts) > max_starts:
            starts = [starts[i] for i in np.linspace(0, len(starts) - 1, max_starts).astype(int)]
        for t in starts:
            b0 = ev.x["burned_so_far"][t] > 0
            state = {"active": ev.x["active_fire"][t] > 0, "burned": b0.copy(), "fm10": None}
            for h in range(1, k + 1):
                state = step_fn(ev, t + h - 1, state)
                obs = (ev.x["burned_so_far"][t + h] > 0) & ~b0 & ~ev.blocked
                pred = state["burned"] & ~b0 & ~ev.blocked
                o = out[h]
                o["I"] += int((obs & pred).sum()); o["U"] += int((obs | pred).sum())
                o["P"] += int(pred.sum()); o["O"] += int(obs.sum()); o["n"] += 1; o["ev"].add(key)
                P = ev.perim
                if "nirops_observed" in P and P["nirops_observed"][t + h]:
                    per = P["nirops_perimeter"][t + h] > 0
                    roi = (P["nirops_roi"][t + h] > 0) & ~ev.blocked
                    o["pI"] += int((state["burned"] & per & roi).sum()); o["pU"] += int(((state["burned"] | per) & roi).sum()); o["pn"] += 1
    return {f"day{h}": {"starts": o["n"], "events": len(o["ev"]), "newBurnIoU": o["I"] / max(1, o["U"]),
                        "newBurnAreaBias": (o["P"] - o["O"]) / max(1, o["O"]), "observedNewPixels": o["O"],
                        "niropsFootprintIoU": o["pI"] / max(1, o["pU"]) if o["pn"] else None, "niropsPairs": o["pn"]}
            for h, o in out.items()}


def persistence_step(ev, t, state):
    return state


def solver_step(kind, horizon_h):
    from .physics_cache import fm10_series
    from .fuel_state import daily_emc, step_dead_moisture

    def step(ev, t, state):
        if kind == "app":
            arr = baselines.app_arrival(ev, t, seeds=state["active"])
        else:
            if state.get("fm10") is None:
                state["fm10"] = fm10_series(ev.x)[t]
            arr = baselines.rothermel_arrival(ev, t, seeds=state["active"], burned=state["burned"], fm10_state=state["fm10"])
        reached = np.isfinite(arr) & (arr <= horizon_h * 60) & ~ev.blocked
        new = reached & ~state["burned"]
        fm10 = state.get("fm10")
        if kind != "app" and fm10 is not None and t + 1 < ev.x["tmax_c"].shape[0]:
            x = ev.x  # dead-fuel moisture state advanced with next-day weather (perfect prognosis)
            emc = daily_emc(x["tmax_c"][t + 1], x["tmin_c"][t + 1], x["rh_min_pct"][t + 1], x["rh_max_pct"][t + 1])
            fm10 = step_dead_moisture(fm10, emc, "10h", precip_mm=np.nan_to_num(x["precip_mm"][t + 1]))
        # next-day activity = newly reached cells (the moving front); reached cells are consumed
        return {"active": new, "burned": state["burned"] | reached, "fm10": fm10}
    return step


def model_step(fn, th):
    def step(ev, t, state):
        saved = ev.x["active_fire"][t].copy(), ev.x["burned_so_far"][t].copy()
        ev.x["active_fire"][t] = state["active"].astype(np.float32)
        ev.x["burned_so_far"][t] = state["burned"].astype(np.float32)
        try:
            p = (fn(ev, t) >= th) & ~ev.blocked
        finally:
            ev.x["active_fire"][t], ev.x["burned_so_far"][t] = saved
        return {"active": p, "burned": state["burned"] | p, "fm10": None}
    return step


def observation_agreement(store, keys):
    """How well do the two observation types agree? IoU between the VIIRS
    detection union (burned_so_far) and same-day perimeters inside the ROI.
    This bounds how well any detection-trained model can match perimeters."""
    out = {}
    for src in ("nirops", "feds"):
        inter = union = det = per = n = 0
        evs = set()
        for k in keys:
            ev = store.get(k)
            P = ev.perim
            if f"{src}_observed" not in P:
                continue
            for t in np.flatnonzero(P[f"{src}_observed"]):
                roi = (P[f"{src}_roi"][t] > 0) & ~ev.blocked
                b = (ev.x["burned_so_far"][t] > 0) & roi
                p = (P[f"{src}_perimeter"][t] > 0) & roi
                inter += int((b & p).sum()); union += int((b | p).sum()); det += int(b.sum()); per += int(p.sum())
                n += 1
                evs.add(k)
        if n:
            out[src] = {"days": n, "events": len(evs), "iou": inter / max(1, union),
                        "detectionToPerimeterAreaRatio": det / max(1, per)}
    out["_note"] = ("VIIRS detection union vs same-day perimeter inside the perimeter ROI. FEDS is derived from VIIRS, "
                    "so its agreement is expected to be high; NIROPS is an independent airborne-IR interpretation.")
    return out


# ------------------------------------------------------------------ moisture
def moisture_eval(store, keys):
    """Dead fuel moisture vs the RAWS-assimilated reanalysis (2018–2020 events)."""
    from .fuel_state import daily_emc, step_dead_moisture
    acc = {}

    def add(name, pred, ref, key):
        ok = np.isfinite(pred) & np.isfinite(ref)
        if ok.sum() == 0:
            return
        a = acc.setdefault(name, {"abs": 0.0, "err": 0.0, "n": 0, "sx": 0.0, "sy": 0.0, "sxx": 0.0, "syy": 0.0, "sxy": 0.0, "events": set()})
        d = (pred[ok] - ref[ok]).astype(np.float64)
        x, y = pred[ok].astype(np.float64), ref[ok].astype(np.float64)
        a["abs"] += np.abs(d).sum(); a["err"] += d.sum(); a["n"] += d.size
        a["sx"] += x.sum(); a["sy"] += y.sum(); a["sxx"] += (x * x).sum(); a["syy"] += (y * y).sum(); a["sxy"] += (x * y).sum()
        a["events"].add(key)

    for k in keys:
        path = DATA / "dfm_reanalysis" / f"{k.replace('/', '_')}.npz"
        if not path.exists():
            continue
        r = np.load(path)
        ref = {str(n): r["dfm"][:, i] for i, n in enumerate(r["names"])}
        ev = store.get(k)
        x = ev.x
        add("gridMET fm100 vs reanalysis 100-h", x["fm100_pct"], ref["rean_100h_pct"], k)
        add("gridMET fm1000 vs reanalysis 1000-h", x["fm1000_pct"], ref["rean_1000h_pct"], k)
        add("EMC afternoon estimate vs reanalysis 1-h", x["fm1h_emc_est_pct"], ref["rean_1h_pct"], k)
        emc = daily_emc(x["tmax_c"], x["tmin_c"], x["rh_min_pct"], x["rh_max_pct"])
        # Variant added after the first comparison showed a wet bias: the reference is
        # sampled at 22 UTC (mid-afternoon), so relax toward the afternoon EMC instead of
        # the day/night mean. Reported alongside the original, not instead of it.
        emc_pm = daily_emc(x["tmax_c"], x["tmin_c"], x["rh_min_pct"], x["rh_max_pct"], day_weight=1.0)
        for t in range(len(ev.days) - 1):
            if (ev.days[t + 1] - ev.days[t]).days != 1:
                continue
            for cls, refname in (("10h", "rean_10h_pct"), ("100h", "rean_100h_pct")):
                m0 = ref[refname][t]
                step = step_dead_moisture(m0, emc[t + 1], cls, precip_mm=np.nan_to_num(x["precip_mm"][t + 1]))
                add(f"timelag {cls} one-day update vs reanalysis {cls}", step, ref[refname][t + 1], k)
                add(f"persistence {cls} vs reanalysis {cls}", m0, ref[refname][t + 1], k)
            m0 = ref["rean_10h_pct"][t]
            step = step_dead_moisture(m0, emc_pm[t + 1], "10h", precip_mm=np.nan_to_num(x["precip_mm"][t + 1]))
            add("timelag 10h one-day update, afternoon EMC (post-hoc variant) vs reanalysis 10h", step, ref["rean_10h_pct"][t + 1], k)
    out = {}
    for name, a in acc.items():
        n = a["n"]
        cov = a["sxy"] / n - (a["sx"] / n) * (a["sy"] / n)
        vx, vy = a["sxx"] / n - (a["sx"] / n) ** 2, a["syy"] / n - (a["sy"] / n) ** 2
        out[name] = {"maePct": round(a["abs"] / n, 3), "biasPct": round(a["err"] / n, 3),
                     "r": round(cov / np.sqrt(max(vx * vy, 1e-12)), 3), "pixelDays": n, "events": len(a["events"])}
    out["_note"] = ("Reference: Farguell et al. (2024) reanalysis, which assimilates RAWS 10-h fuel-stick "
                    "observations; 1-h, 100-h and 1000-h reference values are model estimates. Units: % of dry mass. "
                    "Live fuel moisture is not evaluated: no observations co-located with the events were obtainable.")
    return out


# ------------------------------------------------------------------ main
def fit_horizon(store, keys, kind):
    """Pick the daily horizon (hours) maximising F1 for NEW growth on training pairs
    (pixels outside the day-t burned area). The first full run maximised F1 on all
    detections; that objective rewards predicting no spread and selected the grid
    minimum (0.5 h), making both solvers identical to persistence. Changed and
    documented; the full F1 curve is returned for transparency."""
    hs = baselines.HORIZONS_H
    tp = {h: 0 for h in hs}
    pp = {h: 0 for h in hs}
    yy, n = 0, 0
    for k in keys:
        ev = store.get(k)
        if ev.phys is None:
            continue
        for t in usable_pairs(ev):
            dom = ~ev.blocked & ~(ev.x["burned_so_far"][t] > 0)
            y = (dataset.target(ev, t) > 0) & dom
            yy += int(y.sum())
            n += 1
            arr = ev.phys[kind][t].astype(np.float32)
            for h in hs:
                s = (arr <= h * 60) & dom
                tp[h] += int((s & y).sum())
                pp[h] += int(s.sum())
    f1 = {h: 2 * tp[h] / max(1, pp[h] + yy) for h in hs}
    best = max(f1, key=f1.get)
    return best, f1[best], n, {str(h): round(v, 4) for h, v in f1.items()}


def cmd_run(epochs, seeds, quick):
    import torch
    torch.set_num_threads(8)
    t0 = time.time()
    sp = json.loads((RES / "splits.json").read_text(encoding="utf8"))["split"]
    avail = {json.loads(p.read_text(encoding="utf8"))["event"] for p in dataset.PILOT.glob("*.json")}
    split = {k: v for k, v in sp.items() if k in avail}
    tr = sorted(k for k, v in split.items() if v == "train")
    va = sorted(k for k, v in split.items() if v == "val")
    te = sorted(k for k, v in split.items() if v == "test")
    if quick and not te:  # smoke test before 2021 events exist: reuse validation (never for reported results)
        te = va
    store = Store(split.keys(), keep=va + te)
    print("events train/val/test", len(tr), len(va), len(te), flush=True)
    R = {"createdAt": utcnow(), "events": {"train": len(tr), "val": len(va), "test": len(te)},
         "eventIds": {"train": tr, "val": va, "test": te},
         "pairs": {s: sum(len(usable_pairs(store.get(k))) for k in ks) for s, ks in (("train", tr), ("val", va), ("test", te))},
         "target": "VIIRS active-fire detections on day t+1, 375 m (WildfireSpreadTS)", "models": {}, "ablations": {}}

    # transparent baselines
    R["models"]["persistence"] = evaluate_model("persistence", baselines.persistence, store, va, te, th=0.5)
    app24 = lambda ev, t: baselines.score_from_arrival(ev.phys["app"][t], ev, t, 24)
    R["models"]["app_solver_as_is_24h"] = evaluate_model("app_solver (24 h, as-is)", app24, store, va, te, th=baselines.threshold_for(24))
    h_app, f1_app, n_app, curve_app = fit_horizon(store, tr, "app")
    appf = lambda ev, t: baselines.score_from_arrival(ev.phys["app"][t], ev, t, h_app)
    R["models"]["app_solver_fitted_horizon"] = evaluate_model(f"app_solver ({h_app} h fitted)", appf, store, va, te, th=baselines.threshold_for(h_app))
    R["models"]["app_solver_fitted_horizon"]["fit"] = {"horizonH": h_app, "trainNewGrowthF1": f1_app, "trainPairs": n_app,
                                                       "newGrowthF1ByHorizonH": curve_app}
    h_rot, f1_rot, n_rot, curve_rot = fit_horizon(store, tr, "rothermel")
    rot = lambda ev, t: baselines.score_from_arrival(ev.phys["rothermel"][t], ev, t, h_rot)
    R["models"]["rothermel"] = evaluate_model(f"rothermel ({h_rot} h fitted)", rot, store, va, te, th=baselines.threshold_for(h_rot))
    R["models"]["rothermel"]["fit"] = {"burningPeriodH": h_rot, "trainNewGrowthF1": f1_rot, "trainPairs": n_rot,
                                       "newGrowthF1ByHorizonH": curve_rot,
                                       "assumptions": {"liveHerbPct": 60, "liveWoodyPct": 90}}

    # one shared training-crop cache (crop positions fixed by seed 0); runs differ in
    # channels selected, initialisation seed and shuffling
    all_names = dataset.feature_names(ALL)
    stats = norm_stats(store, tr, all_names, np.random.default_rng(0))
    Xc, Yc, Bc = build_crop_cache(store, tr, stats, 0, h_rot)
    print("training crops", Xc.shape, flush=True)

    def fit(kind, groups, seed, prior=False, ep=epochs):
        names = dataset.feature_names(groups)
        X = select_channels(Xc, groups, prior)
        m, losses = train_model(kind, X, Yc, Bc, ep, seed)
        n_crops = len(X)
        del X
        gc.collect()
        fn = net_predictor(m, names, stats, prior_h=h_rot if prior else None)
        return m, fn, {"groups": groups, "physicsPrior": prior, "channels": names + ["any_missing"] + (["rothermel_prior"] if prior else []),
                       "seed": seed, "epochs": ep, "trainCrops": n_crops, "trainLoss": losses,
                       "featureNames": names, "normStats": stats, "priorHorizonH": h_rot if prior else None}

    # learned models
    main_cfgs = [("logistic_all", "logistic", ALL, False), ("cnn_all", "cnn", ALL, False), ("cnn_all_plus_physics", "cnn", ALL, True)]
    best_fn = {}
    for label, kind, groups, prior in main_cfgs:
        runs = []
        for s in range(1 if (quick or kind == "logistic") else seeds):
            m, fn, info = fit(kind, groups, s, prior)
            r = evaluate_model(f"{label} seed{s}", fn, store, va, te) | info
            runs.append(r)
            if s == 0:
                best_fn[label] = (fn, r["threshold"], m, info)
        R["models"][label] = runs[0] | {"seedRuns": [{"seed": r["seed"], "testAP": r["test"]["ap"], "testIoU": r["test"]["iou"],
                                                      "testNewAP": r["testNew"]["ap"]} for r in runs]}
    import torch as _t
    RES.mkdir(parents=True, exist_ok=True)
    for label in ("cnn_all", "cnn_all_plus_physics"):
        _, th_l, m_l, info_l = best_fn[label]
        _t.save({"state": m_l.state_dict(), "info": info_l, "threshold": th_l, "rothermelHorizonH": h_rot,
                 "appHorizonH": h_app}, RES / f"{label}_seed0.pt")

    # ablations (CNN, seed 0)
    abl = [("fire_only", ["fire"], False)] + [(f"fire+{g}", ["fire", g], False) for g in ALL[1:]] + \
          [(f"all-minus-{g}", [x for x in ALL if x != g], False) for g in ALL[1:]] + [("fire+physics_prior", ["fire"], True)]
    if quick:
        abl = abl[:2]
    for label, groups, prior in abl:
        _, fn, info = fit("cnn", groups, 0, prior)
        r = evaluate_model(f"ablation {label}", fn, store, va, te)
        R["ablations"][label] = {"groups": groups, "physicsPrior": prior, "testAP": r["test"]["ap"], "testIoU": r["test"]["iou"],
                                 "testNewAP": r["testNew"]["ap"], "testNewIoU": r["testNew"]["iou"], "areaBias": r["test"]["areaBias"],
                                 "ci": r["ci"], "ciNew": r["ciNew"], "perimeter": r["perimeter"]}

    # multi-day rollouts on test events
    fn_cnn, th_cnn = best_fn["cnn_all"][0], best_fn["cnn_all"][1]
    fn_hyb, th_hyb = best_fn["cnn_all_plus_physics"][0], best_fn["cnn_all_plus_physics"][1]
    R["rollout"] = {"persistence": rollout(persistence_step, store, te),
                    "app_solver_fitted_horizon": rollout(solver_step("app", h_app), store, te),
                    "rothermel": rollout(solver_step("rothermel", h_rot), store, te),
                    "cnn_all": rollout(model_step(fn_cnn, th_cnn), store, te),
                    "_note": ("Newly burned area vs the union of later VIIRS detections and vs NIROPS perimeters; "
                              "later-day weather is observed reanalysis (perfect prognosis). The CNN's later days use "
                              "its own thresholded output as fire state; the physics prior is not recomputed, so the "
                              "hybrid CNN is not rolled out.")}
    print("rollouts done", flush=True)
    R["observationAgreement"] = observation_agreement(store, te + va)
    R["moisture"] = moisture_eval(store, tr + va)
    R["runtimeMin"] = round((time.time() - t0) / 60, 1)
    write_json(RES / "results.json", R)
    slim = json.loads(json.dumps(R))
    for v in list(slim["models"].values()):
        v.pop("perEvent", None)
    write_json(ROOT / "ml" / "pipeline-results.json", slim)
    print("done", R["runtimeMin"], "min", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("cmd", choices=["splits", "run"])
    p.add_argument("--epochs", type=int, default=8)
    p.add_argument("--seeds", type=int, default=3)
    p.add_argument("--quick", action="store_true", help="smoke test: 1 epoch, few ablations")
    a = p.parse_args()
    if a.cmd == "splits":
        cmd_splits()
    else:
        cmd_run(1 if a.quick else a.epochs, a.seeds, a.quick)
