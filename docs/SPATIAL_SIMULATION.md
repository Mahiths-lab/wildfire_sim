# Continuous playback and spatial cell estimates

Run with the existing `pnpm install` and `pnpm dev`; no new runtime dependency or API key is required. The Simulation page follows the supplied reference: conditions at left, a geographic map at right, and area, mean outward advance and elapsed time below it. Other tools remain in the navigation and expandable panels.

## Camera and ignition

The simulation has a geographic domain and 401 × 401 cells. When the fire reaches the domain edge, the domain automatically doubles in size around the burned area (up to 80 km) and the run is recomputed there, so the fire is not clipped by a border; the previous result stays visible while land cover for the larger area loads. Zoom, trackpad pinch, right-button drag, arrow-key pan and browser resizing change the camera only. Arrival times, fuel state, ignition coordinates, the running flag and the clock survive camera movement. The overlay and ignition are projected from the fixed domain into the current camera, including date-line wrapping. The map draws the fire front by interpolating arrival times between cell centers, so the edge is a smooth curve rather than square cells; this is a display interpolation and does not add model resolution.

The dashed rectangle marks the simulation domain. Exploration outside it does not invent fire or environmental coverage. **Use visible area** explicitly starts a new domain at time zero; weather remains at its selected location. To simulate a different weather location, select it in Weather. The clock is retained while new domain data load, but propagation requires the verified NLCD mask. Camera tile failures do not discard the loaded simulation domain.

Drag the yellow ignition with the left button. The marker previews the drag and commits on release; playback continues. Moving ignition recomputes a comparison scenario at the existing elapsed time, rather than physically relocating an already-burning fire. Water, ice, unknown coverage and points outside the domain reject ignition. Changing weather/fuel initial conditions or explicitly resetting starts a new scenario.

## Neural fuel surrogate

`lib/spatial-fuel.mjs` runs a small actual neural network (15 inputs, 32/32 ReLU hidden units, five outputs). Its inputs are NLCD-derived fuel category, temperature, relative humidity, wind and precipitation. It estimates a relative initial fuel index, dead-fuel moisture equilibrium, moisture timelag, burning residence time and relative spread response for each category. Mixed cells combine mapped structure coverage with the land-cover response. Terrain slope remains a separate geographic solver input.

**Training is synthetic physical-rule distillation.** It is not training on the 139 NFMD measurements, the 132-event satellite benchmark, real fuel consumption, or structure ignition. `ml/train_fuel_surrogate.py` records the exact teacher assumptions, seed and synthetic approximation error in `lib/neural-fuel-weights.json`. That approximation error is not wildfire accuracy. The prior CNN and daily evaluation remain separate and unchanged.

The neural equilibrium approximates the existing Simard dead-fuel EMC calculation plus a declared rain-wetting assumption. Category load, residence and spread factors are exploratory assignments. The fuel index is dimensionless, not measured kg/m² or vegetation density. Live vegetation moisture is unknown; soil moisture is never substituted for it. Weather is sampled from the selected location and shared across cells, not presented as a measured spatial wind field. Neural inference caches homogeneous classes in five-minute weather buckets.

The travel-time solver uses each cell's modeled dead-fuel moisture and neural relative spread response, together with forecast wind, slope and hard water/ice/unknown barriers. A step between two cell centers crosses half of each cell, so its travel time combines the source and destination rates; fire therefore carries across developed/vegetation edges in both directions instead of being governed only by the destination cell. The neural fuel index drives depletion and residence, not spread rate: the relative response already encodes how fast each class carries fire, and multiplying both previously made developed land about nine times slower than forest (an implicit fire break) and grass slower than trees, contrary to the declared class assumptions. Once ignited, explicit integration depletes fuel exponentially according to the cell's residence time and dries dead fuel under heat. This physical integration is a conservation constraint around the neural parameters, not a learned recurrent consumption model. Each cell has a single arrival and cannot reignite. Scrub, trees, grass and structures have different assumed response and residence times. Changing initial conditions recomputes a scenario; it is not data assimilation into an observed fire.

Expand **Cell fuel, moisture & map details** to select remaining-fuel or dead-moisture layers and see active-cell averages and units. Values update with simulation time. Layer values are scenario estimates, not observations. The **mean outward advance** readout is maximum reached cell-center distance from ignition divided by elapsed minutes, not an instantaneous flame-front measurement.

## Buildings

`POST /api/buildings` queries a fixed Overpass endpoint for closed OSM building ways in the simulation footprint, with a 12 km width limit, timeout, bounded response, cache, request coalescing and cooldown. It cannot fetch arbitrary URLs. Footprint polygons are clipped to grid cells so sub-cell houses are not lost when their centers miss a grid center. Overlaps are summed and capped, not an exact polygon union. Relations and unmapped buildings may be absent.

OSM wood/timber and masonry tags select separate assumed profiles; absent material tags use an explicitly unknown mixed-material scenario. Roofs alone are excluded. Building area fractions change spread response and residence/depletion relative to vegetation. **No structure-collapse calculation, validated house ignition probability, ember transport or urban prediction accuracy is claimed.** Developed NLCD cover is not itself a house footprint. A failed/incomplete building query disables the footprint contribution and reports the error while retaining the vegetation simulation.

When Overpass is unavailable, a fixed [Microsoft US Building Footprints / Esri layer](https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/MSBFP2/FeatureServer/0) supplies bounded, paginated historical US footprints. Their source and ODbL attribution are preserved. They are computer-generated outlines, not inspected houses, and all construction materials remain unknown. Duplicate/incomplete pages and over-limit queries reject. Complex polygons with holes are explicitly omitted instead of silently filling courtyards. Public Overpass outages trigger a five-minute cooldown; the browser respects a 429 Retry-After once and cancels obsolete requests. No raw footprint files are committed.

Data attribution: [OpenStreetMap contributors, ODbL](https://www.openstreetmap.org/copyright), [Overpass QL](https://wiki.openstreetmap.org/wiki/Overpass_API/Overpass_QL), [USGS Annual NLCD](https://www.usgs.gov/centers/eros/science/annual-national-land-cover-database). Satellite/aerial basemap: [Esri World Imagery](https://goto.arcgisonline.com/maps/World_Imagery), Esri, Vantor, Earthstar Geographics and the GIS User Community. This historical imagery is display context, not live fire detection. Numeric elevation remains Mapzen Terrarium; topographic basemap is also available.

## Validation and reproduction

`pnpm test` includes camera-coordinate invariance, date-line wrapping, neural weather sensitivity, monotonic fuel depletion, distinct material response, arrival-time effects, conservative water barriers, sub-cell building area, malformed/incomplete provider rejection and cache/endpoint limits. Browser QA additionally exercises playback through zoom, pinch, pan and ignition drag; cell layers, theme, export and responsive layout.

To regenerate the bundled surrogate with an existing Python environment containing PyTorch:

```powershell
python ml/train_fuel_surrogate.py
```

No field datasets or secret credentials are embedded in the weights. Export scenario downloads selected weather, initial conditions, simulation domain and model identity, with unknown accuracy explicitly null; it excludes credentials.
