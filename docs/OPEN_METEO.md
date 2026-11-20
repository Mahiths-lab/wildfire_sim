# Open-Meteo weather and moisture integration

This extends the existing React 19 / Vinext / Vite app, Cloudflare Worker API, and canvas terrain map. No map library or package dependency was added. The deterministic three-hour spread approximation and Hugging Face Qwen scenario remain experimental and unvalidated; this integration supplies environmental inputs, not a trained risk model or fire detection system.

## Run and use

Install Node.js 22.13+ and pnpm 11.25, then run `pnpm install` and `pnpm dev`. Open http://127.0.0.1:5173/ and select **Weather**. The existing WeatherAPI key remains in ignored local configuration and is never needed or sent to Open-Meteo.

Search for a location and explicitly choose a candidate; enter latitude/longitude; or click the terrain map. Right-drag pans, while scrolling/pinching or the existing controls resize the terrain. Mercator map selection supports 85°S–85°N. The selected coordinate is requested independently of the regional grid. The readout shows requested coordinates; exports also preserve the provider's selected model-cell coordinates and elevation.

Choose wind speed/direction, gust intensity, humidity, or any soil layer. The timeline offers current modeled conditions and hourly forecasts within a 24/48/72-hour horizon. Wind arrows point toward `(wind_direction_10m + 180) % 360`, with north at the top. Colors encode speed or moisture; dashed-circle size indicates relative gust strength. These are forecast snapshots, not tracked air parcels. Wind colors span 0–80 km/h, gusts 0–120 km/h, RH 0–100%, and soil water 0–0.6+ m³/m³. Colors saturate above the legend range; readouts retain the actual returned value. Gray means missing data. No additional spatial interpolation is performed.

**Soil water is not vegetation fuel moisture.** Soil depth values are volumetric water content, not percentages of live vegetation or dead fuel moisture. The user fuel-moisture slider remains separate and is never set from soil water.

## Explicit model and supported variables

Requests use `https://api.open-meteo.com/v1/forecast`, `models=dwd_icon_global_native`, `timeformat=unixtime`, `timezone=GMT`, km/h, °C, mm, and `cell_selection=nearest`. ICON Global Native was verified against the live API on November 19, 2026, with all fields below available for Davis. Availability elsewhere is checked in each response, never assumed or filled with synthetic readings. This explicit native identifier avoids relying on a changing Best Match mixture or the remapped ICON feeds being retired in late November 2026.

| Variable | Units | Interpretation |
|---|---|---|
| `wind_speed_10m` | km/h | Wind magnitude at 10 m |
| `wind_direction_10m` | degrees | Meteorological FROM, clockwise from north |
| `wind_gusts_10m` | km/h | Maximum over preceding interval |
| `temperature_2m`, `dew_point_2m` | °C | Temperature/dew point at 2 m |
| `relative_humidity_2m` | % | Atmospheric relative humidity |
| `vapour_pressure_deficit` | kPa | Provider-calculated VPD; British spelling is the API name |
| `precipitation` | mm | Total precipitation over preceding interval, including snow water equivalent |
| `rain`, `showers` | mm | Large-scale and convective rainfall, separately |
| `precipitation_probability` | % | Preceding-interval probability from matching ICON ensemble members |
| `shortwave_radiation` | W/m² | Preceding-interval mean radiation |
| `soil_moisture_0_to_1cm` | m³/m³ | Surface soil water |
| `soil_moisture_1_to_3cm`, `soil_moisture_3_to_9cm` | m³/m³ | Near-surface soil water |
| `soil_moisture_9_to_27cm`, `soil_moisture_27_to_81cm` | m³/m³ | Deeper soil water |

The native triangular deterministic grid is approximately 13 km; it is distinct from the terrain tile resolution. Precipitation probability comes from ensemble data, whose effective resolution may differ. Forecast API responses do not provide exact model-run initialization, so the export uses `modelRunInitializedAt: null`. Retrieval time and API generation duration are never represented as issuance times.

Current API output uses a 15-minute valid interval but is a modeled estimate, not a live station observation. ICON Global runs normally update every six hours. Hourly data is requested with 24 past hours and 76 forecast hours: the extra forecast hours support a three-hour simulation launched near the 72-hour visualization boundary. Past hourly values are past modeled conditions, not verified rain-gauge observations. The recent-rain field sums rain plus showers across 24 complete hourly intervals; missing coverage yields null. Summed rounded provider fields can differ slightly from summed total precipitation.

## Regional sampling and performance

The requested maximum is one area sample, 3×3, or 4×4, plus the exact selected point. Actual rows and columns are reduced so regional sample spacing is at least 13, 20, or 40 km. A map smaller than a model cell uses one area sample. Returned model coordinates are counted to expose repeated cells; separate requested coordinates are not claimed to be independent measurements. Several displayed samples can share one native cell. Sample rectangles represent sampled areas, not exact native triangular cell boundaries.

Coordinates are sent in one bulk request; the server enforces a 25-coordinate ceiling (the current UI uses at most 17). Per-coordinate caching lasts 15 minutes and reuses valid coordinates across requests. Identical concurrent batches share transport. The server caches up to 128 coordinate results; the client retains at most eight region bundles. Searches are separately cached for one day, with 64 entries. Requests are debounced by 650 ms while map/selection state changes.

The page refreshes current modeled values every 15 minutes. That does not imply a new ICON run every 15 minutes; the six-hour run cadence remains visible. Existing selected-current Open-Meteo scenarios also refresh on this cadence. Future scenarios remain explicitly labeled forecasts and are not silently advanced to a new time.

The server uses conservative process-local weighted budgets below the documented free limits, timeouts, bounded caches, and `Retry-After` cooldown on provider 429 responses. The endpoint has no force-cache-bypass option. These are single-process safeguards, not shared enforcement across a distributed deployment. Production scale requires shared quota/cache infrastructure and an appropriate Open-Meteo plan. The free endpoint is for non-commercial use; data attribution is retained in the UI and export.

## API and reusable prediction interface

`POST /api/open-meteo` accepts:

```json
{"coordinates":[{"lat":38.545,"lon":-121.7394}]}
```

`POST /api/open-meteo/search` accepts `{"query":"Davis, California"}` and returns explicit location candidates. Only these fixed upstream forecast and geocoding hosts can be called; caller-provided URLs are not accepted. Cross-origin POST requests, excessive bodies, bad coordinates, unsupported methods, malformed arrays, incorrect units and invalid timestamps are rejected.

Modules:

- `lib/open-meteo-service.mjs`: bounded API proxy, bulk cache, budgets, cooldown and geographic search.
- `lib/open-meteo-data.mjs`: verified variable schema, normalization, regional grid, time selection, freshness, ML export and simulation adapter.
- `lib/open-meteo-client.mjs`: browser transport and request sharing.
- `lib/weather-layer.mjs`: map-layer definitions, unit legends, color scale and direction rendering.
- `components/ember/WeatherExplorer.jsx`: controls, selected point, timeline and export.

Call `prepareWeatherDataset(bundle)` to get the `wildfire-weather/v1` interface. Its records include requested coordinates, selected model-cell coordinates/elevation, UTC timestamp, `current_modeled`, `forecast` or `past_modeled` kind, accumulation interval, all nullable values, source, model identifier, approximate resolution, and retrieval time. Units and variable definitions are provided once at the top level. The export also carries recent modeled precipitation, staleness, model-run limitations, grid sampling metadata and the selected timestamp.

Call `toSimulationWeather(bundle, index, timestamp, name)` to obtain the existing numerical/LLM interface. A null timestamp means the current modeled record; a forecast timestamp remains a forecast. Required wind/temperature/RH values must be present. The adapter retains optional moisture fields in `current.environment` and subsequent hourly environments and limits the scenario sequence to 12 hours. The solver still uses a point forecast uniformly, not the full regional field. The LLM receives environmental units and explicit soil/fuel distinctions; soil moisture does not automatically change the spread model. No automatic training or accuracy claim is made.

## Missing values, stale data and errors

Null, absent, non-finite and out-of-range field values remain null. Unknown units, malformed coordinate batches and non-monotonic hourly time axes reject the response. Missing optional layers show gray and `Unavailable`. Missing required scenario inputs prevent the handoff. Soil values are never replaced by fuel settings, zero, another soil depth or demo measurements.

Data is stale when the 15-minute cache window expires or a current modeled timestamp is more than 90 minutes old. A stale warning is shown and the simulation handoff is disabled. The reusable adapter and server-side LLM endpoint also reject stale Open-Meteo input. Future records keep their timestamps/type; past forecasts cannot be reclassified as current observations. Request failures show an error and retry action; no synthetic fallback is shown on the regional weather map.

## Validation

Run `pnpm test`, `pnpm exec tsc --noEmit`, and `pnpm build`. The suite contains 39 tests covering the prior simulation/terrain logic and new variable names, unit validation, null/zero handling, timeline semantics, bulk cache sharing, expiry, model-cell duplicates, quota cooldown, coordinate validation, geocoding candidates, ML schema, wind direction, and the LLM moisture boundary. Fixtures are explicitly synthetic test transport, never application readings.

Live checks used the actual local Worker routes for multi-coordinate Davis forecasts and geographic search. Browser QA used an isolated headless Chrome/Playwright session because the Browser plugin was unavailable, exercised the layer selector, 72-hour time control, JSON export, simulation handoff, geographic selection and desktop/mobile layouts. Authenticated Hugging Face inference is still unverified without a user token. Passing software tests does not establish wildfire prediction accuracy.

## Primary references

- [Open-Meteo Forecast API](https://open-meteo.com/en/docs): documented variables, units, bulk coordinate requests and time semantics.
- [Open-Meteo DWD ICON API](https://open-meteo.com/en/docs/dwd-api): model selection, availability and update cadence.
- [Open-Meteo geocoding](https://open-meteo.com/en/docs/geocoding-api): location search and GeoNames attribution.
- [Open-Meteo model timings](https://open-meteo.com/en/docs/model-updates): run initialization versus availability and retrieval.
- [DWD ICON tutorial](https://www.dwd.de/EN/ourservices/nwp_icon_tutorial/pdf_volume/icon_tutorial2025_en.pdf?__blob=publicationFile&v=3): native ICON grid context.
- [Open-Meteo terms](https://open-meteo.com/en/terms): free-service limits, non-commercial usage and licensing.
