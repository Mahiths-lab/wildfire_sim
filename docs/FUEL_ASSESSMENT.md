# Area fuel context and stock-video review

In **Weather**, select a location, then see **Area fuels & burning conditions** below the moisture readings. Choose a 1, 2 or 5 km square window. Nine sparse sample points query **2025 Annual NLCD Collection 1.2** through Esri's public image service. Source pixels are 30 m; nine samples do not provide complete 30 m coverage or vegetation area percentages. Data is historical and can have changed since 2025. Coverage is the conterminous United States; unavailable samples stay unavailable.

Source: [USGS Annual NLCD](https://www.usgs.gov/centers/eros/science/annual-national-land-cover-database), served by [Esri Living Atlas](https://www.arcgis.com/home/item.html?id=32e2ccc6416746a9a72b4d216813f84f), using the documented [Get Samples API](https://developers.arcgis.com/rest/services-reference/enterprise/get-samples/). The service's live catalog was verified to expose `Annual_NLCD_LndCov_2025_CU_C1V2`. Requests explicitly select `Year=2025` and the `None` raster function to obtain original classes rather than display colors. The normalizer rejects different years, versions, resolutions and mismatched coordinates.

## LANDFIRE fuels and dead fuel moisture (added)

The same panel now also shows:

- **LANDFIRE 2025 fuels** for the nine sample points via `POST /api/landfire` (`lib/landfire-service.mjs`): Scott & Burgan fire-behaviour fuel model (FBFM40), canopy cover (%), canopy height (m), canopy base height (m) and canopy bulk density (kg/m³), sampled from LANDFIRE's public ImageServer at 30 m. Surface loads in kg/m² (dead, live, 1-h) and fuel-bed depth come from the Scott & Burgan (2005) table for the mapped class (`lib/landfire-fuels.mjs`). They are **assigned parameters, not measurements**. Canopy values are LANDFIRE **modelled estimates**. None of these is the Simulation tab's fuel-density percentage. The proxy uses the same policy as `/api/land-cover`: fixed provider, nine validated points, 24-hour cache, request coalescing, 20 uncached requests per minute and a provider-429 cooldown. Failures never produce substitute values.
- **Dead fuel moisture estimate** (`lib/dead-fuel-moisture.mjs`): 1-h and 10-h timelag classes from Open-Meteo hourly temperature, humidity and precipitation, using Simard (1968) equilibrium moisture and timelag relaxation with rain wetting (the same equations as `pipeline/fuel_state.py`). Values are in % of dry mass and are not clipped to 100. They are shown only after 3 h (1-h class) or 24 h (10-h class) of hourly history. 100-h and 1000-h classes are not estimated because the available history is too short. **Set simulation fuel moisture to this 10-h estimate** copies the value into the Simulation's moisture control. The inspector then states its origin and that the solver coefficient remains uncalibrated.

## What is inferred

Forests, shrubs, grass, crops, pasture and wetlands indicate potential vegetative fuels. Developed classes contain an unknown mixture of structures, pavement and vegetation. Water, ice and barren classes indicate limited vegetative cover, not a guarantee of safety. A land-cover class is not a calibrated fire-behavior fuel model, and a building label does not reveal its construction materials.

The exported `wildfire-fuel-context/v1` object combines these classes with **location-matched** Open-Meteo conditions or the selected forecast timestamp. Stale weather and weather for another location are excluded. Soil water remains separate from fuel moisture. Unreviewed stock-footage labels have no verified relationship to Davis or another selected location and are excluded from this geographic assessment.

The flammability value remains **null / not quantified**. The application has not measured live/dead fuel moisture, load, species, curing or structure composition, and has no calibrated local ignition model. It does not invent an ignition percentage, material-specific spread rate or operational risk rating. Exporting the context prepares inputs for a later validated model; it does not establish prediction accuracy.

## Implementation

- `lib/fuel-assessment.mjs`: geographic sampling, class interpretation, strict response normalization and reusable weather/fuel context.
- `lib/land-cover-service.mjs`: fixed-provider `POST /api/land-cover` proxy; exactly nine valid coordinates; 20-second upstream timeout; coalesced requests; 24-hour, 128-entry cache; 20 uncached requests/minute; provider 429 cooldown.
- `components/ember/FuelAssessment.jsx`: independent location fetch alongside weather, request-key checks to prevent old-location display, explicit errors, window selection and JSON export.
- Existing fire propagation and the material CNN are unchanged by these land-cover labels.

Run the existing app with `pnpm dev`. No land-cover key is needed. Tests run with `pnpm test`; the new tests cover response validation, missing data, stale/misaligned weather, forecast time semantics, cache coalescing, API bounds and rate limits.

## Pexels review

Inspected the user's wildfire search and selected [Wildfire in a Forest, by Arnav Kainthola](https://www.pexels.com/video/wildfire-in-a-forest-7533265/). The downloaded clip is approximately 14.9 seconds, 1920 × 1080, approximately 29.97 fps. Pexels lists April 16, 2021; this is **not assumed to be the recording date**. Recording location, capture timestamp, camera calibration, geographic scale and verified fire perimeter are unknown. A second inspected [24-second aerial smoke clip](https://www.pexels.com/video/aerial-view-of-forest-wildfire-smoke-spread-31129960/) has dense smoke obscuring much of the surface.

One manually selected clip was downloaded through its page media control; no bulk scraper or Pexels dataset harvester was added. See the [Pexels license](https://www.pexels.com/license/) and [terms, section 8](https://www.pexels.com/terms-of-service/) concerning unauthorized automated collection, including ML collection. No stock source files are redistributed in Git.

`ml/label_video.py` runs the actual locally fine-tuned **Meta DETR/ResNet-50** detector at its prior fixed 0.30 threshold, on 0.5-second samples. It outputs a review video, frame boxes with provenance/confidence, camera-match checks and a contact sheet. The model's thermal training class is displayed as **fire-like region (unverified)** on RGB footage, never as a temperature measurement. No thermal masks or weather values are synthesized. The timeline has candidate first-half, gap and second-half groups, but no training is performed on unreviewed predictions and no spread score is computed without independent ground truth.

Local run, from the repository root, using the previously configured Python environment:

```powershell
python ml/label_video.py ml/local/stock/pexels-7533265/source.mp4 --output ml/local/stock/pexels-7533265 --source-url https://www.pexels.com/video/wildfire-in-a-forest-7533265/ --license Pexels
```

The initial pilot generated numerous overlapping fire-like boxes and did not identify the requested smoke/rock/tree/shrub/house classes at the fixed threshold. This is a failed label-quality result, not verified training data. Review/correction and better independently supervised training are required.

## Getty review

The requested Getty gallery encountered a security-verification screen in the browser. Public Getty listings and the [Getty Content License Agreement, section 3(k)](https://www.gettyimages.com/eula) were checked. Standard rights explicitly exclude ML training, fine-tuning and evaluation without separate Getty authorization. No Getty footage was downloaded, purchased, used for model labeling, or added to training. A normal paid stock license or watermarked preview is not treated as permission for ML use.
