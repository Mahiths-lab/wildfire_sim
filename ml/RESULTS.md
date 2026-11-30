# Local pilot results — November 30, 2026

Downloaded Meta's DETR–ResNet-50 checkpoint and Grounding DINO tiny from Hugging Face, then acquired 80 aligned RGB / thermal-mask pairs each from IGNITE sequences 0001 and 0003. The full original video files were not downloaded. Source revisions, timestamps and local checkpoint hashes are recorded in the experiment files.

## DETR pilot, sequence 0001

Trained five epochs on the first-half frames (IDs 0–38), excluding a temporal boundary gap and holding out the second half. The classification head was replaced for smoke, rock, tree, shrub, house and thermal hotspot; the ResNet backbone remained fixed. Training loss went from 5.0034 to 3.2117.

This pilot failed to produce useful requested-class detections at the fixed confidence threshold 0.3. Held-out recall against automatic teacher boxes was zero for smoke, rock, tree, shrub and house. Thermal-hotspot box agreement had precision 0.0136 and recall 0.0199 at IoU 0.5. These are **proxy-agreement scores**, not independent ground-truth accuracy or fire-spread accuracy. Visual review showed false house labels on cars. More training on these uncorrected labels would not establish reliable detection.

## Material CNN

Created a spatial convolutional network with a learned material-rate branch and a local growth/cooling branch. Unit tests verify that material inputs affect outputs and receive training gradients, probabilities remain bounded, remote pixels do not ignite spontaneously, smoke is not mapped to identified fuel, and the chronological split has a gap.

Sequence 0001 failed the training-data gate: only seven adjacent pairs aligned, none containing existing hot pixels. An earlier empty-mask pilot checkpoint in that folder is **invalid for spread use**; the final report rejects it.

Sequence 0003 provided seven accepted adjacent first-half pairs, five containing existing heat and changing thermal targets. The CNN completed 100 epochs on those seven pairs, with training loss 0.7205 → 0.6442. Its actual local checkpoint is `local/sequence3/material-spread-cnn.pt`. Seven pairs from one burn are inadequate to establish generalization or material-specific burning physics. Loss reduction is not an accuracy percentage.

The full chronological movement comparison is **blocked by camera registration**: the actual last training frame could not be reliably aligned with the held-out views. No second-half movement accuracy, IoU or spread rate in meters/minute is claimed. A feature-poor smoky frame must not be replaced with a different-time seed merely to obtain a score.

## What remains necessary

To complete a defensible half-video spread test, obtain continuous footage with a fixed view or calibrated camera pose / georeferenced orthomosaic, visible changing fire, independently reviewed held-out fire perimeters, corrected material labels and historical weather matched to its timestamps. Geographic elevation needs a real DEM plus image-to-ground mapping. Current weather, relative image depth and thermal hot areas are not substituted for those measurements.

The CNN and detector remain a separate local experiment and do not drive the website. No valid real-world wildfire prediction accuracy has been established. The code, run instructions and compact reports are shareable; downloaded research imagery and binary weights remain in ignored local storage.

Validation: six Python checks passed, and all 39 existing wildfire/web API tests passed. These verify implementation, not predictive accuracy. Research data attribution and license are in [README.md](README.md).
