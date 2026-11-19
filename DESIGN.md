# Wildfire Sim visual specification

Primary reference: full-screen generated concept, retained in the chat's visualization directory as ember-design.png. Adopted automatically for this action request. Changes required by the supplied data: start at Davis, California; chart area burned, not fabricated event counts; use actual archive years; make demo status explicit. The map initially displays a paused 90-minute illustrative simulation so its purpose is visible.

Palette: cool off-white #f7f8f5 background, white surfaces, pine #17372f text and controls, sage #ddedac selected surfaces, muted #6c7871 text, borders #d9ded8. Synthetic terrain is deep pine #113d30 with thin contour strokes. Fire is orange #f27c3c, burned region muted umber, ignition pale yellow. No photographic media, overlays, or raster assets in the product.

Typography: system sans (Segoe UI / Arial fallback), 34px bold primary heading, 19px section heads, 14px controls/body, 11–12px small labels. Consistent 18px outer gutters, 16px panel gaps, 8px radii, 1px borders, minimal shadows.

Architecture: 68px header with flame mark, product name, three text tabs and WeatherAPI connection button. Main title and demo/live status. A 72/28 terrain/inspector workbench. Terrain toolbar, canvas, playback strip; inspector has wind speed and compass, three weather metrics, wind pattern callout, fuel controls. Beneath, forecast and historical charts in two columns. Plain model limitation footer. Dataset and Methodology tabs continue the same typographic system. Connection is a small accessible modal. Mobile stacks the workbench and charts, preserves touch-sized controls and a usable terrain aspect.

Native components: buttons, inputs, select and range controls, canvas terrain, SVG compass/line/bar charts, modal dialog. Icons are a small consistent 1.7px outline SVG family. Meaningful animations only: wind particles and simulation playback. Reduced motion stops wind animation.

The later LLM request adds a full-width prediction panel after the workbench. The generated ember-llm-design.png is the reference for this panel; retain the original accepted toolbar and workbench layout. Show a token input, model name, demo opt-in, generated results and baseline/LLM toggle. Required source data replaces fabricated counts.

User-requested barebones revision: plain white and gray interface, technical heading, native-looking controls, simplified grid canvas, no decorative contours or brand illustration, and supporting charts collapsed by default. The user was shown the previous screen before applying this change.

Requested extension: show real USGS topographic tiles with Mapzen DEM-derived hillshade; retain the barebones interface. Trackpad pinch/wheel changes terrain width and resets playback. Add a plain Light/Dark header button; use a contrast filter on the basemap and explicit semantic theme colors throughout. Terrain credits and real elevation metadata remain visible. No generated visual assets are needed for this targeted change.
