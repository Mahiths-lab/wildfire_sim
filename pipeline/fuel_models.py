"""Scott & Burgan (2005) 40 standard fire-behaviour fuel models, in SI units.

Source: Scott, J.H.; Burgan, R.E. 2005. Standard fire behavior fuel models: a
comprehensive set for use with Rothermel's surface fire spread model.
Gen. Tech. Rep. RMRS-GTR-153. USDA Forest Service (public domain). Values were
taken from the FireBench transcription (wirc-sjsu/firebench,
data/fuel_models/data_ScottandBurgan40.csv, Apache-2.0) and spot-checked
against the GTR table.

IMPORTANT: these loads are *parameters assigned to a fuel-model class*, not
measurements at a pixel. LANDFIRE assigns a class by rules from vegetation
type, cover and height. Converting class -> kg/m^2 gives a nominal fuel bed
for Rothermel-type modelling; it does not observe the fuel actually present.
"""
from __future__ import annotations

TON_AC_TO_KG_M2 = 907.18474 / 4046.8564224  # 0.2241702
FT_TO_M = 0.3048
PER_FT_TO_PER_M = 1 / 0.3048

_CSV = """GR1,0.1,0,0,0.3,0,dynamic,2200,2000,9999,0.4,15
GR2,0.1,0,0,1,0,dynamic,2000,1800,9999,1,15
GR3,0.1,0.4,0,1.5,0,dynamic,1500,1300,9999,2,30
GR4,0.25,0,0,1.9,0,dynamic,2000,1800,9999,2,15
GR5,0.4,0,0,2.5,0,dynamic,1800,1600,9999,1.5,40
GR6,0.1,0,0,3.4,0,dynamic,2200,2000,9999,1.5,40
GR7,1,0,0,5.4,0,dynamic,2000,1800,9999,3,15
GR8,0.5,1,0,7.3,0,dynamic,1500,1300,9999,4,30
GR9,1,1,0,9,0,dynamic,1800,1600,9999,5,40
GS1,0.2,0,0,0.5,0.65,dynamic,2000,1800,1800,0.9,15
GS2,0.5,0.5,0,0.6,1,dynamic,2000,1800,1800,1.5,15
GS3,0.3,0.25,0,1.45,1.25,dynamic,1800,1600,1600,1.8,40
GS4,1.9,0.3,0.1,3.4,7.1,dynamic,1800,1600,1600,2.1,40
SH1,0.25,0.25,0,0.15,1.3,dynamic,2000,1600,1600,1,15
SH2,1.35,2.4,0.75,0,3.85,static,2000,9999,1600,1,15
SH3,0.45,3,0,0,6.2,static,1600,9999,1400,2.4,40
SH4,0.85,1.15,0.2,0,2.55,static,2000,1800,1600,3,30
SH5,3.6,2.1,0,0,2.9,static,750,9999,1600,6,15
SH6,2.9,1.45,0,0,1.4,static,750,9999,1600,2,30
SH7,3.5,5.3,2.2,0,3.4,static,750,9999,1600,6,15
SH8,2.05,3.4,0.85,0,4.35,static,750,9999,1600,3,40
SH9,4.5,2.45,0,1.55,7,dynamic,750,1800,1500,4.4,40
TU1,0.2,0.9,1.5,0.2,0.9,dynamic,2000,1800,1600,0.6,20
TU2,0.95,1.8,1.25,0,0.2,static,2000,9999,1600,1,30
TU3,1.1,0.15,0.25,0.65,1.1,dynamic,1800,1600,1400,1.3,30
TU4,4.5,0,0,0,2,static,2300,9999,2000,0.5,12
TU5,4,4,3,0,3,static,1500,9999,750,1,25
TL1,1,2.2,3.6,0,0,static,2000,9999,9999,0.2,30
TL2,1.4,2.3,2.2,0,0,static,2000,9999,9999,0.2,25
TL3,0.5,2.2,2.8,0,0,static,2000,9999,9999,0.3,20
TL4,0.5,1.5,4.2,0,0,static,2000,9999,9999,0.4,25
TL5,1.15,2.5,4.4,0,0,static,2000,9999,1600,0.6,25
TL6,2.4,1.2,1.2,0,0,static,2000,9999,9999,0.3,25
TL7,0.3,1.4,8.1,0,0,static,2000,9999,9999,0.4,25
TL8,5.8,1.4,1.1,0,0,static,1800,9999,9999,0.3,35
TL9,6.65,3.3,4.15,0,0,static,1800,9999,1600,0.6,35
SB1,1.5,3,11,0,0,static,2000,9999,9999,1,25
SB2,4.5,4.25,4,0,0,static,2000,9999,9999,1,25
SB3,5.5,2.75,3,0,0,static,2000,9999,9999,1.2,25
SB4,5.25,3.5,5.25,0,0,static,2000,9999,9999,2.7,25"""

# LANDFIRE FBFM40 integer codes
_GROUP_BASE = {"GR": 100, "GS": 120, "SH": 140, "TU": 160, "TL": 180, "SB": 200}
NONBURNABLE = {91: "NB1 urban/developed", 92: "NB2 snow/ice", 93: "NB3 agriculture",
               98: "NB8 open water", 99: "NB9 bare ground"}

MODELS: dict[int, dict] = {}
for line in _CSV.splitlines():
    c = line.split(",")
    code = _GROUP_BASE[c[0][:2]] + int(c[0][2:])
    l1, l10, l100, lh, lw = (float(v) * TON_AC_TO_KG_M2 for v in c[1:6])
    MODELS[code] = {
        "name": c[0], "group": c[0][:2], "dynamic": c[6] == "dynamic",
        "load_1h_kg_m2": l1, "load_10h_kg_m2": l10, "load_100h_kg_m2": l100,
        "load_live_herb_kg_m2": lh, "load_live_woody_kg_m2": lw,
        "dead_load_kg_m2": l1 + l10 + l100, "live_load_kg_m2": lh + lw,
        "total_load_kg_m2": l1 + l10 + l100 + lh + lw,
        "sav_1h_per_m": float(c[7]) * PER_FT_TO_PER_M,
        "depth_m": float(c[10]) * FT_TO_M,
        "dead_extinction_moisture_pct": float(c[11]),
    }

GROUPS = ["NB", "GR", "GS", "SH", "TU", "TL", "SB"]


def group_of(code: int) -> str | None:
    if code in NONBURNABLE:
        return "NB"
    m = MODELS.get(code)
    return m["group"] if m else None
