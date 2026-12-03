# Wildfire Sim

A barebones wildfire movement research prototype, starting in **Davis, California**. Built with React, Vinext/Vite and a Cloudflare Worker.

Source is versioned in the private GitHub repository. Clone it, run `pnpm install` and `pnpm dev`, then open `http://127.0.0.1:5173/`. On Windows, `Start-Wildfire-Sim.cmd` starts an installed checkout. See [TEAM_SETUP.md](TEAM_SETUP.md). API credentials are supplied separately.

## Open-Meteo regional weather

Open the **Weather** tab. Search for a place, enter coordinates, or click the existing terrain map. Wind, gust, humidity and five soil-depth layers support a 24/48/72-hour forecast slider. Select **Use selected weather in simulation** to pass the selected point and time to the existing baseline/LLM pipeline. No Open-Meteo key is needed for the non-commercial endpoint. Your WeatherAPI integration remains available.

See [Open-Meteo implementation and API guide](docs/OPEN_METEO.md) for variables, caching, model resolution, missing-data handling, JSON schema, and validation.

The Weather tab also shows **Area fuels & burning conditions**, combining real 2025 USGS land-cover samples with location-matched weather. Export the context for ML; actual flammability remains unquantified without measured fuel properties and a validated model. See [fuel context and stock-video review](docs/FUEL_ASSESSMENT.md).

## Use the app

For the integrated ML experiment, select **Load forest ML scenario** on the Simulation tab, then **Run simulation**. It uses the real trained CNN in your browser with an explicit contribution slider and the existing weather/terrain baseline. Urban training is unavailable, so a mapped forest preset is used. The checkpoint is weak and the coupling is unvalidated; see [Forest ML implementation](docs/FOREST_ML.md).

The simulator loads a separate geographic NLCD raster to block mapped water, perennial ice / snow and unknown cells. Spread pauses until mapped land is available, and ignition on water gives zero burned area. Shorelines are approximate at the displayed resolution. These barriers and real elevation belong to the geographic solver; they were not learned by the CNN. See [burn-barrier implementation and limits](docs/BURN_BARRIERS.md).

The separate [local DETR and material CNN experiment](ml/README.md) downloads real research fire frames, proposes object labels, trains on the first half and evaluates the held-out half against thermal proxies. It does not replace the web simulation or establish real-world spread accuracy.

1. The local app automatically uses WEATHERAPI_KEY from its ignored `.dev.vars` file when configured. Otherwise, select **Connect WeatherAPI** and enter your WeatherAPI.com key. Search for a city or latitude,longitude. The server requests current conditions and hourly forecasts over HTTPS; the open page refreshes every five minutes.
2. Enter a **Hugging Face token** with **Inference Providers** permission in the movement panel. The configured model is [Qwen/Qwen2.5-7B-Instruct](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct), routed through Featherless AI by Hugging Face.
3. Select **Generate prediction**. The LLM reads the current/hourly weather, fuel settings, a short national history and up to four imported examples matched by wind similarity. It returns movement bearing, head spread rate, angular uncertainty, and an explanation for 60/120/180 minutes.
4. Enable the LLM scenario to drive the grid animation; compare it with the weather baseline, move ignition, change fuel, scrub time, or run playback. Changing scenario inputs invalidates prior model output.

Without WeatherAPI credentials, the Simulation tab starts with explicit **demo weather**; the Weather tab provides real Open-Meteo modeled estimates without a key. No model prediction is fabricated. Demo LLM requests require a checked opt-in. Credentials remain in page memory and are sent through same-origin server proxies; they are not written to localStorage, sessionStorage, source, or URLs in the browser. Weather/location/scenario data is sent to WeatherAPI and Hugging Face/its selected inference provider as appropriate. Provider credits/limits apply. Live WeatherAPI retrieval has been verified for Davis using the supplied local key. Authenticated Hugging Face inference remains unverified because its token has not been supplied.

## California fuels, moisture and spread pipeline

A reproducible Python pipeline in `pipeline/` builds an aligned California dataset from WildfireSpreadTS (132 events, 2018–2021, daily 375 m VIIRS detections and weather), pre-fire LANDFIRE 2016 fuels and disturbance, gridMET dead fuel moisture, and independent NIROPS / FEDS perimeters. It compares persistence, the app's existing solver (ported and verified against `lib/fire-model.mjs`), a Rothermel physical baseline, logistic regression and CNNs on whole held-out 2021 events, with feature ablations, multi-day rollouts and a separate dead-fuel-moisture check. The **Evaluation** tab replays held-out fires; the **Weather** tab now shows LANDFIRE 2025 fuel models, canopy fuels and modelled 1-h / 10-h dead fuel moisture. See [the pipeline, source inventory and gap matrix](docs/DATA_PIPELINE.md) and [generated results](ml/RESULTS_PIPELINE.md). Raw data (~13 GB) stays in ignored `data/pipeline/`; the committed manifest and example records are in `data/pilot/`.

Headline (28 held-out 2021 events): learned models rank next-day fire detections better than persistence and the existing solver (CNN + Rothermel prior AP 0.611 vs 0.366 and 0.475), but no input group beyond fire state measurably improved held-out skill (weather hurt), and no model beat persistence against independent NIROPS perimeters. The simple dead-fuel-moisture update did not beat persistence. Tests: `pnpm test` (62 JS tests, including the LANDFIRE proxy, moisture estimator and evaluation-file decoder) and `python -m unittest pipeline.test_pipeline` (19 Python tests, including a check that the Python solver port matches `lib/fire-model.mjs`).

## Data included

| Source | Included in this checkout |
|---|---|
| [Kaggle WildFires](https://www.kaggle.com/datasets/imtkaggleteam/wildfires) / uploaded archive | All five original CSVs: **27,241 rows, 258 entities**. Identical archive content retained once. |
| [WildfireSpreadTS](https://zenodo.org/records/8006177) | One real 23-band GeoTIFF summarized from the official ZIP with bounded range reads. Provider band names and provenance retained. Full 48.4 GB archive not downloaded. |
| [NIROPS](https://data.mendeley.com/datasets/95rj5d379g/2) | Source catalog + shapefile/DBF/GeoJSON import adapter. **Observations not downloaded**; repository file API rejected access. Full shapefile ZIP is approximately 1.29 GB. |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/active_fire/) | 200 actual NOAA-20 VIIRS observations from an acquired 24-hour snapshot in 36–41°N, 124–119°W. These are thermal detections, not confirmed fires or polygons. Snapshot timestamps are preserved. |
| [Google Next Day Wildfire Spread](https://github.com/google-research/google-research/tree/master/simulation_research/next_day_wildfire_spread) | First 16 complete records from the training shard linked by the authors on Kaggle. TFRecord CRC32C checks verified. Wind/temperature summaries and observed active-mask counts retained. |
| [UC Irvine / CECS](https://cecs.ess.uci.edu/fire-progression/) | Source catalog + exported GeoJSON/CSV importer. **Observations not downloaded**; source host timed out. Related FEDS products are not substituted. |

The Dataset tab shows exact import status, country charts, weekly cumulative values, land cover, original file downloads and observation details. Additional normalized CSV, JSON, or exported GeoJSON imports remain in the current session; export observations to preserve them. Raw scientific formats can be converted locally and then imported.

### Reproduce imports

```sh
python scripts/import-wildfires.py /path/to/archive.zip
python scripts/fetch-public-samples.py
python scripts/import-public-samples.py
python scripts/sample-wildfirespreadts.py
python -m pip install -r requirements-data.txt
python scripts/convert-research.py --source wildfirespreadts --input data/downloads/wildfirespreadts-sample.tif --output observations.json
python scripts/convert-research.py --source nirops --input NIROPS.zip --output nirops-observations.json --limit 1000
```

The local converter reads provider band descriptions; it does not guess channel order. GRIDMET wind m/s is converted to km/h and Kelvin to Celsius. Wind directions are summarized with sine and cosine. Specific humidity remains separate from relative humidity. NIROPS ZIP conversion reads DBF attributes without extracting archive paths, converts acres to hectares, and does not claim to load geometry or local weather. The partial Google sample parser validates complete TFRecords without requiring TensorFlow. Cached research downloads and local scientific dependencies are ignored by Git.

## Development

Requires Node.js 22.13+ and pnpm 11.25.

```sh
pnpm install
pnpm dev
pnpm test
pnpm build
```

Local URL: `http://127.0.0.1:5173/`. Source entrypoints: `components/ember/App.jsx`, `lib/fire-model.mjs`, `lib/weather-service.mjs`, `lib/llm-service.mjs`, and `worker/index.ts`. The shared hosting manifest contains no account-specific Site identity.

## Interpretation and validation

The numerical baseline is a deterministic eight-neighbor travel-time approximation on a 121×121 computational grid covering the current real geographic extent. Wind affects direction/speed; fuel density, moisture, temperature, humidity and a bounded elevation-derived slope factor affect the exploratory rate. Positive local slope accelerates uphill propagation; the factor is capped to 0.5–2× and is not calibrated. The LLM scenario replaces the directional head rate with its three generated steps. Neither the baseline nor the general-purpose LLM is fitted or validated against observed perimeters. The LLM has **not been fine-tuned on these imported datasets**. Example retrieval is prompt context, not training.

The map uses real USGS topographic tiles and decoded Mapzen elevation tiles from AWS. The fire overlay remains an illustrative simulation, not an observed fire. A point weather forecast is applied uniformly; there is no measured spatial wind field, suppression model or real fuel map. Gusts inform pattern labels; sustained wind drives the baseline. LLM rate/uncertainty estimates are uncalibrated. Full operational prediction requires georeferenced fire history, fuel/slope inputs, defensible training/evaluation, and uncertainty calibration.

Verified: 55 core, terrain, Open-Meteo, fuel-context, CNN integration and burn-barrier tests; desktop/mobile UI interactions; schema/error handling; missing-key handling; credential storage behavior; real worker routes; and an explicitly mocked LLM-response UI test. Live Davis weather retrieval, actual browser CNN inference, and Folsom Lake water/land ignition behavior are verified. Authenticated Hugging Face inference remains unverified. Research samples and source credits are documented in `data/source-catalog.json`. WildfireSpreadTS and NIROPS are CC BY 4.0. Consult source licenses and cite the original authors before redistribution.

**Exploratory research only. Do not use for evacuation, emergency response or property-safety decisions.**

The local interface remains barebones, with simple controls and collapsed supporting charts. Real terrain replaces the former plain grid. Local secrets are excluded from source ZIP exports.


## Terrain, trackpad zoom, and themes

- Real map: [USGS The National Map topographic tile service](https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer). Real elevation: [Mapzen Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/). These endpoints need no additional API key. The local proxy only accepts these fixed providers, caches bounded responses, and sends image bytes to the browser.
- Elevation is decoded from Terrarium RGB and sampled at the centers of the simulation cells. The map and elevation share Web Mercator coordinates. Physical distances are corrected for latitude at the center of the view. USGS map detail is strongest in the United States; the elevation source has global coverage up to the supported Mercator latitude. Source resolution and observation dates vary.
- Pinch or two-finger scroll over the map to change its geographic width from **2 to 80 km**. Shift+scroll moves the page. Plus/minus buttons and keys also zoom; Home restores 10 km. The height follows the map’s aspect ratio, maintaining geographic scale. A gesture is debounced to avoid fetching tiles on every wheel event. Only the currently visible map area is requested.
- Zooming anchors the map on the selected ignition, preserving its geographic coordinates and its position in the map. Playback, ignition coordinates and prior predictions continue in the fixed simulation domain while the camera changes. **Use visible area** explicitly starts a new domain; camera zoom does not change the simulation cell size or area. A displayed ignition coordinate and elevation correspond to the selected point on the map.
- The LLM receives measured elevation ranges, ignition elevation and eight local directional slopes when available. Its reference head rates remain exploratory; the grid applies the local slope multiplier separately. If elevation fails, the app explicitly labels the flat-ground assumption and provides a retry control.
- **Light / Dark** changes the interface and the topographic-map filter. The choice is saved under `wildfire-sim-theme` in localStorage; provider credentials are never saved there. Theme changes reuse the same terrain data and do not reset simulation results.
- Terrain source credits are always visible. USGS topographic data credits: The National Map, 3DEP, GNIS, NHD, NLCD, NTD, U.S. Census Bureau, USFS, Natural Earth, U.S. Department of State, and NOAA. Elevation credits and international source licenses: [Mapzen/Tilezen attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md). USGS terrain data is courtesy of the U.S. Geological Survey.

Right-click and hold while dragging the map to pan; the terrain follows the cursor. Release to load the camera area while the original geographic simulation keeps running. Drag the yellow ignition marker to compare another origin at the same elapsed time; left-click also moves ignition inside the simulation boundary. Arrow keys pan when the map is focused. The displayed weather location stays unchanged until you search for another location.

## Spatial simulation and reference layout

The Simulation page now follows the supplied conditions-sidebar / map / statistics layout. Camera pan and zoom preserve playback. Experimental neural cell estimates, fuel-depletion/moisture layers and OSM building responses are documented in [Spatial simulation](docs/SPATIAL_SIMULATION.md). The surrogate is trained on explicit synthetic physical-rule examples, not wildfire outcomes. Urban behavior remains unvalidated.
