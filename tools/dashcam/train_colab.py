#!/usr/bin/env python3
"""T4 dashcam road-damage detector: pothole (RDD2022 D40 + optional public pothole sets) and rough road (D20).

Stages, each time-boxed and resumable (a finished stage writes <out>/<stage>/DONE and is skipped on rerun):
  1. mvp      YOLOX-Nano from COCO/checkpoint. Exported and shipped as soon as it finishes,
              so a usable model exists even if later stages run out of time.
  2. teacher  YOLOX-M from COCO checkpoint (stronger teacher, too large for mobile).
  3. distill  YOLOX-Nano initialized from mvp, trained with normal detection loss plus
              temperature-scaled knowledge distillation from the teacher's objectness and class logits.

Upgrades over run3 (0.3997 test AP50, recall 0.2769 @ precision 0.8308; INT8 collapsed to 0.027):
  - Multi-source public pothole ingestion (`--extra-pothole-dirs`): YOLO/VOC datasets mapped to class 0 (`pothole`,
    train split only so RDD2022 `EVAL_COUNTRIES` val/test comparability stays pure).
  - Higher-res `--imgsz` (default 512) + EMA decay + MixUp alongside Mosaic for small/distant potholes.
  - Balanced recall (Val threshold sweep prioritizing P>=0.80 with higher recall) + KD temperature scaling.
  - Safe hybrid INT8 quantization: excludes detection head convs (`reg_preds`, `obj_preds`, `cls_preds` / `/head/`)
    so QDQ quantization does not destroy bounding-box/classification calibration.

App contract (written to metrics.json): BGR uint8, letterbox to INPUTxINPUT top-left with pad value 114,
no mean/std normalisation, float32 NCHW. Output [1, N, 5 + num_classes]: cx, cy, w, h in input pixels,
objectness, per-class probabilities (all already sigmoided). Score = objectness * class probability.
"""

import argparse
from copy import deepcopy
import glob
import json
import math
import os
import random
import re
import shutil
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
import zlib
from multiprocessing import Pool

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

CLASSES = ["pothole", "rough"]
LABEL_TO_CLASS = {"D40": 0, "D20": 1}
HARD_NEGATIVE_LABELS = {"D43", "D44", "D50"}
SKIP_COUNTRIES = {"China_Drone"}
EVAL_COUNTRIES = {"United_States", "Norway", "Japan", "Czech"}  # roads closest to Canada; India/China train only
INPUT = 512
SEED = 42
MAX_LABELS = 120
BLOCK = 50
CKPT_URL = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/{}.pth"
ARCH = {  # depth, width, depthwise
    "yolox_nano": (0.33, 0.25, True),
    "yolox_m": (0.67, 0.75, False),
}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# --------------------------------------------------------------------------- data
def parse_xml(path):
    """Return (boxes [[x1,y1,x2,y2,cls]], set of all label names)."""
    try:
        root = ET.parse(path).getroot()
    except ET.ParseError:
        return [], set()
    boxes, names = [], set()
    for o in root.findall(".//object"):
        name = (o.findtext("name") or "").strip()
        names.add(name)
        cls = LABEL_TO_CLASS.get(name)
        if cls is None and name.lower() in ("pothole", "potholes"):
            cls = 0
        if cls is None:
            continue
        bb = o.find("bndbox")
        try:
            x1, y1, x2, y2 = (float(bb.findtext(k)) for k in ("xmin", "ymin", "xmax", "ymax"))
        except (TypeError, ValueError, AttributeError):
            continue
        if x2 > x1 and y2 > y1:
            boxes.append([x1, y1, x2, y2, float(cls)])
    return boxes, names


def parse_yolo_txt(txt_path, w, h):
    """Parse normalized YOLO labels `<cls> xc yc bw bh` mapped as pothole (cls 0)."""
    boxes = []
    try:
        with open(txt_path, "r") as f:
            for line in f:
                parts = line.strip().split()
                if len(parts) < 5:
                    continue
                _, xc, yc, bw, bh = map(float, parts[:5])
                x1 = max(0.0, (xc - bw / 2.0) * w)
                y1 = max(0.0, (yc - bh / 2.0) * h)
                x2 = min(float(w), (xc + bw / 2.0) * w)
                y2 = min(float(h), (yc + bh / 2.0) * h)
                if x2 > x1 and y2 > y1:
                    boxes.append([x1, y1, x2, y2, 0.0])
    except OSError:
        return []
    return boxes


def block_key(country, stem):
    m = re.search(r"(\d+)$", stem)
    return f"{country}:{int(m.group(1)) // BLOCK}" if m else f"{country}:{stem}"


def assign_split(key):
    h = zlib.crc32(f"{SEED}:{key}".encode()) % 100
    return "test" if h < 10 else ("val" if h < 20 else "train")


def collect(root, extra_pothole_dirs=()):
    """Walk RDD2022 + optional public pothole folders; extra public folders go to train only."""
    items = []  # dict(path, country, boxes, kind, split)
    for country in sorted(os.listdir(root)):
        cdir = os.path.join(root, country)
        if country in SKIP_COUNTRIES or not os.path.isdir(cdir):
            continue
        for sub in sorted(os.listdir(cdir)):
            imdir = os.path.join(cdir, sub, "images")
            xdir = os.path.join(cdir, sub, "annotations", "xmls")
            if not (os.path.isdir(imdir) and os.path.isdir(xdir)):
                continue
            xmls = {os.path.splitext(f)[0]: f for f in os.listdir(xdir) if f.endswith(".xml")}
            for name in sorted(os.listdir(imdir)):
                stem, ext = os.path.splitext(name)
                if ext.lower() not in (".jpg", ".jpeg", ".png") or stem not in xmls:
                    continue
                boxes, names = parse_xml(os.path.join(xdir, xmls[stem]))
                kind = "pos" if boxes else ("hard" if names & HARD_NEGATIVE_LABELS else "neg")
                items.append(dict(path=os.path.join(imdir, name), country=country, boxes=boxes,
                                  kind=kind, split=assign_split(block_key(country, stem)) if country in EVAL_COUNTRIES else "train"))

    for idx, edir in enumerate(extra_pothole_dirs):
        edir = edir.strip()
        if not edir or not os.path.isdir(edir):
            continue
        tag = f"PublicPothole_{idx}"
        for im_path in sorted(glob.glob(os.path.join(edir, "**", "*.*"), recursive=True)):
            stem, ext = os.path.splitext(im_path)
            if ext.lower() not in (".jpg", ".jpeg", ".png"):
                continue
            xml_cand = stem + ".xml"
            txt_cand = stem + ".txt"
            if not os.path.exists(txt_cand):
                txt_cand = im_path.replace(os.sep + "images" + os.sep, os.sep + "labels" + os.sep)
                txt_cand = os.path.splitext(txt_cand)[0] + ".txt"
            boxes = []
            if os.path.exists(xml_cand):
                boxes, _ = parse_xml(xml_cand)
            elif os.path.exists(txt_cand):
                im = cv2.imread(im_path)
                if im is not None:
                    boxes = parse_yolo_txt(txt_cand, im.shape[1], im.shape[0])
            if boxes:
                items.append(dict(path=im_path, country=tag, boxes=boxes, kind="pos", split="train"))
    return items


def _cache_one(job):
    src, dst, imgsz = job
    img = cv2.imread(src)
    if img is None:
        return None
    h, w = img.shape[:2]
    if os.path.exists(dst):
        c = cv2.imread(dst)
        if c is not None and max(c.shape[:2]) == min(imgsz, max(h, w)):
            return w, c.shape[1]
    r = min(imgsz / h, imgsz / w)
    img = cv2.resize(img, (max(1, round(w * r)), max(1, round(h * r))), interpolation=cv2.INTER_AREA)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    cv2.imwrite(dst + ".part.jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 95])
    os.replace(dst + ".part.jpg", dst)
    return w, img.shape[1]


def build_cache(items, cache_dir, workers, imgsz):
    """Resize every image once so its long side fits imgsz; scale its boxes to match."""
    jobs = []
    for it in items:
        stem = os.path.basename(it["path"]).rsplit(".", 1)[0]
        h = zlib.crc32(it["path"].encode())
        jobs.append((it["path"], os.path.join(cache_dir, it["country"], f"{stem}_{h:08x}.jpg"), imgsz))
    with Pool(workers) as p:
        sizes = p.map(_cache_one, jobs, chunksize=64)
    out = []
    for it, (_src, dst, _sz), wh in zip(items, jobs, sizes):
        if wh is None:
            continue
        r = wh[1] / wh[0]
        out.append(dict(it, path=dst, boxes=[[b[0] * r, b[1] * r, b[2] * r, b[3] * r, b[4]] for b in it["boxes"]]))
    return out


def select(items, rng):
    """Training pool: all positives and hard negatives, plain negatives up to half the positives."""
    by = {s: [i for i in items if i["split"] == s] for s in ("train", "val", "test")}
    res = {}
    for s, lst in by.items():
        pos = [i for i in lst if i["kind"] == "pos"]
        hard = [i for i in lst if i["kind"] == "hard"]
        neg = [i for i in lst if i["kind"] == "neg"]
        rng.shuffle(neg)
        res[s] = pos + hard + neg[: len(pos) // 2]
        rng.shuffle(res[s])
    return res


class RDDDataset:
    """The pull_item contract of yolox COCODataset: image resized to fit INPUT, labels [x1,y1,x2,y2,cls] in its pixels."""

    def __init__(self, items, imgsz):
        self.items = items
        self.input_dim = (imgsz, imgsz)

    def __len__(self):
        return len(self.items)

    def load_anno(self, idx):
        b = self.items[idx]["boxes"]
        return np.asarray(b, dtype=np.float32).reshape(-1, 5)

    def pull_item(self, idx):
        it = self.items[idx]
        img = cv2.imread(it["path"])
        if img is None:
            raise FileNotFoundError(it["path"])
        labels = np.asarray(it["boxes"], dtype=np.float32).reshape(-1, 5)
        return img, labels.copy(), img.shape[:2], idx


def phone_augment(img):
    """Night, glare, motion blur, rain streaks and JPEG compression, as a phone dashcam produces."""
    r = random.random()
    if r < 0.25:  # night: darker, noisier
        img = np.clip(img.astype(np.float32) * random.uniform(0.25, 0.6) + np.random.normal(0, 6, img.shape), 0, 255).astype(np.uint8)
    elif r < 0.42:  # glare
        img = np.clip(img.astype(np.float32) * random.uniform(1.15, 1.55) + random.uniform(10, 42), 0, 255).astype(np.uint8)
    if random.random() < 0.25:  # motion blur
        k = random.choice([5, 7, 9])
        kern = np.zeros((k, k), np.float32)
        kern[k // 2, :] = 1.0 / k
        img = cv2.filter2D(img, -1, kern)
    if random.random() < 0.12:  # rain streaks
        rain = np.zeros(img.shape[:2], np.uint8)
        for _ in range(random.randint(50, 150)):
            x, y = random.randrange(img.shape[1]), random.randrange(img.shape[0])
            cv2.line(rain, (x, y), (x + random.randint(-3, 3), y + random.randint(8, 20)), 200, 1)
        img = cv2.add(img, cv2.merge([rain, rain, rain]) // 3)
    if random.random() < 0.5:  # phone JPEG quality
        ok, enc = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, random.randint(40, 85)])
        if ok:
            img = cv2.imdecode(enc, cv2.IMREAD_COLOR)
    return img


def make_train_loader(items, batch, workers, mosaic, imgsz):
    from yolox.data.data_augment import TrainTransform
    from yolox.data.datasets.mosaicdetection import MosaicDetection

    class PhoneTransform(TrainTransform):
        def __call__(self, image, targets, input_dim):
            return super().__call__(phone_augment(image), targets, input_dim)

    ds = MosaicDetection(dataset=RDDDataset(items, imgsz), img_size=(imgsz, imgsz), mosaic=mosaic,
                         preproc=PhoneTransform(max_labels=MAX_LABELS, flip_prob=0.5, hsv_prob=1.0),
                         degrees=6.0, translate=0.1, mosaic_scale=(0.5, 1.6), mixup_scale=(0.6, 1.4),
                         shear=2.0, enable_mixup=mosaic, mosaic_prob=0.55)
    return torch.utils.data.DataLoader(ds, batch_size=batch, shuffle=True, num_workers=workers,
                                       drop_last=True, pin_memory=True, worker_init_fn=_seed_worker)


def _seed_worker(wid):
    s = torch.initial_seed() % 2**32
    random.seed(s)
    np.random.seed(s)


# --------------------------------------------------------------------------- model
class YOLOX(nn.Module):
    def __init__(self, arch, num_classes):
        super().__init__()
        from yolox.models import YOLOPAFPN
        from yolox.models.yolo_head import YOLOXHead
        d, w, dw = ARCH[arch]
        self.backbone = YOLOPAFPN(d, w, in_channels=[256, 512, 1024], act="silu", depthwise=dw)
        self.head = YOLOXHead(num_classes, w, in_channels=[256, 512, 1024], act="silu", depthwise=dw)

    def forward(self, x, targets=None):
        f = self.backbone(x)
        if self.training:
            return self.head(f, targets, x)[0]
        return self.head(f)


class ModelEMA:
    """Exponential moving average of trainable weights + buffers for higher recall/AP stability."""

    def __init__(self, model, decay=0.9998):
        self.ema = deepcopy(model).eval()
        self.updates = 0
        self.decay = lambda x: decay * (1 - math.exp(-x / 2000))
        for p in self.ema.parameters():
            p.requires_grad_(False)

    @torch.no_grad()
    def update(self, model):
        self.updates += 1
        d = self.decay(self.updates)
        msd = model.state_dict()
        for k, v in self.ema.state_dict().items():
            if v.dtype.is_floating_point:
                v.mul_(d).add_(msd[k].detach(), alpha=1.0 - d)
            else:
                v.copy_(msd[k])


def init_head_bias(model):
    for conv in list(model.head.cls_preds) + list(model.head.obj_preds):
        nn.init.constant_(conv.bias, -np.log((1 - 0.01) / 0.01))


def build(arch, ckpt_dir, init_from=None):
    model = YOLOX(arch, len(CLASSES))
    for m in model.modules():
        if isinstance(m, nn.BatchNorm2d):
            m.eps, m.momentum = 1e-3, 0.03
    init_head_bias(model)
    path = init_from
    if path is None:
        path = os.path.join(ckpt_dir, arch + ".pth")
        if not os.path.exists(path):
            os.makedirs(ckpt_dir, exist_ok=True)
            log("downloading", CKPT_URL.format(arch))
            urllib.request.urlretrieve(CKPT_URL.format(arch), path + ".part")
            os.replace(path + ".part", path)
    ck = torch.load(path, map_location="cpu", weights_only=False)
    state = ck.get("model", ck)
    mine = model.state_dict()
    keep = {k: v for k, v in state.items() if k in mine and mine[k].shape == v.shape}
    model.load_state_dict(keep, strict=False)
    log(f"[{arch}] loaded {len(keep)}/{len(mine)} tensors from {os.path.basename(path)}; "
        f"params {sum(p.numel() for p in model.parameters()) / 1e6:.2f} M")
    return model


# --------------------------------------------------------------------------- evaluation
def letterbox(img, imgsz):
    r = min(imgsz / img.shape[0], imgsz / img.shape[1])
    out = np.full((imgsz, imgsz, 3), 114, np.uint8)
    rs = cv2.resize(img, (int(img.shape[1] * r), int(img.shape[0] * r)), interpolation=cv2.INTER_LINEAR)
    out[: rs.shape[0], : rs.shape[1]] = rs
    return np.ascontiguousarray(out.transpose(2, 0, 1), dtype=np.float32), r


def decode(out, conf=0.01, iou=0.45):
    """out: [N, 5+C] decoded head output -> list of (x1,y1,x2,y2,score,cls) after class-wise NMS."""
    import torchvision
    out = torch.as_tensor(out, dtype=torch.float32)
    cls_p, cls_i = out[:, 5:].max(1)
    score = out[:, 4] * cls_p
    keep = score >= conf
    out, score, cls_i = out[keep], score[keep], cls_i[keep]
    if not len(out):
        return np.zeros((0, 6), np.float32)
    xyxy = torch.stack([out[:, 0] - out[:, 2] / 2, out[:, 1] - out[:, 3] / 2,
                        out[:, 0] + out[:, 2] / 2, out[:, 1] + out[:, 3] / 2], 1)
    k = torchvision.ops.batched_nms(xyxy, score, cls_i, iou)
    return torch.cat([xyxy[k], score[k, None], cls_i[k, None].float()], 1).numpy()


def iou_matrix(a, b):
    if not len(a) or not len(b):
        return np.zeros((len(a), len(b)), np.float32)
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    aa = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    ab = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    return inter / np.maximum(aa[:, None] + ab[None, :] - inter, 1e-9)


def match(dets, gts, cls):
    """Greedy match by score per image for one class. Returns (scores, is_tp, n_gt)."""
    scores, tps, n_gt = [], [], 0
    for d, g in zip(dets, gts):
        d = d[d[:, 5] == cls]
        g = g[g[:, 4] == cls]
        n_gt += len(g)
        d = d[np.argsort(-d[:, 4])]
        used = np.zeros(len(g), bool)
        ious = iou_matrix(d[:, :4], g[:, :4])
        for i in range(len(d)):
            j = -1
            if len(g):
                cand = np.where((ious[i] >= 0.5) & ~used)[0]
                if len(cand):
                    j = cand[np.argmax(ious[i][cand])]
            scores.append(d[i, 4])
            tps.append(j >= 0)
            if j >= 0:
                used[j] = True
    return np.asarray(scores), np.asarray(tps, bool), n_gt


def ap50(scores, tps, n_gt):
    if n_gt == 0 or not len(scores):
        return 0.0
    o = np.argsort(-scores)
    tp = np.cumsum(tps[o])
    fp = np.cumsum(~tps[o])
    rec = tp / n_gt
    prec = tp / np.maximum(tp + fp, 1)
    mrec = np.concatenate([[0], rec, [1]])
    mpre = np.concatenate([[0], prec, [0]])
    for i in range(len(mpre) - 2, -1, -1):
        mpre[i] = max(mpre[i], mpre[i + 1])
    idx = np.where(mrec[1:] != mrec[:-1])[0]
    return float(np.sum((mrec[idx + 1] - mrec[idx]) * mpre[idx + 1]))


def pr_at(scores, tps, n_gt, thr):
    k = scores >= thr
    tp = int(tps[k].sum())
    fp = int(k.sum()) - tp
    return (tp / (tp + fp) if tp + fp else 0.0), (tp / n_gt if n_gt else 0.0)


def pick_threshold(scores, tps, n_gt, target):
    """Lowest threshold whose precision >= target (most recall); None if the target is never reached."""
    for thr in np.arange(0.05, 0.96, 0.01):
        p, r = pr_at(scores, tps, n_gt, thr)
        if p >= target and r > 0:
            return round(float(thr), 2)
    return None


class Runner:
    """Runs a torch model or an ONNX session on letterboxed images; returns decoded detections."""

    def __init__(self, model=None, onnx_path=None, device="cpu"):
        self.model, self.device, self.sess = model, device, None
        if onnx_path:
            import onnxruntime
            self.sess = onnxruntime.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
            self.inp = self.sess.get_inputs()[0].name

    @torch.no_grad()
    def __call__(self, batch):
        if self.sess is not None:
            return [self.sess.run(None, {self.inp: b[None]})[0][0] for b in batch]
        self.model.eval()
        x = torch.from_numpy(np.stack(batch)).to(self.device)
        with torch.autocast(device_type="cuda", enabled=self.device == "cuda"):
            out = self.model(x)
        return [o.float().cpu().numpy() for o in out]


def evaluate(runner, items, imgsz, thresholds=None, bs=32):
    dets, gts, countries = [], [], []
    for s in range(0, len(items), bs):
        chunk = items[s: s + bs]
        imgs, rs = [], []
        for it in chunk:
            t, r = letterbox(cv2.imread(it["path"]), imgsz)
            imgs.append(t)
            rs.append(r)
        for it, out, r in zip(chunk, runner(imgs), rs):
            dets.append(decode(out))
            g = np.asarray(it["boxes"], np.float32).reshape(-1, 5).copy()
            g[:, :4] *= r
            gts.append(g)
            countries.append(it["country"])
    res = {"images": len(items)}
    for c, name in enumerate(CLASSES):
        sc, tp, n = match(dets, gts, c)
        cr = {"ap50": round(ap50(sc, tp, n), 4), "n_gt": n}
        target = 0.80 if name == "pothole" else 0.60
        thr = (thresholds or {}).get(name) or pick_threshold(sc, tp, n, target)
        cr["threshold"] = thr
        if thr is not None:
            p, r = pr_at(sc, tp, n, thr)
            cr["precision"], cr["recall"] = round(p, 4), round(r, 4)
        res[name] = cr
    per_country = {}
    for ctry in sorted(set(countries)):
        idx = [i for i, c in enumerate(countries) if c == ctry]
        sc, tp, n = match([dets[i] for i in idx], [gts[i] for i in idx], 0)
        per_country[ctry] = {"pothole_ap50": round(ap50(sc, tp, n), 4), "n_gt": n}
    res["pothole_by_country"] = per_country
    return res


# --------------------------------------------------------------------------- training
class KD:
    """Captures objectness/class logits of every head level through forward hooks."""

    def __init__(self, model):
        self.out = {}
        self.hooks = []
        for k, conv in enumerate(model.head.obj_preds):
            self.hooks.append(conv.register_forward_hook(self._hook(("obj", k))))
        for k, conv in enumerate(model.head.cls_preds):
            self.hooks.append(conv.register_forward_hook(self._hook(("cls", k))))

    def _hook(self, key):
        def f(_m, _i, o):
            self.out[key] = o
        return f

    def remove(self):
        for h in self.hooks:
            h.remove()
        self.hooks.clear()


def kd_loss(s, t, levels, temp=1.5):
    total, norm = 0.0, 0.0
    for k in range(levels):
        t_obj = torch.sigmoid(t[("obj", k)].float() / temp)
        t_cls = torch.sigmoid(t[("cls", k)].float() / temp)
        s_obj = s[("obj", k)].float() / temp
        s_cls = s[("cls", k)].float() / temp
        total = total + F.binary_cross_entropy_with_logits(s_obj, t_obj, reduction="sum") * (temp * temp)
        total = total + (t_obj * F.binary_cross_entropy_with_logits(s_cls, t_cls, reduction="none")).sum() * (temp * temp)
        norm = norm + t_obj.sum()
    return total / torch.clamp(norm, min=1.0)


def lr_at(frac, base):
    """Warm up over the first 5 % of the time budget, then cosine down to 5 % of base."""
    if frac < 0.05:
        return base * (frac / 0.05) ** 2
    f = min(1.0, (frac - 0.05) / 0.95)
    return base * (0.05 + 0.95 * 0.5 * (1 + np.cos(np.pi * f)))


def train_stage(name, model, data, args, seconds, teacher=None):
    dev = args.device
    model.to(dev)
    ema = ModelEMA(model)
    s_kd = t_kd = None
    if teacher is not None:
        teacher.to(dev).eval()
        for p in teacher.parameters():
            p.requires_grad_(False)
        s_kd, t_kd = KD(model), KD(teacher)
    base_lr = 0.01 / 64 * args.batch * (0.5 if args.init and name == "mvp" else 1.0)
    pg_bn, pg_w, pg_b = [], [], []
    for mod in model.modules():
        if hasattr(mod, "bias") and isinstance(mod.bias, nn.Parameter):
            pg_b.append(mod.bias)
        if isinstance(mod, nn.BatchNorm2d):
            pg_bn.append(mod.weight)
        elif hasattr(mod, "weight") and isinstance(mod.weight, nn.Parameter):
            pg_w.append(mod.weight)
    opt = torch.optim.SGD(pg_bn, lr=base_lr, momentum=0.9, nesterov=True)
    opt.add_param_group({"params": pg_w, "weight_decay": 5e-4})
    opt.add_param_group({"params": pg_b})
    scaler = torch.amp.GradScaler("cuda", enabled=dev == "cuda")
    best_ap, best_path = -1.0, os.path.join(args.out, name, "best.pth")
    os.makedirs(os.path.dirname(best_path), exist_ok=True)
    t0, it, next_eval = time.time(), 0, seconds / args.evals
    mosaic_off_at = 0.85
    epoch = 0
    try:
        while True:
            frac = (time.time() - t0) / seconds
            if frac >= 1.0:
                break
            loader = make_train_loader(data["train"], args.batch, args.workers, mosaic=frac < mosaic_off_at, imgsz=args.imgsz)
            model.train()
            for imgs, targets, _info, _ids in loader:
                frac = (time.time() - t0) / seconds
                if frac >= 1.0 or (frac >= mosaic_off_at and loader.dataset.enable_mosaic):
                    break
                lr = lr_at(frac, base_lr)
                for g in opt.param_groups:
                    g["lr"] = lr
                imgs = imgs.to(dev, non_blocking=True).float()
                targets = targets.to(dev, non_blocking=True).float()
                with torch.autocast(device_type="cuda", enabled=dev == "cuda"):
                    loss = model(imgs, targets)
                    kd = torch.zeros((), device=dev)
                    if teacher is not None:
                        with torch.no_grad():
                            teacher(imgs)
                        kd = kd_loss(s_kd.out, t_kd.out, len(model.head.obj_preds), temp=args.kd_temp) * args.kd_weight
                    total = loss + kd
                opt.zero_grad(set_to_none=True)
                if not torch.isfinite(total):
                    continue
                scaler.scale(total).backward()
                scaler.step(opt)
                scaler.update()
                ema.update(model)
                it += 1
                if it % 50 == 0:
                    log(f"[{name}] it {it} {frac * 100:.0f}% lr {lr:.5f} loss {float(loss):.3f} kd {float(kd):.3f}")
                if time.time() - t0 >= next_eval:
                    break
            epoch += 1
            if time.time() - t0 >= next_eval or (time.time() - t0) / seconds >= 1.0:
                next_eval += seconds / args.evals
                r = evaluate(Runner(ema.ema, device=dev), data["val"][: args.val_cap], args.imgsz)
                ap = r["pothole"]["ap50"]
                log(f"[{name}] val (EMA) pothole AP50 {ap} rough AP50 {r['rough']['ap50']} ({(time.time() - t0) / 60:.0f} min)")
                if ap > best_ap:
                    best_ap = ap
                    torch.save({"model": ema.ema.state_dict(), "val": r}, best_path)
        if best_ap < 0:
            torch.save({"model": ema.ema.state_dict()}, best_path)
        model.load_state_dict(torch.load(best_path, map_location=dev, weights_only=False)["model"])
    finally:
        if s_kd is not None:
            s_kd.remove()
        if t_kd is not None:
            t_kd.remove()
    return model


# --------------------------------------------------------------------------- export
def export(model, path, device, imgsz):
    import onnx
    model = model.to(device).eval()
    model.head.decode_in_inference = True
    dummy = torch.zeros(1, 3, imgsz, imgsz, device=device)
    torch.onnx.export(model, dummy, path, input_names=["images"], output_names=["output"],
                      opset_version=17, do_constant_folding=True, dynamo=False)
    try:
        import onnxsim
        m, ok = onnxsim.simplify(onnx.load(path))
        if ok:
            onnx.save(m, path)
    except ImportError:
        pass
    return path


def quantize_int8_hybrid(fp32_path, int8_path, calib_items, imgsz):
    """QDQ INT8 quantization excluding detection head nodes so box/obj/cls calibration never collapses."""
    import onnx
    from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static

    class Reader(CalibrationDataReader):
        def __init__(self):
            self.it = iter([{"images": letterbox(cv2.imread(i["path"]), imgsz)[0][None]} for i in calib_items])

        def get_next(self):
            return next(self.it, None)

    m = onnx.load(fp32_path)
    tokens = ("head", "cls_pred", "obj_pred", "reg_pred")
    head_nodes = [
        n.name for n in m.graph.node
        if n.name and (
            any(tok in n.name.lower() for tok in tokens)
            or any(any(tok in inp.lower() for tok in tokens) for inp in n.input)
        )
    ]
    assert len(head_nodes) > 0, "hybrid INT8 failed to locate detection head nodes to exclude"
    log(f"[int8] excluding {len(head_nodes)} detection head nodes from QDQ quantization")
    quantize_static(
        fp32_path,
        int8_path,
        Reader(),
        quant_format=QuantFormat.QDQ,
        per_channel=True,
        activation_type=QuantType.QUInt8,
        weight_type=QuantType.QInt8,
        op_types_to_quantize=["Conv"],
        nodes_to_exclude=head_nodes,
    )
    return int8_path


def ship(stage_dir, model, data, args, tag):
    """Export FP32 + hybrid INT8, evaluate both on test split with thresholds chosen on validation."""
    fp32 = export(model, os.path.join(stage_dir, "model.fp32.onnx"), args.device, args.imgsz)
    val = evaluate(Runner(onnx_path=fp32), data["val"][: args.val_cap], args.imgsz)
    thr = {c: val[c]["threshold"] for c in CLASSES}
    test_fp32 = evaluate(Runner(onnx_path=fp32), data["test"], args.imgsz, thr)
    info = {"stage": tag, "val_fp32": val, "test_fp32": test_fp32, "fp32_mb": round(os.path.getsize(fp32) / 1e6, 3)}
    chosen = fp32
    try:
        int8 = quantize_int8_hybrid(fp32, os.path.join(stage_dir, "model.int8.onnx"), data["val"][:300], args.imgsz)
        test_int8 = evaluate(Runner(onnx_path=int8), data["test"], args.imgsz, thr)
        info.update(test_int8=test_int8, int8_mb=round(os.path.getsize(int8) / 1e6, 3))
        if test_int8["pothole"]["ap50"] >= test_fp32["pothole"]["ap50"] - 0.015:
            chosen = int8
    except Exception as e:
        info["int8_error"] = repr(e)[:300]
    info["shipped_file"] = os.path.basename(chosen)
    info["thresholds"] = thr
    with open(os.path.join(stage_dir, "result.json"), "w") as f:
        json.dump(info, f, indent=2)
    return chosen, info


def publish(chosen, info, data, args, stats):
    """Copy the chosen model to <out>/pothole.onnx and write metrics.json + golden test files."""
    dst = os.path.join(args.out, "pothole.onnx")
    shutil.copyfile(chosen, dst + ".part")
    os.replace(dst + ".part", dst)
    thr = info["thresholds"]
    test = info.get("test_int8") if info["shipped_file"].endswith("int8.onnx") else info["test_fp32"]
    rough_usable = thr.get("rough") is not None and (test["rough"].get("precision") or 0) >= 0.60
    pothole_ok = thr.get("pothole") is not None and (test["pothole"].get("precision") or 0) >= 0.80
    sz = args.imgsz
    metrics = {
        "model": f"YOLOX-Nano ({info['stage']}), {sz}x{sz}",
        "classes": CLASSES,
        "use_class": {"pothole": pothole_ok, "rough": rough_usable},
        "thresholds": thr,
        "nms_iou": 0.45,
        "contract": {
            "input": f"images float32 [1,3,{sz},{sz}], BGR, 0-255, no normalisation",
            "letterbox": f"scale = min({sz}/h, {sz}/w); resize; place top-left; pad value 114",
            "output": "output float32 [1,N,7]: cx,cy,w,h (input pixels), objectness, p(pothole), p(rough); already sigmoided",
            "score": "objectness * class probability; class-wise NMS at nms_iou; divide boxes by scale for frame pixels",
        },
        "shipped_file": info["shipped_file"],
        "size_mb": round(os.path.getsize(dst) / 1e6, 3),
        "test": test,
        "data": stats,
        "stages": {},
        "licenses": {"RDD2022": "CC BY 4.0 (Arya et al., Geoscience Data Journal, doi 10.1002/gdj3.260)",
                     "YOLOX code and COCO checkpoints": "Apache-2.0 (Megvii)"},
    }
    old = os.path.join(args.out, "metrics.json")
    if os.path.exists(old):
        metrics["stages"] = json.load(open(old)).get("stages", {})
    metrics["stages"][info["stage"]] = {k: info[k] for k in info if k.startswith(("test", "val", "fp32", "int8"))}
    with open(old + ".part", "w") as f:
        json.dump(metrics, f, indent=2)
    os.replace(old + ".part", old)
    golden(dst, data["test"], args)
    log(f"PUBLISHED {info['stage']}: {metrics['shipped_file']} {metrics['size_mb']} MB, test pothole "
        f"AP50 {test['pothole']['ap50']} P {test['pothole'].get('precision')} R {test['pothole'].get('recall')}, "
        f"rough AP50 {test['rough']['ap50']}, use={metrics['use_class']}")


def golden(onnx_path, test_items, args):
    gdir = os.path.join(args.out, "golden")
    shutil.rmtree(gdir, ignore_errors=True)
    os.makedirs(gdir)
    picks = [i for i in test_items if i["kind"] == "pos"][:7] + [i for i in test_items if i["kind"] != "pos"][:3]
    run = Runner(onnx_path=onnx_path)
    cases = []
    for n, it in enumerate(picks):
        img = cv2.imread(it["path"])
        name = f"g{n:02d}.jpg"
        cv2.imwrite(os.path.join(gdir, name), img, [cv2.IMWRITE_JPEG_QUALITY, 85])
        img = cv2.imread(os.path.join(gdir, name))
        t, r = letterbox(img, args.imgsz)
        d = decode(run([t])[0], conf=0.25)
        cases.append({"file": name, "source": os.path.basename(it["path"]), "scale": r,
                      "detections_input_px": [[round(float(v), 2) for v in row] for row in d]})
    with open(os.path.join(gdir, "golden.json"), "w") as f:
        json.dump({"conf": 0.25, "nms_iou": 0.45, "cases": cases}, f, indent=1)


# --------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="/content/data/RDD2022")
    ap.add_argument("--extra-pothole-dirs", default="", help="comma-separated public pothole YOLO/VOC dataset dirs (train only)")
    ap.add_argument("--imgsz", type=int, default=INPUT, help="input size (512 lifts small-pothole recall over 416)")
    ap.add_argument("--cache", default="/content/data/rdd_cache")
    ap.add_argument("--out", default="/content/t4-work/tools/dashcam/out")
    ap.add_argument("--ckpts", default="/content/yolox/checkpoints")
    ap.add_argument("--yolox", default="/content/yolox")
    ap.add_argument("--budget", type=int, default=10800, help="total seconds for all training stages")
    ap.add_argument("--split", default="0.30,0.38,0.32", help="share of the budget for mvp,teacher,distill")
    ap.add_argument("--min-stage", type=int, default=1200, help="skip teacher+distill if less than this per stage remains")
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--teacher-batch", type=int, default=16)
    ap.add_argument("--workers", type=int, default=max(2, (os.cpu_count() or 4) - 2))
    ap.add_argument("--evals", type=int, default=8, help="validation checks per stage")
    ap.add_argument("--val-cap", type=int, default=1500)
    ap.add_argument("--kd-weight", type=float, default=1.2)
    ap.add_argument("--kd-temp", type=float, default=2.0)
    ap.add_argument("--limit", type=int, default=0, help="test only: use at most this many images")
    ap.add_argument("--init", default=None, help="start the mvp from these weights instead of COCO (half learning rate)")
    ap.add_argument("--mvp-only", action="store_true", help="stop after the mvp stage")
    args = ap.parse_args()
    args.device = "cuda" if torch.cuda.is_available() else "cpu"
    sys.path.insert(0, args.yolox)
    random.seed(SEED)
    np.random.seed(SEED)
    torch.manual_seed(SEED)
    os.makedirs(args.out, exist_ok=True)

    extra_dirs = [d for d in args.extra_pothole_dirs.split(",") if d.strip()]
    items = collect(args.data, extra_dirs)
    if args.limit:
        random.Random(SEED).shuffle(items)
        items = items[: args.limit]
    log(f"collected {len(items)} labelled images (pos {sum(i['kind'] == 'pos' for i in items)}, "
        f"hard neg {sum(i['kind'] == 'hard' for i in items)}, neg {sum(i['kind'] == 'neg' for i in items)})")
    items = build_cache(items, args.cache, args.workers, args.imgsz)
    data = select(items, random.Random(SEED))
    stats = {s: {"images": len(v), "pothole_boxes": sum(sum(b[4] == 0 for b in i["boxes"]) for i in v),
                 "rough_boxes": sum(sum(b[4] == 1 for b in i["boxes"]) for i in v),
                 "hard_negatives": sum(i["kind"] == "hard" for i in v)} for s, v in data.items()}
    stats["split"] = f"blocks of {BLOCK} consecutive frames per country, crc32 hash, 80/10/10 within United_States/Norway/Japan/Czech (India, China_MotorBike, public sets train only); China_Drone skipped"
    log("split", json.dumps(stats))
    for s_ in ("train", "val", "test"):
        assert stats[s_]["pothole_boxes"] > 0, f"no potholes in {s_} split; check --data"
    shares = [float(x) for x in args.split.split(",")]
    t_start = time.time()
    train_budget = args.budget

    def done(stage):
        return os.path.exists(os.path.join(args.out, stage, "DONE"))

    def mark(stage, info):
        with open(os.path.join(args.out, stage, "DONE"), "w") as f:
            json.dump(info, f)

    # 1. MVP
    mvp_dir = os.path.join(args.out, "mvp")
    if not done("mvp"):
        m = build("yolox_nano", args.ckpts, init_from=args.init)
        m = train_stage("mvp", m, data, args, int(train_budget * shares[0]))
        chosen, info = ship(mvp_dir, m, data, args, "mvp")
        publish(chosen, info, data, args, stats)
        mark("mvp", info)
    mvp_info = json.load(open(os.path.join(mvp_dir, "DONE")))
    if args.mvp_only:
        log("MVP ONLY: done")
        return

    # 2 + 3. teacher then distillation
    remaining = args.budget - (time.time() - t_start)
    t_sec = int(remaining * shares[1] / (shares[1] + shares[2]))
    d_sec = int(remaining - t_sec)
    if not done("distill") and min(t_sec, d_sec) < args.min_stage:
        log(f"SKIP teacher+distill: {remaining:.0f} s left, below {2 * args.min_stage} s; the mvp model ships")
        return
    teacher = None
    if not done("teacher"):
        tb = args.batch
        args.batch = args.teacher_batch
        teacher = train_stage("teacher", build("yolox_m", args.ckpts), data, args, t_sec)
        args.batch = tb
        r = evaluate(Runner(teacher, device=args.device), data["test"], args.imgsz)
        os.makedirs(os.path.join(args.out, "teacher"), exist_ok=True)
        mark("teacher", {"test": r})
        log(f"teacher test pothole AP50 {r['pothole']['ap50']} rough AP50 {r['rough']['ap50']}")
    if not done("distill"):
        if teacher is None:
            teacher = YOLOX("yolox_m", len(CLASSES))
            teacher.load_state_dict(torch.load(os.path.join(args.out, "teacher", "best.pth"), map_location="cpu", weights_only=False)["model"])
        remaining = args.budget - (time.time() - t_start)
        student = build("yolox_nano", args.ckpts, init_from=os.path.join(mvp_dir, "best.pth"))
        student = train_stage("distill", student, data, args, max(60, int(remaining)), teacher=teacher)
        d_dir = os.path.join(args.out, "distill")
        chosen, info = ship(d_dir, student, data, args, "distill")
        better = info["val_fp32"]["pothole"]["ap50"] > mvp_info["val_fp32"]["pothole"]["ap50"]
        log(f"distill val pothole AP50 {info['val_fp32']['pothole']['ap50']} vs mvp {mvp_info['val_fp32']['pothole']['ap50']}: "
            f"{'distill ships' if better else 'mvp stays'}")
        if better:
            publish(chosen, info, data, args, stats)
        mark("distill", info)
    log("ALL STAGES DONE")


if __name__ == "__main__":
    main()
