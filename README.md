# Wildfire Simulation

Experimental wildfire movement simulator using WeatherAPI forecasts, Hugging Face LLM predictions, real terrain elevation, and historical wildfire datasets. Starts in Davis, California.

## Download and run

The complete source tree is packaged in **[wildfire_sim-source.zip](wildfire_sim-source.zip)**. Download and extract it, then open a terminal inside the extracted `ember-wildfire` folder.

Requires Node.js 22.13+ and pnpm 11.25:

```sh
pnpm install
pnpm dev
```

Open http://127.0.0.1:5173/. Use your own WeatherAPI key and Hugging Face Inference Providers token; credentials are excluded from this repository. Demo weather and a numerical baseline are available without credentials. See [TEAM_SETUP.md](TEAM_SETUP.md).

## Features

- Live WeatherAPI forecasts and wind direction/speed patterns.
- Hugging Face Qwen movement scenarios with validated structured output.
- Real USGS maps and Mapzen elevation, with terrain slope effects.
- Trackpad terrain zoom, playback controls, and light/dark themes.
- Supplied Kaggle CSVs, bounded research samples, source provenance and import tools.

The README inside the ZIP documents dataset availability, source credits, architecture, and limitations. NIROPS and UCI/CECS currently have catalog/import support only. No model fine-tuning has been performed; authenticated Hugging Face inference still needs verification with your token.

24 core and terrain checks pass. This is an unvalidated research prototype and must not be used for emergency or evacuation decisions.
