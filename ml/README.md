# Fire video / material CNN experiment

This is a local Python research pipeline alongside the existing React/Vite/Worker application. It does not replace or silently change the web simulation. The browser cannot train PyTorch models in the Cloudflare Worker.

An explicit **Forest ML** hybrid mode now packages a derivative ONNX checkpoint for browser inference. It is available in Simulation and uses a visible blend with the weather/terrain baseline. Original PyTorch checkpoints and raw caches remain local. See [the integration and its limits](../docs/FOREST_ML.md).

## Data and labels

The authors' [IGNITE release](https://github.com/Ding-Research-Lab/IGNITE) and [Hugging Face dataset](https://huggingface.co/datasets/Kyoma001/IGNITE-fire-dataset) provide aligned visible frames and thermal masks from a prescribed burn, under [CC BY 4.0](https://github.com/Ding-Research-Lab/IGNITE/blob/main/DATA_LICENSE). Credit: Ding Research Lab / Yiding Wang and collaborators, IGNITE, 2026. Changes: temporal subsampling, automatic object boxes, approximate planar registration, trained models and comparison renders.

We download 80 uniformly spaced aligned frame pairs from continuous sequence 0001, rather than downloading its entire 5 GB raw video. A local video is reconstructed from the frames, explicitly accelerated to 4 frames/second. An edited montage would invalidate temporal movement comparisons across cuts.

The initial [facebook/detr-resnet-50](https://huggingface.co/facebook/detr-resnet-50) checkpoint is downloaded locally. Its COCO classes do not include the requested categories. [Grounding DINO tiny](https://huggingface.co/IDEA-Research/grounding-dino-tiny), an Apache-2.0 open-vocabulary detector, proposes smoke, rock, tree, shrub and house boxes. These are **unreviewed pseudo-labels**, not verified training truth. Some requested categories may not appear, and absence of a detection does not establish absence of an object. Broad boxes around a forest are not per-tree segmentation or reliable material maps. Smoke is context, never fuel.

An additional `thermal_hotspot` class uses connected components of the researchers' >=80°C masks. It is not mislabeled as verified flame or burned area. `local/annotations.json` preserves confidence, category, image coordinates, source and review status. Review/correct boxes before any independently supervised experiment; a human-reviewed held-out set is necessary to measure detection accuracy.

Elevation is `null`: these image frames do not supply the camera-to-ground mapping needed to assign accurate elevations. Relative image depth is not terrain height above sea level. The existing app's real Terrarium elevation remains separate. Historical wind/weather for this burn has not been obtained; today's Open-Meteo weather is not substituted for historical weather.

## Training and holdout

Split at the **time midpoint**, excluding a 10-second boundary gap, with no random frame split. DETR trains only on first-half image IDs, with a frozen pretrained ResNet backbone and a replacement six-class head. Default five epochs are a small pilot, not a converged benchmark. DETR held-out precision/recall compares to the automatic teacher at box IoU 0.5 and confidence 0.3. This measures teacher agreement, **not independent detection accuracy**.

The material CNN uses spatial convolutions over the current hot mask and six box-confidence maps (smoke, rock, tree, shrub, house, unknown). A learned material branch changes local growth probability. Another convolutional branch estimates local growth/cooling context. It predicts hot-area probability evolution per second in image space, with bounded growth at the existing front. These are not calibrated material-specific spread rates in meters/minute. A house box does not identify its construction materials; trees and shrubs do not establish actual fuel moisture or species.

ORB features and RANSAC map accepted frames to a feature-rich reference chosen from training images only. Poor fits and less than 50% overlap are rejected. Separate pairwise fits align adjacent first-half targets into each input image plane for training. Planar registration is approximate for canopy parallax; numerical fit checks do not establish geographical validity. Training requires at least six pairs, with at least three containing existing heat and changing targets. An all-empty hot-mask set cannot teach spread; such data is explicitly rejected. A few accepted examples still do not establish adequate training diversity.

The CNN fits only adjacent first-half registered targets. After fixed epochs, it freezes all weights and recursively forecasts from the **last training hot mask and its material map** through the held-out half, if that boundary frame and enough held-out views align. Otherwise it records an evaluation block. No future thermal masks, future material maps or detection results enter forecasting. Future visible frames are used only by the evaluator to align target masks. The CNN is compared with persistence using thermal-proxy IoU in overlapping valid pixels. Empty-union frames score `null`, not perfect. Scores cover accepted views only; rejected frames remain documented. This is a same-fire image-plane proxy test, not proof of ground spread prediction or accuracy on a new fire. Check whether it beats persistence before considering any simulation integration.

## Run locally

Python 3.12 and an NVIDIA CUDA GPU are recommended. The pilot ran on an 8 GB RTX 4070. Downloaded files, weights, clips and caches belong in ignored `ml/local/`, not Git; no private API keys are needed. No external compute or paid service is used.

From the repository root:

```powershell
uv venv --python 3.12 .venv-ml
uv pip install --python .venv-ml/Scripts/python.exe torch torchvision --index-url https://download.pytorch.org/whl/cu128
uv pip install --python .venv-ml/Scripts/python.exe -r ml/requirements.txt
.venv-ml/Scripts/python.exe ml/fetch_assets.py
.venv-ml/Scripts/python.exe ml/experiment.py all
.venv-ml/Scripts/python.exe -m unittest discover -s ml -p test_experiment.py
```

On this original laptop the environment is in the workspace parent `.ml-venv`; use its `Scripts/python.exe`. The fetcher records source revisions and checkpoint SHA-256 hashes in `local/models.json` and `local/manifest.json`.

Stages can run individually: `label`, `detr`, `register`, `cnn`, `evaluate`, `render`. Options: `--detr-epochs 5 --cnn-epochs 100`. Preserve the test half for evaluation; changing hyperparameters after inspecting its scores would make it a development set and require a new held-out sequence.

An additional sequence can use isolated data while reusing the downloaded base models:

```powershell
$env:WILDFIRE_ML_DATA = Join-Path (Get-Location) 'ml/local/sequence3'
.venv-ml/Scripts/python.exe ml/fetch_assets.py --sequence 0003 --data-only
.venv-ml/Scripts/python.exe ml/experiment.py label
.venv-ml/Scripts/python.exe ml/experiment.py register
.venv-ml/Scripts/python.exe ml/experiment.py cnn
.venv-ml/Scripts/python.exe ml/experiment.py render
```

Use the same environment variable for all stages of that experiment. `detr`/`evaluate` are optional separate stages for a new sequence. The supplied `environment-lock.txt` records exact installed versions; install its torch/torchvision builds with the CUDA index above. Automatic labels need review: during visual inspection of sequence 0001, some cars were incorrectly proposed as houses. These labels must not be treated as known material truth.

Outputs:

- `local/detr-trained/`: fine-tuned detector and processor.
- `local/material-spread-cnn.pt`: CNN checkpoint; load only locally trusted checkpoints.
- `local/labeled-fire-sequence.mp4` and `local/label-review.jpg`: teacher-label review video and contact sheet.
- `local/held-out-spread.mp4` and `local/held-out-final.png`: frozen forecast / thermal target / persistence comparison, if registration permits.
- `local/detection-report.json`, `local/spread-report.json`, `local/registration.json`: scores, rejected frames and limitations.

For geographic weather-driven prediction, the next dataset needs independently annotated fire perimeters, calibrated camera pose or an orthomosaic, real DEM elevation, material/fuel segmentation and timestamp-matched historical weather. This experiment does not fill those gaps with invented measurements.
