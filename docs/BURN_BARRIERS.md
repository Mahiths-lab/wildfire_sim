# Geographic water and ice barriers

The original simulator rendered a topographic basemap and real elevation, but treated all cells as burnable. Its CNN has no water class and applies one forest response across the scene. Elevation and weather are separate solver inputs, not inputs learned by that network.

The Simulation tab now requires a geographic land-cover raster before propagation. For each explicit simulation-domain footprint, `POST /api/land-cover/grid` queries the USGS Annual NLCD catalog, verifies the 2025 Collection 1.2 metadata, and locks the selected raster ID. The export uses the exact Web Mercator map bounds, `adjustAspectRatio=false`, nearest-neighbor sampling and an explicit grayscale colormap encoding each NLCD class as its own byte value. The client validates dimensions, metadata and class encodings; it never infers water from basemap colors.

- Open water (11) and perennial ice / snow (12) block surface propagation.
- NoData / unknown coverage also blocks propagation, rather than becoming invented land.
- Developed, barren and wetland classes remain eligible land; they are not assigned calibrated fuel properties.
- Any source pixel overlapping a simulation cell that is water or ice blocks that entire cell conservatively. Diagonal travel cannot cut across blocked corners.
- Ignition on a blocked cell produces no reached cells or burned area, with an explanation beside the map.
- A new simulation domain requires a matching mask before propagation. Camera pan/zoom retain the original domain and mask, so playback continues. Loading failure never enables unmasked spread. A retry is available on failure. The baseline, CNN hybrid and LLM-driven solver all use these barriers.

The data is historical 30 m land cover, not a live shoreline. Export spacing is approximately 30 m for small footprints and is capped at 1024 pixels per axis for larger footprints. The 401 × 401 simulation grid may buffer shorelines by one cell. Narrow waterways below the available resolution can be missed; the app displays both sampling and simulation spacing. Reservoir levels can differ from historical classification. This surface-spread model does not simulate embers spotting across water.

The server caches up to 32 rasters for 24 hours, deduplicates concurrent requests, limits new exports to 20 per minute, honors provider 429 cooldowns, restricts upstream destinations, and bounds request / response sizes. The browser caches twelve footprints, cancels obsolete requests, and waits briefly during map movement to avoid repeated exports. Invalid or unavailable data never falls back to an unrestricted burn mask.

Implementation: `lib/burn-barriers.mjs`, `lib/land-cover-grid-service.mjs`, `lib/land-cover-grid-client.mjs`, `lib/fire-model.mjs`, and `components/ember/App.jsx`. Run with the existing `pnpm install` and `pnpm dev`; no additional key or dependency is needed. Regression tests are included in `pnpm test`.

Sources: [USGS Annual NLCD](https://www.usgs.gov/centers/eros/science/annual-national-land-cover-database), [Esri export-image parameters](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/), [Esri raster functions / Colormap](https://developers.arcgis.com/rest/services-reference/enterprise/raster-function-objects/), and the [public NLCD service](https://di-nlcd.img.arcgis.com/arcgis/rest/services/USA_NLCD_Annual_LandCover/ImageServer).
