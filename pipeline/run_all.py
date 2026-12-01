"""Run acquisition and alignment for the California event set, resumably.

  python -m pipeline.run_all --stage all          # everything, in stage order
  python -m pipeline.run_all --stage extract      # WildfireSpreadTS rasters only
  python -m pipeline.run_all --stage landfire --workers 3
  python -m pipeline.run_all --stage gridmet --workers 4
  python -m pipeline.run_all --stage align
  python -m pipeline.run_all --events 2020/fire_24461623 --stage all
  python -m pipeline.run_all --stage follow --workers 5   # process each event as soon
                                                          # as its rasters are complete

Stages are independent and cached, so they can run as separate processes.
Per-event failures are recorded in data/pipeline/run_status.json and never
stop other events. Rerunning skips completed work.
"""
from __future__ import annotations

import argparse
import json
import threading
import traceback
from concurrent.futures import ThreadPoolExecutor

import time

from . import align, dfm_reanalysis, gridmet, landfire, perimeters, wsts
from .common import DATA, utcnow, write_json

STATUS = DATA / "run_status.json"
_lock = threading.Lock()


def _record(ev, stage, ok, err=None):
    with _lock:
        s = json.loads(STATUS.read_text(encoding="utf8")) if STATUS.exists() else {}
        e = s.setdefault(ev, {})
        e[stage] = {"ok": ok, "at": utcnow(), **({"error": err} if err else {})}
        write_json(STATUS, s)


def _guard(stage, fn, ev):
    try:
        fn(ev)
        _record(ev, stage, True)
        return True
    except Exception as e:
        _record(ev, stage, False, f"{type(e).__name__}: {e}\n{traceback.format_exc()[-1200:]}")
        print("FAILED", stage, ev, type(e).__name__, e, flush=True)
        return False


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--events", nargs="*")
    p.add_argument("--stage", choices=["extract", "landfire", "gridmet", "align", "perimeters", "dfm", "all", "follow"], default="all")
    p.add_argument("--workers", type=int, default=3)
    a = p.parse_args()
    if not wsts.INDEX.exists():
        wsts.build_index()
    if not wsts.LOCATIONS.exists():
        wsts.locate()
    if not wsts.CALIFORNIA.exists():
        wsts.select_california()
    events = a.events or json.loads(wsts.CALIFORNIA.read_text(encoding="utf8"))
    if a.stage == "follow":
        return follow(events, a.workers)
    stages = ["extract", "landfire", "gridmet", "align", "perimeters", "dfm"] if a.stage == "all" else [a.stage]
    for stage in stages:
        if stage == "extract":
            # one pooled extraction across all events (10 concurrent range streams)
            try:
                wsts.extract([e.split("/")[1] for e in events])
                for e in events:
                    _record(e, "extract", True)
            except Exception as e:
                print("FAILED extract", e, flush=True)
                raise
        elif stage in ("landfire", "gridmet"):
            fn = landfire.run if stage == "landfire" else gridmet.run
            with ThreadPoolExecutor(max_workers=a.workers) as pool:
                list(pool.map(lambda ev: _guard(stage, fn, ev), events))
        elif stage == "perimeters":
            for ev in events:
                _guard("perimeters", perimeters.build, ev)
        elif stage == "dfm":
            for ev in [e for e in events if int(e[:4]) <= 2020]:
                _guard("dfm", dfm_reanalysis.run, ev)
        else:
            for ev in events:
                out = align.OUT / f"{ev.replace('/', '_')}.npz"
                if out.exists() and not a.events:
                    continue
                _guard("align", align.build, ev)
    s = json.loads(STATUS.read_text(encoding="utf8")) if STATUS.exists() else {}
    print({st: sum(1 for v in s.values() if v.get(st, {}).get("ok")) for st in ("extract", "landfire", "gridmet", "align", "perimeters", "dfm")})


def _post_extract(ev):
    """LANDFIRE (cropped) -> gridMET -> align -> perimeters -> reanalysis, one event."""
    ok = _guard("landfire", landfire.run, ev) and _guard("gridmet", gridmet.run, ev) and _guard("align", align.build, ev)
    if ok:
        _guard("perimeters", perimeters.build, ev)
        if int(ev[:4]) <= 2020:
            _guard("dfm", dfm_reanalysis.run, ev)
    return ok


def follow(events, workers):
    """Poll until every event has been processed after its extraction completed."""
    done = set()
    s = json.loads(STATUS.read_text(encoding="utf8")) if STATUS.exists() else {}
    for ev in events:
        st = s.get(ev, {})
        aligned = st.get("align", {}).get("ok") and (align.OUT / f"{ev.replace('/', '_')}.npz").exists()
        if aligned and st.get("perimeters", {}).get("ok"):
            done.add(ev)
    idle_limit_s, last_progress = 1800, time.time()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        running = {}
        while len(done) < len(events):
            for ev in events:
                if ev not in done and ev not in running and align.extraction_complete(ev):
                    running[ev] = pool.submit(_post_extract, ev)
                    last_progress = time.time()
            for ev, fut in list(running.items()):
                if fut.done():
                    done.add(ev)
                    del running[ev]
                    last_progress = time.time()
            if not running and time.time() - last_progress > idle_limit_s:
                print("no newly completed extractions for 30 min; stopping. Rerun extract, then follow.", flush=True)
                break
            time.sleep(20 if not running else 2)
    print("follow finished:", len(done), "of", len(events), "events")


if __name__ == "__main__":
    main()
