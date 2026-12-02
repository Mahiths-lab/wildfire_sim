# California fuels, moisture and spread data pipeline

This document records what data exist for modelling how wildfire spread, remaining fuel and fuel moisture change over time in California forests, what was verified and acquired, what was built from it, and what is still missing. Every number in the results sections comes from `ml/pipeline-results.json`, written by `python -m pipeline.evaluate run`. Nothing was filled in by hand.

**Scope: wildland (forest-first), no urban spread.** No public source records *when* individual structures ignited. CAL FIRE's damage inspection database (DINS) gives damage class and construction details for every structure in an incident, but only the incident start date (verified on the Camp Fire: 23,624 records). Building footprints and WUI maps describe exposure, not spread. Without time-resolved structure observations, structure-to-structure spread can be neither trained nor validated, so the pilot and the app's evaluation stay wildland-only. The Camp Fire (2018) is included as an ordinary wildland event, and its urban portion is not modelled separately.

## 1. Requirements and gap matrix

| Need | Class | Best available for California 2018–2021 | Type of evidence | Status |
|---|---|---|---|---|
| Time-resolved fire state | **Essential target** | WildfireSpreadTS VIIRS VNP14IMG detections, daily, 375 m | Observation (thermal hotspots; cloud/smoke gaps) | Integrated |
| Independent perimeters | Essential evaluation | NIROPS airborne-IR perimeters (2020–2024); FEDS half-daily hulls (2012–2020) | NIROPS: interpreted observation; FEDS: derived from VIIRS | Integrated (evaluation only) |
| Fuel-model class | Essential input | LANDFIRE LF2016 Remap FBFM40, 30 m | Rule-assigned classification | Integrated |
| Surface fuel load (kg/m²), live/dead, 1-h/10-h/100-h, bed depth | Essential input | Scott & Burgan (2005) parameters of the FBFM40 class | **Assigned parameters, not measurements** | Integrated |
| Canopy cover, height, base height, bulk density | Useful input | LANDFIRE CC, CH, CBH, CBD | Modelled estimates (Landsat + plots) | Integrated |
| Fuelbed type, vegetation type | Useful input | LANDFIRE FCCS fuelbed, EVT | Classification | Downloaded; FCCS loadings not joined |
| Disturbance history (pre-fire) | Useful input | LANDFIRE annual disturbance 2017…year−1 | Mapped disturbance | Integrated (staleness flag) |
| Continuity, curing | Useful | Within-cell class fractions; dynamic-model curing in Rothermel | Derived / modelled | Partial |
| Litter and woody debris measured loads | Optional | LANDFIRE Reference Database plots, FIA DWM | Field plots | **Gap**: not co-located, not acquired |
| Dead fuel moisture 100-h / 1000-h | Essential input | gridMET fm100, fm1000 (daily 4 km) | Modelled (NFDRS) | Integrated |
| Dead fuel moisture 1-h / 10-h | Essential input | Derived: Simard EMC; 10-h timelag state | Derived estimate | Integrated |
| Dead fuel moisture reference | Evaluation | California DFM reanalysis 2000–2020 (RAWS 10-h assimilated) | Model constrained by sensors | Evaluation only (licence not stated) |
| RAWS 10-h fuel-stick observations | Evaluation | WRCC, FEMS, Synoptic | Sensor observation | **Blocked**: registration or token required |
| Live fuel moisture with species and dates | Essential for live-fuel dynamics | NFMD/FEMS; Dryad southern-California chaparral (CC0) | Field observation | **Blocked**: no bulk API; Dryad refuses scripted download; no overlap with pilot fires |
| Live fuel moisture maps | Optional input | Stanford/Konings 250 m LFMC | Modelled | **Blocked**: Earth Engine account |
| Weather (wind, T, RH, precip, radiation) | Essential input | GRIDMET in WildfireSpreadTS + gridMET RH, VPD, radiation | Modelled reanalysis | Integrated |
| Weather forecast | Essential for true forecasts | GFS next-day temperature and humidity in WildfireSpreadTS | Forecast | Integrated (wind direction and precip excluded, see §3) |
| Drought | Useful | PDSI, ERC | Modelled indices | Integrated |
| Terrain | Essential input | SRTM elevation, slope, aspect (WildfireSpreadTS) | DEM-derived | Integrated |
| Vegetation condition | Useful | VIIRS NDVI/EVI2 (last composite) | Satellite index | Integrated |
| Fuel consumption / pre-post fuel | Target for remaining fuel | None co-located | — | **Unavailable**: remaining fuel relies on assumptions |
| Suppression, ignition cause, prescribed fire | Context | Not in any acquired source | — | **Gap** |
| Structure ignition timing (WUI) | Required for urban spread | None | — | **Unavailable**: forest-only fallback |

## 2. Verified source inventory

Status vocabulary: *discovered* (listed only), *inspected* (metadata and/or a sample file read), *downloaded*, *integrated* (in the aligned pilot or app), *blocked* (access control or licence prevents use). Licences were read from the publisher, not from mirrors.

| Source | Version, coverage | Variables, resolution, interval | Access, size, licence | Limits and leakage risk | Role | Status |
|---|---|---|---|---|---|---|
| [WildfireSpreadTS](https://zenodo.org/records/8006177), Gerard, Zhao & Sullivan (KTH) | v1.0, 2023-10-25; 607 western-US events, 2018-01 to 2021-10 | 23 bands: VIIRS M11/I1/I2, NDVI, EVI2, GRIDMET precip/wind/T/ERC/sph/PDSI, GFS forecasts, SRTM slope/aspect/elevation, MODIS IGBP, VIIRS active fire (HHMM). 375 m nominal (all stored in UTM 10N; true 361–375 m), daily | One 48.4 GB ZIP (MD5 published), HTTP range reads, no auth; CC BY 4.0 | No cloud mask (missed fire looks like no fire). GFS wind direction spans ±90° (atan, not atan2) so it's unusable; GFS precip mixes daily sums and hourly values. Day-t GRIDMET is a full-day value | Inputs + supervised target | **Integrated**: 132 California events, 3,363 rasters, CRC-checked |
| [WildfireSpreadTS TACO](https://huggingface.co/datasets/isp-uv-es/wildfirespreadts-taco) (Hugging Face, Univ. València) | 2026-10 repackaging | Same data; slope/aspect/elevation stored once; fire as 0/HHMM | 8.35 GB, CDN, no auth; CC BY 4.0 | Repackaged encodings; confirms the GFS caveats above | Mirror | Inspected (README, size, speed); original used |
| Kaggle `ehteshamashraf/wildfirespreadts` | 2025-04 | Mirror of the above | 49 GB; labelled **Apache 2.0**, conflicting with the original CC BY 4.0 | Licence relabelled by a third party | — | Discovered; unsuitable (use original) |
| [Next Day Wildfire Spread](https://www.kaggle.com/datasets/fantineh/next-day-wildfire-spread) (Huot et al., Google) | v2, 2021-11-17; CONUS 2012–2020; 18,445 samples | 64×64 km patches, 1 km; elevation, wind, T, sph, precip, PDSI, NDVI, population, ERC; previous/next-day fire mask | TFRecord ~2.2 GB; Kaggle token needed for download; CC BY 4.0 | One-day pairs, no event IDs or dates, so no event-level or temporal split; no fuels | Alternative benchmark | Inspected (16 records already in repo) |
| [Modified NDWS](https://www.kaggle.com/datasets/georgehulsey/modified-next-day-wildfire-spread) (Hulsey) | 2024-11 | VIIRS 500 m, western CONUS, adds LANDFIRE fuel embedding | 7.6 GB TFRecord; Kaggle token; Apache 2.0 (derived work) | Same pair structure as NDWS | Alternative | Inspected (metadata) |
| Kaggle NDWS variants (`rufaiyusufzakari/…`, `bronteli/…` 2012–2023) | 2024–2025 | 1 km NDWS-style | 8.7–11 GB; licence Unknown / Apache 2.0 | Unknown licence disqualifies one | — | Discovered |
| [TS-SatFire](https://www.kaggle.com/datasets/z789456sx/ts-satfire) | 2025; 179 events, 2017–2021 | Reflectance time series, AF and burned-area labels (manual QA), weather, topography, fuel | 76 GB; Kaggle token; CC BY 4.0 | Overlaps WildfireSpreadTS events; would need dedup by date and location | Future training data | Inspected (metadata) |
| FIREMAP-100, OT-WildfireState (Kaggle) | 2026 | Next-day / hourly perimeter transitions | 167 GB / 41 GB; CC BY 4.0 / **CC BY-NC 4.0** | Size; NC licence | Future | Discovered |
| [imtkaggleteam/wildfires](https://www.kaggle.com/datasets/imtkaggleteam/wildfires) | 2024-04 | Country-level annual and weekly burned area | 1.5 MB; licence "Other" | Country totals cannot supervise local spread or fuel consumption | Context only | Integrated earlier (Dataset tab) |
| [LANDFIRE LF2016 Remap](https://lfps.usgs.gov/arcgis/rest/services/Landfire_LF2016) | Conditions c. 2016; CONUS 30 m | FBFM40, FBFM13, CC (%), CH (m×10), CBH (m×10), CBD (kg/m³×100), FCCS, EVT, FDist | ImageServer `exportImage`, no key; U.S. Government work | Fuels assigned by rules from vegetation; 2–5 years stale for 2018–2021 fires | Pre-fire inputs | **Integrated** |
| LANDFIRE annual disturbance (Dist17–Dist21) | 2017–2021 | Disturbance type and severity codes | Same service | Used only for years before each event | Staleness flag | **Integrated** |
| LANDFIRE LF2022–LF2025 | Post-2021 conditions | Same layers | Same service | **Contains the 2018–2021 fires (post-fire leakage)** | App context only (LF2025) | Excluded from pilot; LF2025 integrated in the app |
| LANDFIRE Product Service job API | 2025 | Multi-layer clip | Requires an e-mail address | — | — | Not used (image services suffice) |
| [LANDFIRE Reference Database](https://landfire.gov/lfrdb) | LF Remap 2016 public subset | Plot vegetation and fuel attributes | Public download | Plots not co-located with fire days | Fuel-load validation | Discovered (gap) |
| [Scott & Burgan 2005](https://research.fs.usda.gov/treesearch/9521) via [FireBench](https://github.com/wirc-sjsu/firebench) | RMRS-GTR-153 | 40 models: 1/10/100-h, live herb/woody loads, SAV, depth, Mx | Public domain; transcription Apache-2.0 | Parameters, not measurements | Fuel parameters | **Integrated** |
| [gridMET](https://www.climatologylab.org/gridmet.html) (Abatzoglou) | 1979–present, CONUS 1/24° | fm100, fm1000 (% dry mass), rmin/rmax (%), vpd (kPa), srad (W/m²); daily | THREDDS NCSS, no key; public domain | NFDRS model output; aggregated endpoint timed out, so the yearly REACCH mirror is used | Inputs | **Integrated** |
| [CA dead fuel moisture reanalysis](https://doi.org/10.31979/data.fg9p-zqbx) (Farguell et al. 2024) | 2000–2020, California 2 km, hourly | 1/10/100/1000-h DFM (g/g) | 1.1 GB/month NetCDF, HTTP range via h5py; **licence not stated** | Only 10-h is sensor-constrained; ends 2020 | Moisture evaluation | **Integrated (local evaluation only)** |
| RAWS fuel sticks (WRCC, FEMS, Synoptic) | — | 10-h fuel moisture, hourly | WRCC lister asks for e-mail and password; FEMS full archive needs login; Synoptic needs token | — | Moisture truth | **Blocked** |
| NFMD / [FEMS](https://fems.fs2c.usda.gov/ui) | Decades | Live/dead fuel moisture samples by species and date | Public web UI; no documented bulk API | Sparse sites | Live-fuel truth | **Blocked** (manual export possible) |
| [Dryad LFMC, southern CA chaparral](https://doi.org/10.5061/dryad.rjdfn2zkw) (Varga & Jones 2026) | v3, 1987–2019 | Observed LFMC (%) by site, species, date; RF predictions 1 km | 0.8 MB CSV + 2.4 GB NetCDF; CC0 | Scripted download refused (401/403); no overlap with forest pilot fires | Live-fuel evaluation | **Blocked** (manual download supported by `pipeline/lfmc.py`) |
| [Stanford/Konings LFMC](https://github.com/kkraoj/lfmc_from_sar) (Rao et al. 2020) | 2016–2021, western US 250 m, 15-day | Modelled LFMC | Google Earth Engine asset (account required) | Model product | Optional input | **Blocked** |
| [FEDS California](https://doi.org/10.6084/m9.figshare.c.5601537) (Chen et al. 2022) | 2012–2020 | Half-daily fire perimeters, fire line, new pixels (VIIRS-derived) | figshare; Largefire 98.7 MB used (MD5-verified); figshare says CC0, readme says "research purposes" | Hulls of VIIRS detections, not independent | Evaluation (2018–2020) | **Integrated** |
| FEDS via NASA VEDA OGC API | archive and NRT | Same | OGC Features API | Bulk/offset queries return HTTP 500 | — | Inspected; figshare used instead |
| [NIROPS](https://data.mendeley.com/datasets/95rj5d379g/2) (Magstadt et al.) | v2, 2020–2024; 12,705 perimeters, 737 incidents | Interpreted airborne-IR perimeters, UTC time, acres, IRWIN ID | 1.39 GB ZIP, range download, SHP CRC-verified; CC BY 4.0 | Irregular days, mostly night flights; collection starts after ignition | Evaluation (2020–2021) | **Integrated**: 1,899 California perimeters |
| UC Irvine / CECS viewer | — | Same product as FEDS | Host timed out | — | — | Superseded by FEDS figshare |
| NASA FIRMS | Global | VIIRS/MODIS hotspots | MAP_KEY / Earthdata login for archive | Same VIIRS product is already inside WildfireSpreadTS | — | Not needed for pilot |
| MTBS | Annual | Final perimeters, burn severity (dNBR) | Public | Post-fire products: leakage if used as inputs; dNBR is severity, not consumption | Possible consumption proxy | Discovered (gap) |
| [CAL FIRE DINS](https://catalog.data.gov/dataset/cal-fire-damage-inspection-dins-data) | 2013–present | Structure damage class, construction, location; incident start date only | ArcGIS FeatureServer | No ignition/destruction time | WUI context | Inspected; unsuitable for spread |
| USGS Annual NLCD, 3DEP | 2025 / current | Land cover 30 m; DEM 1–10 m | Public | Already used by the app (NLCD barriers); 375 m terrain from SRTM is sufficient at pilot resolution | App barriers | Existing integration |
| Building footprints, SILVIS WUI | — | Structures, WUI class | Public | Exposure, not spread | — | Discovered |
| Hugging Face (`TheRootOf3/next-day-wildfire-spread`, structure-damage image sets) | — | NDWS mirror; photos | CC BY 4.0 | Photos are not georeferenced spread data | — | Discovered; unsuitable |
| IGNITE (already in repo) | 2026 | Prescribed-burn video + thermal masks | CC BY 4.0 | Not georeferenced; no weather | — | Existing; unsuitable for geographic spread |

## 3. Ranked dataset choices

1. **WildfireSpreadTS (original Zenodo)**: the only openly licensed source with daily, georeferenced fire masks *and* co-registered weather, forecast, terrain and vegetation for many California events. It supports event-level and temporal splits, and range reads made a California subset practical. Its weaknesses (no cloud mask, broken GFS wind direction, mixed forecast precipitation) are documented and handled.
2. **LANDFIRE LF2016 + annual disturbance**: the national standard for pre-fire fuels, with physical units through the Scott & Burgan table. Pre-fire timing can be enforced, and disturbance layers flag stale pixels.
3. **gridMET fuel moisture and humidity**: consistent with the WildfireSpreadTS weather (same reanalysis) and the only daily gridded dead-fuel moisture with open access.
4. **NIROPS perimeters**: the only independent, time-stamped 2021 perimeters for the test fires (Dixie, Caldor, KNP, Monument, River Complex).
5. **FEDS California**: half-daily perimeters for 2018–2020. Useful, but derived from the same VIIRS detections.
6. **Dead fuel moisture reanalysis**: the closest available reference to observed dead moisture (assimilates RAWS 10-h). Evaluation-only because its licence is unstated.
7. **Live fuel moisture sources**: important but blocked or non-overlapping. This is the main reason live moisture is not modelled.

Rejected for this pilot: NDWS and its variants (no event identity, so no defensible event split; no fuels), country-level totals, stock video, and LF2022+ fuels for 2018–2021 fires (post-fire leakage).

## 4. Pilot dataset

**Event selection.** All 132 WildfireSpreadTS events whose window centre falls inside a simplified California outline (`pipeline/wsts.py`). Windows are cropped to the union of observed detections plus 9 km. Large forest fires included: Creek, Dixie, Caldor, North Complex, August Complex, Castle/SQF, KNP, Carr; plus Camp (wildland portion) and Southern California fires.

**Alignment** (`pipeline/align.py`).
- Grid: each event's native WildfireSpreadTS grid (EPSG:32610, 375 m nominal). Nothing is upsampled.
- LANDFIRE 30 m → 375 m: categorical classes use **mode** (majority) plus **per-group area fractions** (mean of one-hot masks). Continuous canopy values and class-assigned loads use the **mean of valid 30 m pixels**. Registration was checked against MODIS water: LANDFIRE water fraction is 0.97 where MODIS shows water, 0.03 elsewhere, and any one-cell shift lowers the agreement.
- gridMET 4 km → 375 m: **nearest neighbour** (values copied, not interpolated).
- Time: day *t* inputs, target = VIIRS detections on day *t*+1. Only consecutive calendar days form pairs.
- Units: K → °C; LANDFIRE scale factors applied (CH, CBH ×0.1 m; CBD ×0.01 kg/m³); loads in kg/m² dry mass; moisture in % of dry mass, never clipped to 100.
- Missing data: NaN in float channels, and the models receive an explicit any-missing channel. Unknown fuel is treated as a barrier.
- Water barrier at 375 m: cells whose LANDFIRE area is ≥ 50 % open water (NB8) block spread. The app blocks any of its ~30–80 m cells that touch water, but at 375 m that rule would fence every river.
- True pixel area uses the UTM-10N scale factor at the event centre (≤ 0.7 % distortion in California).

**Leakage controls.** Pre-fire fuels only (LF2016 plus disturbance before the event year). No future perimeters, detections or post-fire vegetation in inputs. Forecast inputs are restricted to the GFS temperature and humidity forecast for *t*+1 plus day-*t* observed reanalysis. Multi-day rollouts use observed later-day weather ("perfect prognosis"), labelled as such. One residual risk: WildfireSpreadTS's NDVI/EVI2 "last" composite is a 16-day VIIRS VNP13A1 product, and its compositing window can extend past day *t*. These two indices sit in the *fuels* input group, so the all-minus-fuels ablation shows how much the models depend on them.

**Interface.** `data/pilot/manifest.json` lists every event file with SHA-256, grid, days, pairs, split, perimeter coverage and per-channel missingness, plus a channel dictionary (units, source, version, provenance class, resampling). `data/pilot/example-records.json` holds real per-pixel records (event ID, lon/lat, date, all fields, missing list, next-day target, barrier flag). The aligned tensors (`data/pipeline/pilot/*.npz`) are rebuilt locally and kept out of Git.

## 5. Dynamic model design

| State | Updated how | Supervision |
|---|---|---|
| Fire state (active, burned) | Learned (CNN, logistic) or physical (Rothermel travel time, app solver) one-day step | **Direct**: next-day VIIRS detections; independent check against NIROPS/FEDS perimeters |
| Remaining burnable fuel | `remaining = nominal_load × (1 − consumption × burned)`; burned, inactive cells cannot be re-entered by the physical model | **None**: no consumption or pre/post-fuel measurements; physical assumption |
| Dead fuel moisture (1-h, 10-h, 100-h) | Simard EMC + timelag relaxation with rain wetting (`pipeline/fuel_state.py`) | **Indirect**: compared with the RAWS-assimilated reanalysis; never trained on fire masks |
| Live fuel moisture | Not updated; assumed 60 % herb / 90 % woody in Rothermel | **Unavailable**: no co-located observations |

Models compared (`pipeline/evaluate.py`):
- **Persistence**: no growth.
- **Existing app solver**: a faithful Python port of `lib/fire-model.mjs`, verified against the real JS solver to within 0.05 min (`pipeline/test_pipeline.py`). Run as-is (24 h) and with a horizon fitted on training events.
- **Rothermel physical baseline** (`pipeline/rothermel.py`, `pipeline/spread.py`): Rothermel (1972) / Albini (1976) surface ROS from the FBFM40 parameters, dead moisture classes, assumed live moisture, Andrews (2012) wind adjustment from canopy, and SRTM slope. Travel time on the 375 m graph. One fitted parameter: the effective burning period per day, chosen to maximise new-growth F1 on training events. The cell's *majority* fuel model is used, so a 375 m cell that is mostly non-burnable (urban, agriculture, bare) does not burn even if part of it is vegetated. On the 2021 test events this affects 1.8 % of new-growth detections (2,137 of 119,440, mostly NB9 bare ground). It is not the main limitation; the larger one is that the baseline is surface-only, with no crown fire or spotting, so it spreads slowly in timber-litter fuel models.
- **Logistic regression**: per-pixel weights plus a learned 9×9 kernel on fire state; a transparent learned correction.
- **CNN**: a small dilated residual network (16 channels, ~13 km receptive field) on all input groups; a variant also receives the Rothermel score as a "physics prior". Training uses 64×64 crops around day-*t* or day-*t*+1 fire (two per pair, positions fixed once), class-weighted BCE that ignores barrier cells, AdamW and a cosine schedule on CPU. Seed runs differ in initialisation and shuffling.
- **Ablations**: CNNs retrained with fire state only, fire + each group, and all minus each group. A network is only described as using weather, terrain, fuels or moisture when that group was in its training inputs.

## 6. Validation design

- **Splits by whole event.** Events within 60 km and overlapping in time (±30 days) form groups that never straddle splits. Test = every group containing a 2021 event (temporal hold-out). Validation = a fixed 20 % of 2018–2020 groups. Training = the rest.
- **Targets reported separately**: all next-day detections; *new growth* only (pixels outside the area already detected, where persistence cannot score); and cumulative footprint IoU against NIROPS (test) / FEDS (validation) perimeters within the observed incidents' region of interest.
- **Scoring domain**: pixels within ~10 km (27 cells) of the day-*t* fire. Detections farther away are new ignitions no model here can forecast; their share is reported.
- **Metrics**: average precision with tied scores grouped (identical to scikit-learn's definition; verified in tests), precision/recall/F1/IoU and area bias at a validation-chosen threshold, 95 % event-cluster bootstrap intervals (AP from per-event histograms over 2,000 score-quantile bins; binned-minus-exact AP is recorded), per-event scores, and 1–3-day rollouts.
- **Moisture**: evaluated separately against the reanalysis; never through fire masks.

## 6a. Changes made after the first full evaluation run

These were made after seeing first-run numbers and are recorded so they can be judged:

1. **Six 2021 test events had been dropped.** LANDFIRE requests for them failed during a network outage (timeouts, DNS failures, and a TLS certificate that did not match `lfps.usgs.gov`; certificate checks were never bypassed). They were reprocessed once the service was reachable, so the test set grew from 22 to 28 events.
2. **The bootstrap intervals were wrong for the physics baselines.** Their scores, `exp(-arrival/horizon)`, crowd near zero, and fixed-width histogram bins merged them, so some intervals excluded the point estimate. Bins now follow score quantiles. Each result records the difference between binned and exact AP, and a regression test covers the case.
3. **The physics-baseline horizon fit was degenerate.** Maximising F1 on *all* detections chose the smallest horizon on the grid (0.5 h), which made both solvers identical to persistence. The horizon is now fitted to maximise **new-growth** F1 on training events, over 0.25–48 h, and the full F1 curve is stored with the result.

The neural models, their inputs, thresholds and training settings were **not** changed after seeing test results.

## 7. Results

Full tables with intervals are in [`ml/RESULTS_PIPELINE.md`](../ml/RESULTS_PIPELINE.md), generated from `ml/pipeline-results.json`, and in the app's **Evaluation** tab. Test set: 28 events (742 day pairs) from 2021, never seen in training (82 events) or threshold selection (22 events). Brackets are 95 % event-cluster bootstrap intervals.

**Training is valid and the data are sufficient for a pilot, but the gains are narrow.**

- **Ranking next-day detections.** Learned models beat both baselines. Average precision: CNN + Rothermel prior 0.611 [0.577–0.638], CNN on all inputs 0.580 [0.544–0.603], logistic regression 0.483, existing app solver 0.475 [0.452–0.495], Rothermel 0.452, persistence 0.366 [0.337–0.390]. At a single threshold, IoU is only slightly above persistence (0.42–0.44 vs 0.424), because most next-day detections are already burning.
- **New growth only**, where persistence scores the base rate of 0.010. The best models are fire-state-only CNNs: 0.300 [0.282–0.307], and 0.317 [0.298–0.323] with the Rothermel prior. Then CNN + prior on all inputs 0.301, logistic regression 0.283, app solver 0.255, CNN on all inputs 0.237 [0.201–0.261], Rothermel 0.183 [0.153–0.202].
- **Inputs.** By the pre-stated rule, an effect counts only if it is larger than the CNN's seed-to-seed spread for both targets. Adding **weather** measurably *hurt* (new-growth AP −0.110). **Terrain, fuels, moisture** and the **Rothermel prior** showed no effect beyond that spread. With 82 training events, these networks learned mainly from fire state. Daily 375 m weather, and fuels assigned from 2016 classes, did not generalise to 2021 fires. This is a property of this pilot, not evidence that weather or fuels don't matter physically.
- **Against independent perimeters (NIROPS)**, no model beats persistence for next-day cumulative footprint (0.790 vs 0.766–0.780). The VIIRS detection union itself agrees with NIROPS only at IoU 0.784, so day-ahead footprint differences sit inside observation disagreement.
- **Area.** The existing app solver as-is overpredicts next-day fire area by +1,696 %. With its horizon fitted (1 h), the bias is +40 %. Rothermel with a fitted 24 h burning period is +50 %. In 3-day rollouts the fitted app solver has the best new-area IoU (0.18–0.21), Rothermel overpredicts increasingly (+132 % to +168 %), and the CNN is lower (0.10–0.14) but less biased than Rothermel.
- **Dead fuel moisture** (103 events, 2018–2020, against the RAWS-assimilated reanalysis): gridMET 100-h MAE 1.71 points; gridMET 1000-h runs 3.7 points drier than the reference. The simple 10-h timelag update is *worse* than carrying the previous day's value (MAE 2.25 vs 1.11). An afternoon-matched variant, added after seeing that, is also worse (2.22). For 100-h, the update and persistence tie (0.49). So the dead-fuel-moisture time-stepper is not validated as an improvement, and the app labels its estimate as modelled.
- **Not evaluated, because no reference data exist:** live fuel moisture, fuel consumption and remaining fuel.

## 8. Integration into the simulator

- **Weather tab → LANDFIRE fuels**: `/api/landfire` samples LANDFIRE 2025 fuel model, canopy cover, height, base height and bulk density at the nine existing sample points. Loads are labelled as table parameters, canopy values as modelled estimates, and both are explicitly distinguished from the Simulation tab's fuel-density percentage.
- **Weather tab → dead fuel moisture**: 1-h and 10-h estimates from Open-Meteo hourly weather (same equations as the pipeline), labelled as modelled. 100-h/1000-h are not estimated because the available history is too short. An explicit button can copy the 10-h estimate into the Simulation's moisture setting; the inspector then states its origin and that the solver coefficient is uncalibrated.
- **Evaluation tab**: replays held-out 2021 fires: observed detections (observation), NIROPS perimeters (observation), and each model's next-day forecast (forecast), with the measured metrics, ablations, rollouts and moisture checks.
- **Unchanged**: the minute-scale 121×121 simulation solver, its NLCD barriers, the forest CNN hybrid and the LLM mode. The new daily 375 m models are **not** converted into minute- or street-level predictions.

## 9. Reproduce

```powershell
python -m venv .venv-data
.venv-data\Scripts\python.exe -m pip install numpy pandas pyarrow rasterio pyproj shapely requests netCDF4 scipy h5py fsspec aiohttp pyogrio geopandas pyshp
.venv-data\Scripts\python.exe -m pip install torch --index-url https://download.pytorch.org/whl/cpu
.venv-data\Scripts\python.exe -m pipeline.run_all --stage extract          # ~11 GB of WildfireSpreadTS rasters (range reads, CRC-checked)
.venv-data\Scripts\python.exe -m pipeline.run_all --stage follow --workers 5  # LANDFIRE, gridMET, align, perimeters, reanalysis per event
.venv-data\Scripts\python.exe -m pipeline.feds                              # FEDS (98.7 MB)
.venv-data\Scripts\python.exe -m pipeline.nirops extract --state CA --years 2018 2019 2020 2021   # 1.39 GB once
.venv-data\Scripts\python.exe -m pipeline.physics_cache --workers 6
.venv-data\Scripts\python.exe -m pipeline.evaluate splits
.venv-data\Scripts\python.exe -m pipeline.evaluate run --epochs 8 --seeds 3
.venv-data\Scripts\python.exe -m pipeline.manifest
.venv-data\Scripts\python.exe -m pipeline.export_app
.venv-data\Scripts\python.exe -m unittest pipeline.test_pipeline
pnpm test
```

Run FEDS and NIROPS before `follow` (perimeters are rasterised per event). All downloads go to `data/pipeline/` (ignored by Git) with a cache, retries, SHA-256/CRC/MD5 checks and `data/pipeline/provenance.jsonl`. No credentials are used or stored. `pipeline/kaggle_search.py` reproduces the Kaggle discovery through Kaggle's public listing API.

## 10. Remaining limits

- Fuel loads are class parameters, not measurements, and LF2016 fuels are 2–5 years older than the fires (disturbance flags help only where change was mapped).
- VIIRS detections miss fire under cloud and smoke and include smouldering interior. The target is noisy, and 375 m pixels overstate edges.
- Live fuel moisture is assumed, not observed. The Rothermel baseline is sensitive to it.
- Remaining fuel and consumption are unsupervised.
- No suppression, spotting, crown-fire transition or urban fuels.
- Daily, 375 m forecasts cannot support street-level or minute-level claims.
- Evaluation covers 2021 California fires only; other regions and years are untested.
