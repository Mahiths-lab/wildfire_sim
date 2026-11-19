"""Read data cells only from the supplied archive; never execute archive content."""
import csv
import io
import json
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
destination = root / "public" / "data"
destination.mkdir(parents=True, exist_ok=True)
countries = {}
files = []
with zipfile.ZipFile(sys.argv[1]) as archive:
    for entry in archive.infolist():
        if not entry.filename.endswith(".csv"):
            continue
        rows = list(csv.DictReader(io.StringIO(archive.read(entry).decode("utf-8-sig"))))
        files.append({"name": entry.filename, "rows": len(rows), "columns": list(rows[0])})
        # Write original bytes under a fixed, bounded filename, not an archive path.
        index = int(entry.filename.split("-", 1)[0].strip())
        (destination / f"source-{index}.csv").write_bytes(archive.read(entry))
        for row in rows:
            country = countries.setdefault(row["Entity"], {"name": row["Entity"], "code": row["Code"], "annual": [], "share": [], "perFire": [], "landcover": [], "weekly": {}})
            year = int(row["Year"])
            values = [float(v) if v.strip() else None for k, v in row.items() if k not in ("Entity", "Code", "Year")]
            if index == 1:
                country["weekly"][str(year)] = values
            else:
                field = {2: "annual", 3: "share", 4: "perFire", 5: "landcover"}[index]
                country[field].append([year, *values])

payload = {"source": "User-supplied archive.zip", "files": files, "countries": sorted(countries.values(), key=lambda c: c["name"]), "weeklyYears": list(range(2024, 2011, -1)), "notes": "Country-level historical context only. No ignition coordinates, local fuels, or elevation. The Year column in source-1 is a week number. No local spread model is fitted to these aggregates."}
(destination / "wildfires.json").write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
print(json.dumps({"files": files, "entities": len(countries), "usaAnnual": countries.get("United States", {}).get("annual"), "jsonBytes": (destination / "wildfires.json").stat().st_size}))
