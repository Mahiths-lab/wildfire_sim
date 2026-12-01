"""gridMET daily dead-fuel moisture and humidity (Abatzoglou 2013).

Source: University of Idaho / Northwest Knowledge Network THREDDS NetCDF Subset
Service. No key. gridMET is distributed for public use (CC0 per the
climatologylab.org data page); cite Abatzoglou (2013), Int. J. Climatol.

Variables (≈4 km, 1/24°, daily):
  fm100   100-hour dead fuel moisture, percent of dry mass  (MODELLED, NFDRS)
  fm1000  1000-hour dead fuel moisture, percent of dry mass (MODELLED, NFDRS)
  rmin/rmax  daily min/max relative humidity, percent (atmospheric, NOT fuel moisture)
  vpd     mean vapour pressure deficit, kPa
  srad    daily mean downward shortwave radiation at the surface, W m-2
These are model outputs driven by gridded weather, not field measurements.
1-hour and 10-hour classes are not published by gridMET.

Usage: python -m pipeline.gridmet --event 2020/fire_24461623
"""
from __future__ import annotations

import argparse
import json
import urllib.parse
from datetime import date, timedelta

from .common import DATA, fetch, sha256_bytes, utcnow, write_json

# Yearly files on the REACCH mirror of the same THREDDS catalogue. (The
# aggregated thredds.northwestknowledge.net:8080 endpoint timed out on 2026-11-30.)
NCSS = "https://www.reacchpna.org/thredds/ncss/MET/{v}/{v}_{year}.nc"
VARS = {"fm100": "dead_fuel_moisture_100hr", "fm1000": "dead_fuel_moisture_1000hr",
        "rmin": "relative_humidity", "rmax": "relative_humidity",
        "vpd": "mean_vapor_pressure_deficit",
        "srad": "surface_downwelling_shortwave_flux_in_air"}
OUT = DATA / "gridmet"
SPINUP_DAYS = 14  # history before the first fire day, for moisture-trend features


def run(event: str) -> None:
    loc = json.loads((DATA / "wsts" / "fire_locations.json").read_text(encoding="utf8"))[event]
    w, s, e, n = loc["bboxWgs84"]
    pad = 0.1
    d0 = date.fromisoformat(loc["days"][0]) - timedelta(days=SPINUP_DAYS)
    d1 = date.fromisoformat(loc["days"][-1]) + timedelta(days=1)
    dest = OUT / event.replace("/", "_")
    dest.mkdir(parents=True, exist_ok=True)
    meta = {}
    for v, long in VARS.items():
        for year in range(d0.year, d1.year + 1):
            a, b = max(d0, date(year, 1, 1)), min(d1, date(year, 12, 31))
            q = {"var": long, "north": n + pad, "south": s - pad, "east": e + pad, "west": w - pad,
                 "horizStride": 1, "time_start": f"{a}T00:00:00Z", "time_end": f"{b}T00:00:00Z",
                 "accept": "netcdf"}
            url = NCSS.format(v=v, year=year) + "?" + urllib.parse.urlencode(q)
            path = dest / f"{v}_{year}.nc"
            body = path.read_bytes() if path.exists() else fetch(url, label=f"gridmet:{event}:{v}:{year}", timeout=300, cache=False)
            if not body.startswith(b"\x89HDF") and not body.startswith(b"CDF"):
                raise ValueError(f"gridMET {v}: unexpected response {body[:200]!r}")
            if not path.exists():
                path.write_bytes(body)
            meta[f"{v}_{year}"] = {"variable": long, "url": url, "sha256": sha256_bytes(body), "bytes": len(body)}
    write_json(dest / "provenance.json", {"event": event, "start": str(d0), "end": str(d1),
                                          "variables": meta, "retrievedAt": utcnow(),
                                          "note": "Modelled NFDRS dead fuel moisture (percent dry mass); not field observations."})
    print(event, "gridmet:", ", ".join(meta))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--event", nargs="+", required=True)
    for ev in p.parse_args().event:
        run(ev)
