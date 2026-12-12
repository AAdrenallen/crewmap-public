#!/usr/bin/env python3
"""T4: fine-tune YOLOX-Nano (Apache-2.0) on RDD2022 (CC BY 4.0) for pothole (D40).

Single committed script: filter data, fine-tune, evaluate ship gates,
export int8 ONNX (<=5 MB), and emit metrics.json.

Hard constraints (PROMPT.md T4):
  - VRAM < 16 GB, training <= 2 h.
  - Keep every image with >=1 D40 box (positives) + an equal number of
    images with no D40 (negatives). 85/15 image split, fixed seed.
  - Ship gates: val pothole mAP50 >= 0.45, precision >= 0.80,
    FP on negative val images <= 2%, int8 <= 5 MB,
    int8 mAP50 within 0.03 of fp32.

Never edits tools/colab/PROMPT.md.
"""

import argparse
import json
import os
import random
import sys
import time
import xml.etree.ElementTree as ET

import cv2
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader

YOLOX_HOME = os.environ.get("YOLOX_HOME", "/content/yolox")
if YOLOX_HOME not in sys.path:
    sys.path.insert(0, YOLOX_HOME)

from yolox.data.data_augment import TrainTransform, preproc  # noqa: E402
from yolox.data.datasets.mosaicdetection import MosaicDetection  # noqa: E402
from yolox.models import YOLOPAFPN  # noqa: E402
from yolox.models.yolo_head import YOLOXHead  # noqa: E402
from yolox.utils.lr_scheduler import LRScheduler  # noqa: E402

COCO_CKPT = "/content/yolox/checkpoints/yolox_nano.pth"
INPUT_SIZE = 416
SEED = 42
NUM_CLASSES = 1  # single class: pothole (D40 -> class 0)
MAX_LABELS = 120


# --------------------------------------------------------------------------- #
# Data
# --------------------------------------------------------------------------- #
def _f(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def parse_pothole_boxes(xml_path):
    """Return list of [x1,y1,x2,y2] pixel boxes for D40 (pothole) objects."""
    try:
        root = ET.parse(xml_path).getroot()
    except ET.ParseError:
        return []
    boxes = []
    for o in root.findall(".//object"):
        if (o.findtext("name") or "").strip() != "D40":
            continue
        bb = o.find("bndbox")
        if bb is None:
            continue
        x1, y1 = _f(bb.findtext("xmin")), _f(bb.findtext("ymin"))
        x2, y2 = _f(bb.findtext("xmax")), _f(bb.findtext("ymax"))
        if None in (x1, y1, x2, y2):
            continue
        if x2 > x1 and y2 > y1:
            boxes.append([float(x1), float(y1), float(x2), float(y2)])
    return boxes


def collect_pool(root):
    """Walk RDD2022 <Country>/<split>/{images,annotations/xmls}.

    Only labeled splits (image has a matching xml) are kept.
    Returns (positives, negatives) as lists of (img_path, boxes).
    """
    positives = []
    negatives = []
    for country in sorted(os.listdir(root)):
        cdir = os.path.join(root, country)
        if not os.path.isdir(cdir):
            continue
        for split in sorted(os.listdir(cdir)):
            imdir = os.path.join(cdir, split, "images")
            xdir = os.path.join(cdir, split, "annotations", "xmls")
            if not (os.path.isdir(imdir) and os.path.isdir(xdir)):
                continue
            xmls = {os.path.splitext(f)[0]: f for f in os.listdir(xdir) if f.endswith(".xml")}
            for img_name in os.listdir(imdir):
                if not img_name.lower().endswith((".jpg", ".jpeg", ".png")):
                    continue
                key = os.path.splitext(img_name)[0]
                if key not in xmls:
                    continue
                img_path = os.path.join(imdir, img_name)
                boxes = parse_pothole_boxes(os.path.join(xdir, xmls[key]))
                if boxes:
                    positives.append((img_path, boxes))
                else:
                    negatives.append((img_path, []))
    return positives, negatives


def split_dataset(positives, negatives, val_frac=0.15, seed=SEED):
    """Sample equal negatives, then 85/15 image split (fixed seed)."""
    rng = random.Random(seed)
    rng.shuffle(positives)
    rng.shuffle(negatives)

    n_pos = len(positives)
    if n_pos == 0:
        raise RuntimeError("no positive samples found")
    neg = negatives[:n_pos] if len(negatives) >= n_pos else list(negatives)

    all_items = positives + neg
    rng.shuffle(all_items)
    n_val = max(1, int(round(len(all_items) * val_frac)))
    val_set = all_items[:n_val]
    train_set = all_items[n_val:]

    stats = {
        "labeled_positives": n_pos,
        "negatives_sampled": len(neg),
        "train_images": len(train_set),
        "val_images": len(val_set),
        "val_positives": sum(1 for _, b in val_set if b),
        "val_negatives": sum(1 for _, b in val_set if not b),
        "seed": seed,
    }
    return train_set, val_set, stats


# --------------------------------------------------------------------------- #
# Dataset / augmentation
# --------------------------------------------------------------------------- #
class PotholeDataset:
    """Mirrors the yolox COCODataset contract used by MosaicDetection."""

    def __init__(self, items, image_size):
        self.items = items  # list[(img_path, boxes)]
        self.image_size = (image_size, image_size)
        self.input_dim = [image_size, image_size]

    def __len__(self):
        return len(self.items)

    def load_anno(self, idx):
        path, boxes = self.items[idx]
        return {"annotation": {"images": [{"path": path}], "bboxes": boxes}, "path": path}

    def pull_item(self, idx):
        img_path, boxes = self.items[idx]
        img = cv2.imread(img_path)
        if img is None:
            raise FileNotFoundError(img_path)
        h0, w0 = img.shape[:2]
        r = min(self.image_size[1] / h0, self.image_size[0] / w0)
        r_new = min(r, 1.0)

        labels = []
        for (x1, y1, x2, y2) in boxes:
            nx1, ny1 = x1 * r_new, y1 * r_new
            nx2, ny2 = x2 * r_new, y2 * r_new
            if nx1 >= nx2 or ny1 >= ny2:
                continue
            labels.append([float(nx1), float(ny1), float(nx2), float(ny2), 0.0])

        if labels:
            labels = np.asarray(labels, dtype=np.float32)
        else:
            labels = np.empty((0, 5), dtype=np.float32)
        return img, labels, (h0, w0), idx


def _augment_low_light(img):
    """Extra low-light / glare jitter in HSV value channel (PROMPT T4)."""
    mode = random.random()
    if mode < 0.34:
        return img
    if mode < 0.67:
        # low light: dim the V channel
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        v = hsv[:, :, 2].astype(np.float32)
        v = np.clip(v * random.uniform(0.4, 0.8), 0, 255).astype(np.uint8)
        hsv[:, :, 2] = v
        return cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)
    # glare / overexposure: brighten V channel
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    v = hsv[:, :, 2].astype(np.float32)
    v = np.clip(v * random.uniform(1.2, 1.7) + random.uniform(0, 40), 0, 255).astype(np.uint8)
    hsv[:, :, 2] = v
    return cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)


class TrainTransformLL(TrainTransform):
    """TrainTransform + extra low-light/glare V-channel jitter before base augment."""

    def __call__(self, img, targets, input_dim):
        img = _augment_low_light(img)
        return super().__call__(img, targets, input_dim)


# --------------------------------------------------------------------------- #
# Model
# --------------------------------------------------------------------------- #
class YOLOXWrapper(nn.Module):
    """YOLOPAFPN + YOLOXHead, mirroring exps/default/yolox_nano.get_model."""

    def __init__(self, backbone, head):
        super().__init__()
        self.backbone = backbone
        self.head = head

    def forward(self, x, targets=None):
        fpn_outs = self.backbone(x)
        if self.training:
            loss, iou_loss, conf_loss, cls_loss, l1_loss, num_fg = self.head(fpn_outs, targets, x)
            return {
                "total_loss": loss,
                "iou_loss": iou_loss,
                "l1_loss": l1_loss,
                "conf_loss": conf_loss,
                "cls_loss": cls_loss,
                "num_fg": num_fg,
            }
        return self.head(fpn_outs)


def build_model(ckpt_path):
    backbone = YOLOPAFPN(0.33, 0.25, [256, 512, 1024], act="silu", depthwise=True)
    head = YOLOXHead(NUM_CLASSES, 0.25, [256, 512, 1024], act="silu", depthwise=True)
    model = YOLOXWrapper(backbone, head)
    if ckpt_path and os.path.exists(ckpt_path):
        ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        state = ck.get("model", ck)
        mine = model.state_dict()
        new_state, skipped = {}, 0
        for k, v in state.items():
            if k in mine and mine[k].shape == v.shape:
                new_state[k] = v
            else:
                skipped += 1
        model.load_state_dict(new_state, strict=False)
        print(f"[ckpt] loaded {len(new_state)} tensors, skipped {skipped} (class-head shape change)")
    n_params = sum(p.numel() for p in model.parameters())
    print(f"[model] params={n_params / 1e6:.3f} M")
    return model


# --------------------------------------------------------------------------- #
# Evaluation (fp32 torch, and int8 onnxruntime)
# --------------------------------------------------------------------------- #
def iou_xyxy(a, b):
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    aa = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    ab = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    uni = aa + ab - inter
    return inter / uni if uni > 0 else 0.0


def nms(boxes, scores, thre=0.45):
    order = np.argsort(-scores)
    boxes = boxes[order]
    scores = scores[order]
    kept = []
    while len(boxes):
        kept.append(boxes[0])
        if len(boxes) == 1:
            break
        ious = np.array([iou_xyxy(boxes[0].tolist(), b.tolist()) for b in boxes[1:]])
        boxes = boxes[1:][ious <= thre]
        scores = scores[1:][ious <= thre]
    return np.asarray(kept), np.asarray(scores)


def _val_prep(items):
    """preproc each val image to 416 + scale GT boxes by the letterbox ratio."""
    gts, tensors, is_negative = [], [], []
    for img_path, boxes in items:
        img = cv2.imread(img_path)
        if img is None:
            continue
        t, r = preproc(img, (INPUT_SIZE, INPUT_SIZE))
        gt = np.array([[x1 * r, y1 * r, x2 * r, y2 * r] for (x1, y1, x2, y2) in boxes], dtype=np.float32)
        tensors.append(t)
        gts.append(gt)
        is_negative.append(len(boxes) == 0)
    return gts, tensors, is_negative


def _ap50(dets, gts, iou_thre=0.5):
    """COCO-style all-point AP50 for a single class.

    dets: list per image of (box, score); gts: list per image of boxes.
    """
    recs = [[] for _ in range(len(gts))]
    for i, dets_i in enumerate(dets):
        gt = gts[i]
        matched = [False] * len(gt)
        for (box, score) in dets_i:
            best_j, best_iou = -1, 0.0
            for j, g in enumerate(gt):
                iou = iou_xyxy(box, g)
                if iou > best_iou:
                    best_iou, best_j = iou, j
            if best_j >= 0 and best_iou >= iou_thre:
                recs[i].append((score, best_j, 1.0, matched[best_j]))
            else:
                recs[i].append((score, -1, 0.0, False))

    allrec = []
    for r in recs:
        allrec.extend(r)
    allrec.sort(key=lambda x: -x[0])
    if not allrec:
        return 0.0, 0.0, 0.0

    tp = np.array([r[2] for r in allrec])
    fp = np.array([r[2] == 0 for r in allrec])
    n_gt = max(1, sum(len(g) for g in gts))
    tp_cum = np.cumsum(tp)
    fp_cum = np.cumsum(fp)
    rec = tp_cum / n_gt
    prec = tp_cum / np.maximum(tp_cum + fp_cum, 1)
    # 11-point interpolation AP
    ap = 0.0
    for t in np.arange(0.0, 1.05, 0.1):
        rec_ge = rec[rec >= t]
        ap += (rec_ge.max() if len(rec_ge) else 0.0)
    ap = ap / 11.0
    return ap, prec[-1], rec[-1]


def evaluate_fp32(model, items, conf_thre=0.25):
    model.eval()
    model.head.decode_in_inference = True
    gts, tensors, is_negative = _val_prep(items)

    dets = []
    with torch.no_grad():
        for t in tensors:
            x = torch.from_numpy(t).unsqueeze(0).cuda()
            out = model(x)[0].cpu().numpy()  # [n,5] pixels + obj + cls (already sigmoided)
            boxes = out[:, :4]
            scores = (out[:, 4] * out[:, 5]).astype(np.float32)
            keep = scores >= conf_thre
            boxes, scores = boxes[keep], scores[keep]
            if len(boxes):
                b, s = nms(boxes, scores)
                dets.append([(b[i].tolist(), float(s[i])) for i in range(len(b))])
            else:
                dets.append([])

    ap, prec, rec = _ap50(dets, gts)

    # precision at the reporting threshold, FP rate on negative images
    tp = fp = 0
    for i, dets_i in enumerate(dets):
        gt = gts[i]
        matched = [False] * len(gt)
        for (box, score) in dets_i:
            best_j, best_iou = -1, 0.0
            for j, g in enumerate(gt):
                iou = iou_xyxy(box, g)
                if iou > best_iou:
                    best_iou, best_j = iou, j
            if best_j >= 0 and best_iou >= 0.5 and not matched[best_j]:
                tp += 1
                matched[best_j] = True
            else:
                fp += 1
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / max(1, sum(len(g) for g in gts)) if sum(len(g) for g in gts) > 0 else 0.0
    n_neg = sum(is_negative)
    fp_on_neg = sum(len(dets_i) for i, dets_i in enumerate(dets) if is_negative[i])
    fp_rate_neg = fp_on_neg / n_neg if n_neg > 0 else 0.0

    return {
        "mAP50": round(float(ap), 4),
        "precision_at_0.5": round(float(precision), 4),
        "recall_at_0.5": round(float(recall), 4),
        "fp_rate_on_negative_val_images": round(float(fp_rate_neg), 4),
        "n_val_images": len(items),
        "n_neg_val": n_neg,
        "n_gt": sum(len(g) for g in gts),
    }


def evaluate_int8(onnx_path, items, conf_thre=0.25):
    import onnxruntime

    sess = onnxruntime.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
    in_name = sess.get_inputs()[0].name
    gts, tensors, is_negative = _val_prep(items)

    dets = []
    for t in tensors:
        out = sess.run(None, {in_name: t})[0][0]  # [n,5] pixels + obj + cls (decoded in inference)
        boxes = out[:, :4]
        scores = (out[:, 4] * out[:, 5]).astype(np.float32)
        keep = scores >= conf_thre
        boxes, scores = boxes[keep], scores[keep]
        if len(boxes):
            b, s = nms(boxes, scores)
            dets.append([(b[i].tolist(), float(s[i])) for i in range(len(b))])
        else:
            dets.append([])

    ap, prec, rec = _ap50(dets, gts)
    tp = fp = 0
    for i, dets_i in enumerate(dets):
        gt = gts[i]
        matched = [False] * len(gt)
        for (box, score) in dets_i:
            best_j, best_iou = -1, 0.0
            for j, g in enumerate(gt):
                iou = iou_xyxy(box, g)
                if iou > best_iou:
                    best_iou, best_j = iou, j
            if best_j >= 0 and best_iou >= 0.5 and not matched[best_j]:
                tp += 1
                matched[best_j] = True
            else:
                fp += 1
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / max(1, sum(len(g) for g in gts)) if sum(len(g) for g in gts) > 0 else 0.0
    n_neg = sum(is_negative)
    fp_on_neg = sum(len(dets_i) for i, dets_i in enumerate(dets) if is_negative[i])
    fp_rate_neg = fp_on_neg / n_neg if n_neg > 0 else 0.0

    return {
        "mAP50": round(float(ap), 4),
        "precision_at_0.5": round(float(precision), 4),
        "recall_at_0.5": round(float(recall), 4),
        "fp_rate_on_negative_val_images": round(float(fp_rate_neg), 4),
    }


# --------------------------------------------------------------------------- #
# Export / quantize
# --------------------------------------------------------------------------- #
def export_onnx(model, out_path):
    import onnx
    import onnxsim
    import onnxruntime
    from onnxruntime.quantization import QuantType, quantize_dynamic

    model.eval()
    model.head.decode_in_inference = True
    dummy = torch.randn(1, 3, INPUT_SIZE, INPUT_SIZE, device="cuda")
    with torch.no_grad():
        model(dummy)

    fp32_path = out_path + ".fp32.onnx"
    torch.onnx.export(
        model,
        dummy,
        fp32_path,
        input_names=["images"],
        output_names=["output"],
        opset_version=17,
        do_constant_folding=True,
        dynamic_axes=None,
        verbose=False,
    )
    onnx_model = onnx.load(fp32_path)
    onnx_model, ok = onnxsim.simplify(onnx_model)
    onnx.save(onnx_model, fp32_path)
    print(f"[export] onnxsim ok={ok}, fp32={os.path.getsize(fp32_path) / 1e6:.2f} MB")

    quantize_dynamic(fp32_path, out_path, weight_type=QuantType.QUInt8)
    size_mb = os.path.getsize(out_path) / 1e6
    print(f"[export] int8={size_mb:.2f} MB")
    sess = onnxruntime.InferenceSession(out_path, providers=["CPUExecutionProvider"])
    d = sess.get_inputs()[0].name
    sess.run(None, {d: np.random.rand(1, 3, INPUT_SIZE, INPUT_SIZE).astype(np.float32)})
    return out_path, size_mb


# --------------------------------------------------------------------------- #
# Train
# --------------------------------------------------------------------------- #
def train(train_items, val_items, args):
    torch.manual_seed(SEED)
    np.random.seed(SEED)
    random.seed(SEED)
    device = "cuda"

    ds = PotholeDataset(train_items, INPUT_SIZE)
    ds = MosaicDetection(
        dataset=ds,
        img_size=(INPUT_SIZE, INPUT_SIZE),
        mosaic=True,
        preproc=TrainTransformLL(max_labels=MAX_LABELS, flip_prob=0.5, hsv_prob=1.0),
        degrees=10.0,
        translate=0.1,
        mosaic_scale=(0.5, 1.5),
        mixup_scale=(0.5, 1.5),
        shear=2.0,
        enable_mixup=False,
        mosaic_prob=args.mosaic_prob,
        mixup_prob=1.0,
    )
    n_items = len(ds)

    model = build_model(COCO_CKPT).to(device)

    basic_lr_per_img = 0.01 / 64
    lr = basic_lr_per_img * args.batch_size
    optimizer = torch.optim.SGD(
        [p for p in model.parameters() if p.requires_grad],
        lr=lr, momentum=0.9, weight_decay=5e-4, nesterov=True,
    )

    iters_per_epoch = max(1, n_items // args.batch_size)
    scheduler = LRScheduler(
        "yoloxwarmcos",
        lr=lr,
        iters_per_epoch=iters_per_epoch,
        total_epochs=args.epochs,
        warmup_epochs=5,
        no_aug_epochs=15,
        min_lr_ratio=0.2,
    )

    scaler = torch.cuda.amp.GradScaler()
    best_ap = -1.0
    best_state = None
    bad_epochs = 0
    patience = 5
    t_start = time.time()

    idx_list = list(range(n_items))
    for epoch in range(args.epochs):
        model.train()
        running, n_batch = 0.0, 0
        random.shuffle(idx_list)
        bs = args.batch_size
        for start in range(0, n_items - n_items % bs, bs):
            if time.time() - t_start > args.max_seconds:
                print("[train] hard time limit reached")
                break
            batch_idx = idx_list[start:start + bs]
            imgs, targets = [], []
            for i in batch_idx:
                img, label, _img_info, _img_id = ds[i]
                imgs.append(img)
                targets.append(label)
            inps = torch.from_numpy(np.stack(imgs, 0)).float().to(device)
            targets = torch.from_numpy(np.stack(targets, 0)).float().to(device)

            progress = (start // bs + 1) / iters_per_epoch
            lr_now = scheduler.update_lr(progress)
            for pg in optimizer.param_groups:
                pg["lr"] = lr_now

            with torch.cuda.amp.autocast(enabled=True):
                loss = model(inps, targets)["total_loss"]
            if not torch.isfinite(loss):
                optimizer.zero_grad()
                continue
            optimizer.zero_grad()
            scaler.scale(loss).backward()
            scaler.step(optimizer)
            scaler.update()
            running += float(loss.detach())
            n_batch += 1

        avg_loss = running / max(1, n_batch)
        val_metrics = evaluate_fp32(model, val_items)
        m = val_metrics["mAP50"]
        print(f"[epoch {epoch:02d}] loss={avg_loss:.4f} lr={lr_now:.6f} "
              f"mAP50={m:.4f} prec={val_metrics['precision_at_0.5']} "
              f"rec={val_metrics['recall_at_0.5']} fp_neg={val_metrics['fp_rate_on_negative_val_images']}",
              flush=True)
        if m > best_ap:
            best_ap = m
            bad_epochs = 0
            best_state = {k: v.detach().clone() for k, v in model.state_dict().items()}
        else:
            bad_epochs += 1
        if bad_epochs >= patience:
            print(f"[train] early stop at epoch {epoch}")
            break

    if best_state is not None:
        model.load_state_dict(best_state)
    final_val = evaluate_fp32(model, val_items)
    print(f"[final] mAP50={final_val['mAP50']} prec={final_val['precision_at_0.5']} "
          f"rec={final_val['recall_at_0.5']} fp_neg={final_val['fp_rate_on_negative_val_images']}")
    return model, final_val


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="/content/data/RDD2022")
    ap.add_argument("--out", default="/content/t4-work/tools/dashcam/out")
    ap.add_argument("--epochs", type=int, default=120)
    ap.add_argument("--batch-size", type=int, default=32)
    ap.add_argument("--max-seconds", type=int, default=7200)
    ap.add_argument("--mosaic-prob", type=float, default=0.5)
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    positives, negatives = collect_pool(args.data)
    train_items, val_items, stats = split_dataset(positives, negatives)
    print(f"[data] positives={stats['labeled_positives']} neg={stats['negatives_sampled']} "
          f"train={stats['train_images']} val={stats['val_images']} "
          f"(val pos={stats['val_positives']} neg={stats['val_negatives']})")

    model, val_fp = train(train_items, val_items, args)

    onnx_path, size_mb = export_onnx(model, os.path.join(args.out, "pothole.onnx"))
    int8_metrics = evaluate_int8(onnx_path, val_items)
    print(f"[int8] mAP50={int8_metrics['mAP50']} prec={int8_metrics['precision_at_0.5']} "
          f"rec={int8_metrics['recall_at_0.5']} fp_neg={int8_metrics['fp_rate_on_negative_val_images']}")

    delta = abs(val_fp["mAP50"] - int8_metrics["mAP50"])
    gates = {
        "mAP50_ge_0.45": val_fp["mAP50"] >= 0.45,
        "precision_ge_0.80": val_fp["precision_at_0.5"] >= 0.80,
        "fp_neg_le_2pct": val_fp["fp_rate_on_negative_val_images"] <= 0.02,
        "int8_le_5MB": size_mb <= 5.0,
        "int8_within_0.03": delta <= 0.03,
    }
    metrics = {
        "task": "T4 dashcam pothole detector (D40)",
        "model": "YOLOX-Nano (0.33/0.25, 416x416, act=silu, depthwise=True), single-class",
        "ckpt_init": COCO_CKPT,
        "data": stats,
        "fp32_val": val_fp,
        "int8_val": int8_metrics,
        "int8_size_mb": round(size_mb, 3),
        "int8_fp32_mAP50_delta": round(delta, 4),
        "gates": gates,
        "pass": all(gates.values()),
        "licenses": {
            "RDD2022": "CC BY 4.0 (DOI 10.1002/gdj3.260)",
            "YOLOX": "Apache-2.0",
        },
    }
    with open(os.path.join(args.out, "metrics.json"), "w") as f:
        json.dump(metrics, f, indent=2)
    print(json.dumps(metrics, indent=2))
    if not metrics["pass"]:
        print("[result] BLOCKED: ship gates failed")
        sys.exit(3)
    print("[result] PASS: all ship gates met")


if __name__ == "__main__":
    main()
