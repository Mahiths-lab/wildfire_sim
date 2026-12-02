"""Reproducible Kaggle discovery using Kaggle's public, unauthenticated API.

Lists datasets for focused queries and records ref, title, licence, size and
last update. It does NOT download datasets (Kaggle downloads need an account
token, which this project does not store). Output: data/pipeline/kaggle/search.json

Usage: python -m pipeline.kaggle_search
"""
from __future__ import annotations

import json
import urllib.parse

from .common import DATA, fetch, utcnow, write_json

QUERIES = [
    "next day wildfire spread", "wildfire spread", "wildfirespreadts", "wildfire progression",
    "fire perimeter", "california wildfire", "fuel moisture", "live fuel moisture",
    "landfire", "fuel load", "wildfire", "imtkaggleteam wildfires", "firms viirs", "burned area",
]
DETAIL = ["imtkaggleteam/wildfires", "fantineh/next-day-wildfire-spread", "georgehulsey/modified-next-day-wildfire-spread",
          "rufaiyusufzakari/enhanced-and-modified-next-day-wildfire-spread", "bronteli/next-day-wildfire-spread-north-america-2012-2023",
          "ehteshamashraf/wildfirespreadts", "z789456sx/ts-satfire", "jacobhedenmalm/deepfire-wildfire-spread",
          "otwildfire/ot-wildfirestate", "firecastrl/us-wildfire-dataset", "valeriamartinh/california-fires-images-and-labels"]


def run() -> None:
    seen = {}
    for q in QUERIES:
        url = "https://www.kaggle.com/api/v1/datasets/list?" + urllib.parse.urlencode({"search": q, "sortBy": "relevance"})
        for d in json.loads(fetch(url, label=f"kaggle-search:{q}")):
            r = seen.setdefault(d["ref"], {"ref": d["ref"], "title": d.get("title"), "url": d.get("url"),
                                           "license": d.get("licenseName"), "bytes": d.get("totalBytes"),
                                           "lastUpdated": d.get("lastUpdated"), "version": d.get("currentVersionNumber"),
                                           "downloads": d.get("downloadCount"), "queries": []})
            r["queries"].append(q)
    details = {}
    for ref in DETAIL:
        d = json.loads(fetch(f"https://www.kaggle.com/api/v1/datasets/view/{ref}", label=f"kaggle-view:{ref}"))
        details[ref] = {"license": d.get("licenseNameNullable"), "bytes": d.get("totalBytesNullable"),
                        "creator": d.get("creatorNameNullable"), "description": (d.get("descriptionNullable") or "")[:4000]}
    write_json(DATA / "kaggle" / "search.json", {"retrievedAt": utcnow(), "queries": QUERIES,
                                                 "results": sorted(seen.values(), key=lambda r: -(r["downloads"] or 0)),
                                                 "details": details})
    print(f"{len(seen)} distinct Kaggle datasets across {len(QUERIES)} queries")


if __name__ == "__main__":
    run()
