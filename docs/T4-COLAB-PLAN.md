# T4 Dashcam Pothole Detector — Colab A100 Improvement Plan

## Current Baseline (`a100 work/crewmap-t4/run3/metrics.json`)
- **Stage run:** MVP only (`yolox_nano`, `416x416`, 3 h on Colab L4)
- **Shipped weight (not committed):** `3.723 MB` FP32 (`model.int8.onnx` was `1.431 MB`)
- **Test metrics (`967` images):**
  - `pothole`: **AP50 `0.3997`**, precision `0.8308` at threshold `0.60`, recall `0.2769` (`n_gt = 195`)
    - Japan `0.5117` (`135`), United States `0.2764` (`15`), Czech `0.2507` (`14`), Norway `0.0348` (`31`)
  - `rough`: **AP50 `0.5475`**, precision `0.6481` at threshold `0.40`, recall `0.5224` (`n_gt = 557`)
  - **INT8 failure:** Static full-graph QDQ INT8 collapsed `pothole` AP50 to `0.027` (`0.0` precision/recall).
- **Ship gate:** `pothole` AP50 ≥ `0.45`, precision ≥ `0.80`, negative FP ≤ `2 %`, size ≤ `5 MB`, INT8 within `0.015–0.03` of FP32.

## Why App-Side Scaffolding Is Ready Now
- `packages/shared/src/dashcam/` (`thresholds.ts`, `letterbox.ts`, `decode.ts`, `gate.ts`) implements the exact YOLOX tensor contract (`416x416` BGR NCHW, pad `114`), sky/hood ROI suppression (`cy >= 0.35 * input`), greedy NMS, 2-frame IoU + `30 m`/`120 s` pothole debouncer, and battery/charging/thermal gates.
- `apps/mobile/src/core/dashcam.ts` wires zero-idle-overhead runtime gating (`dashcamEnabled: false` and `dashcamChargingOnly: true` by default) to `engine.hazards.report('pothole', ...)`.

## Colab A100 Runbook to Push AP50 > 0.45
`tools/dashcam/train_colab.py` has already been upgraded for the next Colab A100 run:

1. **Add public pothole datasets (`--extra-pothole-dirs`):**
   - Download public YOLO/VOC pothole datasets (e.g., Kaggle Pothole Dataset / Roboflow Public Pothole sets) to `/content/data/public-potholes`.
   - `train_colab.py` maps them exclusively to `train` (`class 0: pothole`), keeping `EVAL_COUNTRIES` (`United_States`, `Norway`, `Japan`, `Czech`) validation/test splits pure.
2. **Run full 3-stage training + distillation at `512x512` (A100, ~3 hours):**
   ```bash
   PYTHONPATH=/content/yolox python3 tools/dashcam/train_colab.py \
     --data /content/data/RDD2022 \
     --extra-pothole-dirs /content/data/public-potholes \
     --imgsz 512 \
     --cache /content/data/rdd512 \
     --out /content/drive/MyDrive/crewmap-t4/run4 \
     --ckpts /content/ck \
     --split 0.30,0.38,0.32 \
     --budget 10800 \
     --batch 32 \
     --teacher-batch 16 \
     --kd-weight 1.2 \
     --kd-temp 2.0 \
     --evals 8
   ```
   - `ModelEMA` + MixUp + Mosaic lifts small-pothole recall in Norway/US/Czech.
   - `YOLOX-M` teacher (`0.67` depth / `0.75` width) distills logits into `YOLOX-Nano`.
   - `quantize_int8_hybrid()` excludes detection head convs (`head`, `cls_pred`, `obj_pred`, `reg_pred`) to prevent the `0.027` AP50 quantization collapse, and rejects INT8 automatically if gap > `0.015`.
3. **Once Colab run4 clears `pothole AP50 >= 0.45`:**
   - Update `DASHCAM.input` in `packages/shared/src/dashcam/thresholds.ts` if exported at `512`, copy `pothole.onnx` (≤ 5 MB) + `metrics.json` + `golden/` from Drive, wire `onnxruntime-react-native`, and verify `golden.json` on iOS + Android.
