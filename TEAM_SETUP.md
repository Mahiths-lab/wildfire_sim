# Running Wildfire Sim with your team

This is source code, not a standalone executable. Each teammate runs a local server.

1. Install Node.js 22.13 or later and pnpm 11.25.
2. Extract the ZIP (or clone the GitHub repository) and open a terminal in the project folder.
3. Run `pnpm install`, then `pnpm dev`.
4. Open http://127.0.0.1:5173/.
5. Enter your own WeatherAPI key and Hugging Face Inference Providers token in the app. Without credentials, demo weather and the numerical baseline remain available.

To configure WeatherAPI for automatic local connection, create an untracked `.dev.vars` file with `WEATHERAPI_KEY=your-own-key`. Never commit this file. Provider credentials are not included in the shared ZIP or repository.

Run `pnpm test` for the 39 core/terrain/Open-Meteo checks and `pnpm build` to check the production build.

Real map/elevation tiles need an internet connection. The package contains the full supplied Kaggle CSVs and bounded samples of the other available sources, not every full research archive. See README.md and the Dataset tab for import status and source credits. No model fine-tuning has been performed; the fire movement model remains experimental.

Right-click and hold while dragging the map to pan; the terrain follows the cursor. Release to load the new map/elevation area, recenter ignition, and reset playback and prior predictions. Left-click still moves ignition; arrow keys pan when the map is focused. The displayed weather location stays unchanged until you search for another location.

Zooming with the trackpad, buttons or keyboard keeps the selected ignition in place and preserves its geographic coordinates.

Open the Weather tab for Open-Meteo modeled weather and regional moisture layers; no API key is required for this non-commercial endpoint. Use the 72-hour slider and export JSON for ML. See docs/OPEN_METEO.md.
