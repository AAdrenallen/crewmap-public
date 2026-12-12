# Dashcam pothole detector (T4)

`train_colab.py` is the exact script that produced the model on the owner's Drive (`MyDrive/crewmap-t4/run3/`).
Its docstring holds the app contract (input layout, output tensor, score). Run 3 (Colab L4, 3 h) was:

```bash
PYTHONPATH=/content/yolox python3 train_colab.py --data <RDD2022 root> --cache /content/data/rdd416 \
  --out /content/drive/MyDrive/crewmap-t4/run3 --ckpts /content/ck --init <Drive>/mvp/best.pth \
  --mvp-only --split 1,0,0 --budget 10800 --batch 64 --evals 12
```

Data: RDD2022 (figshare file 38030910), downloaded to `/content/data`, never into the repo.
Outputs on Drive: `pothole.onnx`, `metrics.json`, `golden/` (JPEGs + `golden.json` reference detections).
Integration plan: `docs/DASHCAM-PLAN.md`.
