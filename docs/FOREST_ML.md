# Forest CNN integration

The **Simulation** tab includes **Forest ML · experimental hybrid**. Select **Load forest ML scenario**, then use the existing **Run simulation**, time slider, ignition controls, pan and zoom. No Hugging Face token, Python server or cloud inference is needed for this mode. ONNX Runtime Web runs the actual packaged model in a browser worker.

Urban fallback: the training set contains no verified urban structure-spread examples, so urban propagation is not offered as a learned mode. The initial fallback uses a real point near Foresthill, California (39.03, −120.83), with Open-Meteo modeled weather, the existing real elevation tiles and a 2 km terrain window. Before enabling the scenario, the app retrieves nine USGS Annual NLCD samples in a 1 km window and requires at least six forest-class samples. Live verification returned nine evergreen-forest samples. This sparse check does not map all fuels, and uniform forest is an explicit scenario assumption.

## What the ML actually does

The PyTorch checkpoint is the local `ml/local/sequence3/material-spread-cnn.pt` pilot, trained on seven adjacent first-half frame pairs from IGNITE sequence 0003, five containing changing hot areas. Its material maps were unreviewed automatic box-confidence proposals. No urban examples, wind, weather or terrain were learned.

`ml/export_browser_model.py` exports the complete trained network to ONNX, including its next-heat output, learned growth response and cooling response. It compares the exported next-heat output against the original PyTorch model; the recorded maximum difference is approximately **5.96 × 10⁻⁸**. Source checkpoint and exported model SHA-256 hashes, training counts, license, a real training frame and validation limits are recorded in `public/models/forest-cnn/model-card.json`.

The browser verifies the ONNX hash before inference. It runs two 160 × 128 inputs with zero initial heat: uniform tree-confidence and uniform unknown-confidence maps. It averages the interior learned growth responses, excluding four pixels around each edge. Their ratio becomes a **dimensionless experimental material response**, capped at 2×. The user then explicitly blends it with the existing weather/terrain solver:

```text
response = min(2, mean_tree_response / mean_unknown_response)
modifier = (1 − CNN_contribution) + CNN_contribution × response
hybrid_speed = existing_weather_and_slope_speed × modifier
```

The default contribution is **25%**, a deliberate experiment setting, not a fitted confidence weight. The current checkpoint gives zero growth response for the uniform-tree input, so its default modifier is **0.75×**. At 0% contribution the original baseline is reproduced; at 100% contribution new propagation stops. No positive lower floor is imposed to conceal this weak result. The UI exposes the raw response and the applied modifier.

The original CNN-only recorded-scene rollout cools from 29 active pixels at its seed to zero after 60 model seconds. It is **not a useful validated spread forecast**. The hybrid is a way to inspect how that model response affects the existing geographic scenario. Geographic movement, wind direction, fuel settings, slope and hectare calculations still come from the existing exploratory solver. The response ratio does not calibrate image pixels to meters or establish real-world spread accuracy.

No building materials, structure-to-structure transfer, embers, suppression or urban fuel connectivity are modeled. The training image is a different prescribed-fire scene, not imagery of the map preset. No new training occurs when the user presses Run.

The CNN does **not** receive real elevation, weather or a geographic water mask. Real elevation and weather affect the separate solver. The simulator now retrieves an aligned NLCD raster for geographic **water / ice barriers**, described in `docs/BURN_BARRIERS.md`. This deterministic constraint blocks water, perennial ice / snow and unknown cells, including at ignition; it does not retrain the CNN or establish prediction accuracy. The uniform forest CNN response applies only on the remaining mapped land cells.

## Local execution and files

Run the existing project with `pnpm install` and `pnpm dev`. The included browser model and runtime allow teammates to use the mode after cloning, without downloading the training archives.

- `components/ember/ForestMLPanel.jsx`: model loading, limits and contribution controls.
- `public/ml/forest-ml.worker.mjs`: real ONNX inference off the UI thread.
- `public/ml/forest-ml.mjs`: shared validation, reduction and explicit blend.
- `lib/forest-ml.mjs`: source-code re-export of the shared browser helper.
- `lib/fire-model.mjs`: optional bounded 0–2× modifier, default 1, preserving baseline behavior.
- `public/models/forest-cnn/`: ONNX, model card, derived training-scene inputs and preview frame.
- `public/onnx/`: self-hosted ONNX Runtime Web 1.31.1 WASM/loader/bundle. No CDN or extra network-listener process is used. The runtime is MIT licensed; Microsoft license and third-party notices are included from the official ONNX Runtime Python distribution.

The worker is a static same-origin module to avoid Vinext SSR rewriting a worker URL into a local `file:` URL. Single-threaded WASM works without special cross-origin isolation headers. Loading is lazy, errors remain visible, and failure never labels a baseline result as CNN output. Model/forecast requests are canceled when leaving the panel; another location clears the active forest modifier. Enabling the LLM scenario also clears the forest modifier.

To reproduce export, with the local training inputs available:

```powershell
uv pip install --python .venv-ml/Scripts/python.exe onnx onnxruntime onnxscript
.venv-ml/Scripts/python.exe ml/export_browser_model.py
```

For runtime updates, keep the ONNX JS bundle, loader and WASM binary from the same installed `onnxruntime-web` version. `protobufjs`'s optional postinstall remains disabled; the runtime uses its distributed bundles.

Training data credit: **IGNITE / Ding Research Lab / Yiding Wang and collaborators, 2026**, [CC BY 4.0](https://github.com/Ding-Research-Lab/IGNITE). Changes include frame subsampling, automatic material maps, training, export and visualization.
