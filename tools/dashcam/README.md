# Dashcam pothole detector (T4)

`train_colab.py` trains the YOLOX-Nano dashcam detector for potholes (D40 / public pothole datasets) and rough road (D20).

## Baseline run3 (`D:\Tools\CrewMap\a100 work\crewmap-t4\run3\`)
- Shipped artifact (not committed to git — held below the `0.45` pothole AP50 gate): `model.fp32.onnx` (`3.723 MB`).
- Test metrics (`967` images, `416x416`, MVP stage only):
  - `pothole`: **AP50 `0.3997`** (`precision 0.8308`, `recall 0.2769`, threshold `0.60`, `n_gt 195`).
    - By country: Japan `0.5117` (`135`), United States `0.2764` (`15`), Czech `0.2507` (`14`), Norway `0.0348` (`31`).
  - `rough`: **AP50 `0.5475`** (`precision 0.6481`, `recall 0.5224`, threshold `0.40`, `n_gt 557`).
  - `model.int8.onnx` (`1.431 MB`): collapsed to `0.027` pothole AP50 under full-graph static QDQ INT8.

## Stretch recipe (> 0.45 AP50 target for next Colab A100 run)
Run without `--mvp-only` so the `YOLOX-M` teacher + temperature-scaled distillation stage runs, with `--imgsz 512`, EMA, MixUp, hybrid INT8 head exclusion, and optional extra public pothole datasets:

```bash
PYTHONPATH=/content/yolox python3 train_colab.py \
  --data /content/data/RDD2022 \
  --extra-pothole-dirs /content/data/public-potholes-yolo \
  --imgsz 512 \
  --cache /content/data/rdd512 \
  --out /content/drive/MyDrive/crewmap-t4/run4 \
  --ckpts /content/ck \
  --split 0.30,0.38,0.32 \
  --budget 10800 \
  --batch 32 \
  --teacher-batch 16 \
  --evals 8
```

Data: RDD2022 (figshare file 38030910) + optional public YOLO/VOC pothole sets (train split only, preserving pure `United_States`/`Norway`/`Japan`/`Czech` val/test splits). Never commit raw datasets or `.onnx` weights below the ship gate to git.
Integration plan: `docs/DASHCAM-PLAN.md`.
