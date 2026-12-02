"""Offline unit tests for the data pipeline (no network).

Run: python -m unittest pipeline.test_pipeline -v
"""
import struct
import unittest
from datetime import date

import numpy as np

from pipeline import baselines, evaluate, fuel_models, fuel_state, rothermel, spread
from pipeline.align import emc_simard
from pipeline.dataset import Event
from pipeline.wsts import _tiff_header


def toy_event(H=21, W=21, water_col=None, wind_from=270.0, T=3, fuel=145):
    x = {
        "active_fire": np.zeros((T, H, W), np.float32), "burned_so_far": np.zeros((T, H, W), np.float32),
        "elevation_m": np.zeros((H, W), np.float32),
        "wind_speed_ms": np.full((T, H, W), 5.0, np.float32), "wind_from_deg": np.full((T, H, W), wind_from, np.float32),
        "tmax_c": np.full((T, H, W), 30.0, np.float32), "rh_min_pct": np.full((T, H, W), 15.0, np.float32),
        "fbfm40_majority": np.full((H, W), fuel, np.float32), "lf_cc": np.zeros((H, W), np.float32),
        "lf_ch": np.zeros((H, W), np.float32), "lf_cbh": np.zeros((H, W), np.float32),
        "fm1h_emc_est_pct": np.full((T, H, W), 4.0, np.float32), "fm100_pct": np.full((T, H, W), 8.0, np.float32),
    }
    x["active_fire"][0, H // 2, W // 2] = 1
    x["burned_so_far"][0, H // 2, W // 2] = 1
    blocked = np.zeros((H, W), bool)
    if water_col is not None:
        blocked[:, water_col] = True
    return Event("toy/1", [date(2020, 8, d + 1) for d in range(T)], np.arange(T - 1), x, blocked, {})


class FuelModels(unittest.TestCase):
    def test_units_and_codes(self):
        gr1 = fuel_models.MODELS[101]
        self.assertEqual(gr1["name"], "GR1")
        self.assertAlmostEqual(gr1["load_1h_kg_m2"], 0.1 * 0.2241702, places=6)
        self.assertAlmostEqual(fuel_models.MODELS[145]["depth_m"], 6 * 0.3048, places=6)  # SH5
        self.assertEqual(len(fuel_models.MODELS), 40)
        self.assertEqual(fuel_models.group_of(98), "NB")
        self.assertIsNone(fuel_models.group_of(-9999))
        for m in fuel_models.MODELS.values():
            self.assertGreaterEqual(m["total_load_kg_m2"], 0)


class Moisture(unittest.TestCase):
    def test_emc_monotone_in_humidity(self):
        rh = np.array([5, 20, 40, 60, 90], float)
        e = emc_simard(np.full(5, 85.0), rh)
        self.assertTrue(np.all(np.diff(e) > 0))

    def test_timelag_relaxes_toward_emc_without_clipping(self):
        m = fuel_state.step_dead_moisture(np.array([150.0]), np.array([10.0]), "1h")
        self.assertLess(abs(m[0] - 10.0), 1e-6)  # 24 h >> 1 h timelag
        slow = fuel_state.step_dead_moisture(np.array([150.0]), np.array([10.0]), "1000h")
        self.assertGreater(slow[0], 100.0)  # live/dead % of dry mass may exceed 100: no clip
        self.assertGreaterEqual(fuel_state.step_dead_moisture(np.array([0.0]), np.array([-5.0]))[0], 0.0)

    def test_rain_wets(self):
        dry = fuel_state.step_dead_moisture(np.array([8.0]), np.array([8.0]), "10h", precip_mm=0.0)
        wet = fuel_state.step_dead_moisture(np.array([8.0]), np.array([8.0]), "10h", precip_mm=20.0)
        self.assertGreater(wet[0], dry[0])


class RemainingFuel(unittest.TestCase):
    def test_nonnegative_and_monotone(self):
        loads = {"1h": np.array([1.0, 1.0]), "100h": np.array([2.0, 2.0]), "live_woody": np.array([0.5, 0.5])}
        r = fuel_state.remaining_load(loads, np.array([0.0, 1.0]))
        for v in r.values():
            self.assertTrue(np.all(v >= 0))
            self.assertGreaterEqual(v[0], v[1])
        self.assertEqual(r["1h"][1], 0.0)


class Solver(unittest.TestCase):
    def test_wind_pushes_downwind(self):
        for fn in (baselines.app_arrival, baselines.rothermel_arrival):
            ev = toy_event(wind_from=270.0)  # wind from west -> spread east
            arr = fn(ev, 0)
            c = 10
            self.assertLess(arr[c, c + 4], arr[c, c - 4], fn.__name__)

    def test_water_barrier_blocks(self):
        for fn in (baselines.app_arrival, baselines.rothermel_arrival):
            ev = toy_event(water_col=13, wind_from=270.0)
            arr = fn(ev, 0)
            self.assertTrue(np.all(np.isinf(arr[:, 13:])), fn.__name__)

    def test_nonburnable_fuel_does_not_spread(self):
        ev = toy_event(fuel=98)  # NB8 open water class everywhere
        arr = baselines.rothermel_arrival(ev, 0)
        self.assertEqual(int(np.isfinite(arr).sum()), 1)  # only the seed

    def test_consumed_cells_are_not_reentered(self):
        ev = toy_event()
        ev.x["burned_so_far"][0, 10, 11:14] = 1  # burned, inactive strip east of the seed
        arr = baselines.rothermel_arrival(ev, 0)
        self.assertTrue(np.all(np.isinf(arr[10, 11:14])))

    def test_persistence(self):
        ev = toy_event()
        np.testing.assert_array_equal(baselines.persistence(ev, 0), ev.x["active_fire"][0])

    def test_rothermel_magnitudes(self):
        # Scott & Burgan models at 5 mi/h midflame, dry dead fuels: grass and shrub spread
        # faster than timber litter; non-burnable is zero; zero wind is slower than 5 mi/h.
        ros, r0 = rothermel.rate_of_spread(np.array([102, 145, 183, 98]), 6, 7, 8, 440.0, 0.0)
        self.assertGreater(ros[0], ros[2])
        self.assertGreater(ros[1], ros[2])
        self.assertEqual(ros[3], 0.0)
        self.assertTrue(np.all(r0[:3] < ros[:3]))
        wet, _ = rothermel.rate_of_spread(np.array([102]), 40, 40, 40, 440.0, 0.0)  # above extinction
        self.assertEqual(wet[0], 0.0)


class ExportAndState(unittest.TestCase):
    def test_rle_round_trip(self):
        from pipeline.export_app import rle
        rng = np.random.default_rng(2)
        m = (rng.random((17, 23)) < 0.2).astype(np.uint8) * rng.integers(1, 4, (17, 23)).astype(np.uint8)
        runs = rle(m)
        out = np.concatenate([np.full(n, v, np.uint8) for v, n in zip(runs[0::2], runs[1::2])])
        np.testing.assert_array_equal(out, m.ravel())
        self.assertTrue(all(n > 0 for n in runs[1::2]))

    def test_fm10_state_dries_and_wets(self):
        from pipeline.physics_cache import fm10_series
        T, H, W = 6, 2, 2
        x = {"tmax_c": np.full((T, H, W), 35.0), "tmin_c": np.full((T, H, W), 15.0),
             "rh_min_pct": np.full((T, H, W), 8.0), "rh_max_pct": np.full((T, H, W), 40.0),
             "precip_mm": np.zeros((T, H, W))}
        x["rh_min_pct"][0], x["rh_max_pct"][0] = 60.0, 95.0   # humid first day
        x["precip_mm"][4] = 30.0                              # rain on day 4
        s = fm10_series(x)
        self.assertGreater(s[0, 0, 0], s[2, 0, 0])            # dries under dry weather
        self.assertGreater(s[4, 0, 0], s[3, 0, 0])            # rain wets
        self.assertTrue(np.all(s >= 0))


class AppSolverPort(unittest.TestCase):
    """Compare the Python port with the real lib/fire-model.mjs under Node."""

    def test_matches_javascript_solver(self):
        import json
        import shutil
        import subprocess
        from pathlib import Path

        root = Path(__file__).resolve().parents[1]
        node = shutil.which("node") or str(root / ".tools" / "node" / "node.exe")
        if not Path(node).exists() and not shutil.which("node"):
            self.skipTest("node not available")
        G = 121
        rng = np.random.default_rng(3)
        elev = (np.cumsum(rng.normal(0, 4, (G, G)), 1)).astype(np.float32)
        script = f"""
import {{buildArrivalTimes,GRID}} from './lib/fire-model.mjs';
const elev=Float32Array.from({json.dumps([round(float(v), 3) for v in elev.ravel()])});
const cur={{windKph:21.6,windDegree:250,gustKph:30,humidity:20,tempC:31,precipMm:0}};
const w={{anchorEpoch:0,current:cur,hours:[]}};
const t=buildArrivalTimes(w,65,12,{{x:0.5,y:0.5}},null,{{widthMeters:GRID*375,heightMeters:GRID*375,elevations:elev}},1,null);
process.stdout.write(JSON.stringify(Array.from(t,v=>Number.isFinite(v)?v:-1)));
"""
        out = subprocess.run([node, "--input-type=module"], input=script, cwd=root, capture_output=True, text=True, timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr)
        js = np.array(json.loads(out.stdout), float).reshape(G, G)
        js[js < 0] = np.inf
        x = {"wind_speed_ms": np.full((1, G, G), 6.0, np.float32), "wind_from_deg": np.full((1, G, G), 250.0, np.float32),
             "tmax_c": np.full((1, G, G), 31.0, np.float32), "rh_min_pct": np.full((1, G, G), 20.0, np.float32),
             "elevation_m": np.round(elev, 3)}
        seeds = np.zeros((G, G), bool)
        seeds[G // 2, G // 2] = True
        py = spread.travel_times(spread.app_solver_speeds(x, 0), np.zeros((G, G), bool), seeds)
        py[py > 180] = np.inf  # the app's MAX_MINUTES horizon
        both = np.isfinite(js) & np.isfinite(py)
        self.assertEqual(int(np.isfinite(js).sum()), int(np.isfinite(py).sum()))
        self.assertLess(float(np.max(np.abs(js[both] - py[both]))), 0.05)


class Splits(unittest.TestCase):
    def test_overlapping_events_share_split(self):
        meta = {
            "2020/a": {"centerLonLat": [-120.0, 38.0], "days": ["2020-08-01", "2020-08-20"]},
            "2020/b": {"centerLonLat": [-120.1, 38.1], "days": ["2020-08-10", "2020-08-30"]},
            "2021/c": {"centerLonLat": [-120.05, 38.05], "days": ["2021-08-01", "2021-08-10"]},
            "2020/d": {"centerLonLat": [-118.0, 34.0], "days": ["2020-08-01", "2020-08-10"]},
        }
        split, groups = evaluate.make_splits(meta)
        self.assertEqual(split["2020/a"], split["2020/b"])
        self.assertEqual(split["2021/c"], "test")
        self.assertNotEqual(split["2020/a"], "test")
        self.assertEqual(sum(len(g) for g in groups), 4)

    def test_average_precision_ties_match_sklearn(self):
        # tied binary scores: AP = P@1*R@1 + P@all*(1-R@1), independent of input order
        self.assertAlmostEqual(evaluate.average_precision(np.array([1, 1, 0, 0.]), np.array([1, 0, 1, 0])), 0.5)
        self.assertAlmostEqual(evaluate.average_precision(np.array([1, 1, 0, 0.]), np.array([0, 1, 0, 1])), 0.5)
        try:
            from sklearn.metrics import average_precision_score
        except ImportError:
            return
        rng = np.random.default_rng(1)
        y = rng.random(800) < 0.15
        s = np.round(rng.random(800) * 5) / 5 + 0.2 * y
        self.assertAlmostEqual(evaluate.average_precision(s, y), average_precision_score(y, s), places=12)

    def test_bootstrap_bins_preserve_ranking_for_crowded_scores(self):
        # exp(-arrival/horizon) scores crowd near 0; fixed-width bins once destroyed the
        # ranking and produced intervals that excluded the point estimate
        rng = np.random.default_rng(4)
        rows = []
        for e in range(8):
            arr = rng.exponential(600, 5000)
            y = rng.random(5000) < np.exp(-arr / 400)
            rows.append({"event": f"e{e}", "s": np.exp(-arr / 30.0).astype(np.float32), "y": y, "burned": np.zeros(5000, bool)})
        exact = evaluate.average_precision(*evaluate._flat(rows, "all"))
        b = evaluate.bootstrap(rows, 0.37, "all", n=100)
        self.assertLess(abs(b["binnedMinusExactAP"]), 0.01)
        self.assertLessEqual(b["ap95"][0], exact + 0.01)
        self.assertGreaterEqual(b["ap95"][1], exact - 0.01)

    def test_average_precision(self):
        self.assertAlmostEqual(evaluate.average_precision(np.array([0.9, 0.8, 0.1]), np.array([1, 0, 1])), (1 + 2 / 3) / 2)
        self.assertIsNone(evaluate.average_precision(np.array([0.5]), np.array([0])))


class TiffHeader(unittest.TestCase):
    def test_parse_minimal_geotiff_header(self):
        # Build a tiny little-endian TIFF IFD with the tags _tiff_header reads.
        entries, extra = [], b""
        base = 8 + 2 + 12 * 8 + 4

        def add(tag, typ, cnt, val_bytes=None, val=0):
            nonlocal extra
            if val_bytes is None:
                entries.append(struct.pack("<HHII", tag, typ, cnt, val))
            else:
                entries.append(struct.pack("<HHII", tag, typ, cnt, base + len(extra)))
                extra += val_bytes
        add(256, 3, 1, val=10)
        add(257, 3, 1, val=20)
        add(277, 3, 1, val=2)
        add(33550, 12, 3, struct.pack("<3d", 375.0, 375.0, 0.0))
        add(33922, 12, 6, struct.pack("<6d", 0, 0, 0, 500000.0, 4000000.0, 0))
        add(34735, 3, 8, struct.pack("<8H", 1, 1, 0, 1, 3072, 0, 1, 32610))
        xml = b'<GDALMetadata><Item name="DESCRIPTION" sample="0" role="description">a</Item><Item name="DESCRIPTION" sample="1" role="description">b</Item></GDALMetadata>\x00'
        add(42112, 2, len(xml), xml)
        add(259, 3, 1, val=1)
        raw = b"II*\x00" + struct.pack("<I", 8) + struct.pack("<H", 8) + b"".join(entries) + b"\x00" * 4 + extra
        h = _tiff_header(raw)
        self.assertEqual((h["width"], h["height"], h["epsg"]), (10, 20, 32610))
        self.assertEqual(h["bounds"], [500000.0, 4000000.0 - 20 * 375, 500000.0 + 10 * 375, 4000000.0])
        self.assertEqual(h["bands"], ["a", "b"])


if __name__ == "__main__":
    unittest.main()
