"""Runs a Supertonic ONNX graph as a trainable PyTorch module, node by node, and writes trained weights back into the
same graph. Supertone publishes inference graphs only; interpreting the graph keeps the architecture exact, so there is
no re-implementation to get wrong and the export is "same file, new initializers".
Self-check against ONNX Runtime: python onnx_torch.py MODEL_DIR"""
import sys
from pathlib import Path

import numpy as np
import onnx
import torch
import torch.nn.functional as F
from onnx import numpy_helper

DT = {1: torch.float32, 6: torch.int32, 7: torch.int64, 9: torch.bool, 10: torch.float16, 11: torch.float64, 2: torch.uint8, 3: torch.int8}


def ints(t):
    return [int(x) for x in (t.tolist() if torch.is_tensor(t) else t)]


def same_dev(a, b):
    if a.device != b.device:
        if a.device.type == "cpu":
            a = a.to(b.device)
        else:
            b = b.to(a.device)
    return a, b


class OnnxModule(torch.nn.Module):
    def __init__(self, path):
        super().__init__()
        self.path = str(path)
        self.model = onnx.load(self.path)
        g = self.model.graph
        self.inputs = [i.name for i in g.input]
        self.outputs = [o.name for o in g.output]
        self.key, self.const, trainable = {}, {}, 0
        for t in g.initializer:
            v = torch.from_numpy(numpy_helper.to_array(t).copy())
            if v.is_floating_point() and v.numel() > 1:
                k = t.name.replace(".", "/")
                self.register_parameter(k, torch.nn.Parameter(v))
                self.key[t.name] = k
                trainable += v.numel()
            else:
                self.const[t.name] = v
        self.nodes = []
        for n in g.node:
            at = {a.name: onnx.helper.get_attribute_value(a) for a in n.attribute}
            if n.op_type == "Constant":
                v = numpy_helper.to_array(at["value"]) if "value" in at else np.array(next(iter(at.values())))
                self.const[n.output[0]] = torch.from_numpy(np.array(v))
                continue
            f = getattr(self, "op_" + n.op_type, None)
            if f is None:
                raise NotImplementedError(n.op_type)
            self.nodes.append((f, list(n.input), list(n.output), at, n.name))
        last = {}
        for i, (_, inp, _, _, _) in enumerate(self.nodes):
            for x in inp:
                last[x] = i
        self.free = [[] for _ in self.nodes]
        for x, i in last.items():
            if x not in self.key and x not in self.const and x not in self.outputs:
                self.free[i].append(x)
        self.override = {}  # name -> function(weight), used by quantization-aware training
        self.taps = None  # name -> tensor, filled when a dict is assigned (calibration)

    def weight(self, name):
        p = getattr(self, self.key[name])
        f = self.override.get(name)
        return f(p) if f else p

    def forward(self, **feeds):
        dev = next(iter(feeds.values())).device
        env = dict(feeds)
        cache = self.__dict__.setdefault("_cdev", {})

        def get(x):
            if x == "":
                return None
            if x in env:
                return env[x]
            if x in self.key:
                return self.weight(x)
            c = self.const[x]
            if c.is_floating_point():
                k = (x, dev)
                if k not in cache:
                    cache[k] = c.to(dev)
                return cache[k]
            return c

        for i, (f, inp, out, at, name) in enumerate(self.nodes):
            args = [get(x) for x in inp]
            if self.taps is not None and at.get("_tap", True) and f.__name__ in ("op_Conv", "op_MatMul", "op_Gemm"):
                self.tap(inp, args)
            r = f(at, *args)
            if len(out) == 1:
                env[out[0]] = r
            else:
                for o, v in zip(out, r):
                    env[o] = v
            for x in self.free[i]:
                env.pop(x, None)
        r = [env[o] for o in self.outputs]
        return r[0] if len(r) == 1 else r

    def tap(self, inp, args):
        fn = self.taps
        fn(inp, args)

    def save(self, path):
        sd = {n: getattr(self, k).detach().float().cpu().numpy() for n, k in self.key.items()}
        m = onnx.ModelProto()
        m.CopyFrom(self.model)
        for t in m.graph.initializer:
            if t.name in sd:
                t.CopyFrom(numpy_helper.from_array(sd[t.name].astype(np.float32), t.name))
        onnx.save(m, str(path))

    # ---- shape and data movement
    def op_Shape(s, at, x):
        return torch.tensor(x.shape[at.get("start", 0): at.get("end")], dtype=torch.int64)

    def op_Gather(s, at, x, i):
        ax = at.get("axis", 0)
        if x.device != i.device:
            i = i.to(x.device)
        i = torch.where(i < 0, i + x.shape[ax], i)
        if x.dim() == 2 and ax == 0 and x.is_floating_point():
            return F.embedding(i, x)
        r = torch.index_select(x, ax, i.reshape(-1))
        return r.reshape(x.shape[:ax] + i.shape + x.shape[ax + 1:])

    def op_Slice(s, at, x, st, en, ax=None, step=None):
        st, en = ints(st), ints(en)
        ax = ints(ax) if ax is not None else list(range(len(st)))
        step = ints(step) if step is not None else [1] * len(st)
        for a, b, d, k in zip(st, en, ax, step):
            n = x.shape[d]
            if k < 0:
                a = min(a + n if a < 0 else a, n - 1)
                b = -1 if b < -n else (b + n if b < 0 else b)
                x = torch.index_select(x, d, torch.arange(a, b, k, device=x.device))
                continue
            a = max(0, min(n, a + n if a < 0 else a))
            b = max(0, min(n, b + n if b < 0 else b))
            x = x.narrow(d, a, max(0, b - a))
            if k != 1:
                x = torch.index_select(x, d, torch.arange(0, x.shape[d], k, device=x.device))
        return x

    def op_Unsqueeze(s, at, x, ax):
        ax = ints(ax)
        r = x.dim() + len(ax)
        for a in sorted(a % r for a in ax):
            x = x.unsqueeze(a)
        return x

    def op_Squeeze(s, at, x, ax=None):
        if ax is None:
            return x.squeeze()
        for a in sorted((a % x.dim() for a in ints(ax)), reverse=True):
            x = x.squeeze(a)
        return x

    def op_Reshape(s, at, x, shp):
        shp = [x.shape[i] if d == 0 and not at.get("allowzero") else d for i, d in enumerate(ints(shp))]
        return x.reshape(shp)

    def op_Transpose(s, at, x):
        return x.permute(at["perm"]) if "perm" in at else x.permute(*range(x.dim() - 1, -1, -1))

    def op_Concat(s, at, *xs):
        dev = next((x.device for x in xs if x.device.type != "cpu"), xs[0].device)
        return torch.cat([x.to(dev) for x in xs], at["axis"])

    def op_Expand(s, at, x, shp):
        return x.expand(torch.broadcast_shapes(tuple(x.shape), tuple(ints(shp))))

    def op_Tile(s, at, x, r):
        return x.repeat(ints(r))

    def op_ConstantOfShape(s, at, shp):
        v = torch.from_numpy(numpy_helper.to_array(at["value"]).copy()) if "value" in at else torch.zeros(1)
        return v.reshape(-1)[0].expand(ints(shp)).clone()

    def op_Cast(s, at, x):
        return x.to(DT[at["to"]])

    def op_Split(s, at, x, sp=None):
        ax = at.get("axis", 0)
        if sp is not None:
            return torch.split(x, ints(sp), ax)
        n = at["num_outputs"]
        return torch.split(x, -(-x.shape[ax] // n), ax)

    def op_Pad(s, at, x, pads, val=None, axes=None):
        p = ints(pads)
        n = len(p) // 2
        ax = ints(axes) if axes is not None else list(range(x.dim()))
        full = [(0, 0)] * x.dim()
        for i, a in enumerate(ax):
            full[a] = (p[i], p[i + n])
        mode = at.get("mode", b"constant").decode()
        flat = [v for pr in reversed(full) for v in pr]
        while len(flat) > 2 and flat[-1] == 0 and flat[-2] == 0:
            flat = flat[:-2]
        if not any(flat):
            return x
        if mode == "constant":
            return F.pad(x, flat, value=float(val) if val is not None else 0.0)
        if mode == "edge":
            if x.dim() == 2:
                return F.pad(x[None], flat, mode="replicate")[0]
            return F.pad(x, flat, mode="replicate")
        return F.pad(x, flat, mode="reflect")

    def op_Where(s, at, c, a, b):
        dev = next((t.device for t in (c, a, b) if t.device.type != "cpu"), c.device)
        return torch.where(c.to(dev), a.to(dev), b.to(dev))

    def op_Equal(s, at, a, b):
        a, b = same_dev(a, b)
        return a == b

    # ---- arithmetic
    def op_Add(s, at, a, b):
        a, b = same_dev(a, b)
        return a + b

    def op_Sub(s, at, a, b):
        a, b = same_dev(a, b)
        return a - b

    def op_Mul(s, at, a, b):
        a, b = same_dev(a, b)
        return a * b

    def op_Div(s, at, a, b):
        a, b = same_dev(a, b)
        return a / b if a.is_floating_point() else torch.div(a, b, rounding_mode="trunc")

    def op_Pow(s, at, a, b):
        a, b = same_dev(a, b)
        return torch.pow(a, b.to(a.dtype)).to(a.dtype)

    def op_Reciprocal(s, at, x):
        return 1.0 / x

    def op_Erf(s, at, x):
        return torch.erf(x)

    def op_Tanh(s, at, x):
        return torch.tanh(x)

    def op_Sin(s, at, x):
        return torch.sin(x)

    def op_Cos(s, at, x):
        return torch.cos(x)

    def op_Exp(s, at, x):
        return torch.exp(x)

    def op_Sqrt(s, at, x):
        return torch.sqrt(x)

    def op_Relu(s, at, x):
        return F.relu(x)

    def op_Softplus(s, at, x):
        return F.softplus(x)

    def op_PRelu(s, at, x, sl):
        return torch.where(x < 0, x * sl, x)

    def op_Clip(s, at, x, lo=None, hi=None):
        return x.clamp(None if lo is None else lo.item(), None if hi is None else hi.item())

    def op_Softmax(s, at, x):
        return torch.softmax(x, at.get("axis", -1))

    def op_ReduceSum(s, at, x, ax=None):
        return x.sum(ints(ax) if ax is not None else list(range(x.dim())), keepdim=bool(at.get("keepdims", 1)))

    # ---- layers
    def op_MatMul(s, at, a, b):
        return torch.matmul(a, b)

    def op_Gemm(s, at, a, b, c=None):
        a = a.transpose(0, 1) if at.get("transA") else a
        b = b.transpose(0, 1) if at.get("transB") else b
        r = at.get("alpha", 1.0) * (a @ b)
        return r if c is None else r + at.get("beta", 1.0) * c

    def op_Conv(s, at, x, w, b=None):
        nd = x.dim() - 2
        p = at.get("pads", [0] * 2 * nd)
        if any(p[i] != p[i + nd] for i in range(nd)):
            x = F.pad(x, [v for i in reversed(range(nd)) for v in (p[i], p[i + nd])])
            p = [0] * 2 * nd
        st, dl, g = at.get("strides", [1] * nd), at.get("dilations", [1] * nd), at.get("group", 1)
        if nd == 1 and w.shape[2] == 1 and g == 1 and st[0] == 1 and not any(p):  # pointwise: a plain matrix product
            r = torch.matmul(x.transpose(1, 2), w[:, :, 0].t())
            return (r + b if b is not None else r).transpose(1, 2)
        return (F.conv1d if nd == 1 else F.conv2d)(x, w, b, st, p[:nd], dl, g)

    def op_LayerNormalization(s, at, x, sc, b=None):
        ax = at.get("axis", -1) % x.dim()
        return F.layer_norm(x, x.shape[ax:], sc, b, at.get("epsilon", 1e-5))

    def op_BatchNormalization(s, at, x, sc, b, mean, var):
        return F.batch_norm(x, mean, var, sc, b, False, eps=at.get("epsilon", 1e-5))

    # ---- packed weights (quantize.py)
    def op_BitwiseAnd(s, at, a, b):
        return torch.bitwise_and(a, b)

    def op_BitShift(s, at, a, b):
        return torch.bitwise_right_shift(a, b)

    # ---- today's INT8 graphs, run in float (scores of the published pack only; never trained)
    def op_DynamicQuantizeLinear(s, at, x):
        lo, hi = x.min().clamp(max=0), x.max().clamp(min=0)
        sc = (hi - lo) / 255
        sc = torch.where(sc == 0, torch.ones_like(sc), sc)
        zp = torch.round(-lo / sc).clamp(0, 255)
        return torch.clamp(torch.round(x / sc) + zp, 0, 255), sc, zp

    def op_DequantizeLinear(s, at, x, sc, zp=None):
        x, sc = same_dev(x, sc)
        shp = [1] * x.dim()
        if sc.dim() == 1 and sc.numel() > 1:
            shp[at.get("axis", 1)] = -1
        return (x.float() - (zp.to(x.device).float().reshape(shp) if zp is not None else 0)) * sc.reshape(shp)

    def op_MatMulInteger(s, at, a, b, az=None, bz=None):
        b = b.to(a.device).float()
        return (a.float() - (0 if az is None else az.to(a.device).float())) @ (b - (0 if bz is None else bz.to(a.device).float()))

    def op_ConvInteger(s, at, x, w, xz=None, wz=None):
        w = w.to(x.device).float()
        return s.op_Conv(at, x.float() - (0 if xz is None else xz.to(x.device).float()), w - (0 if wz is None else wz.to(x.device).float().reshape(-1, *[1] * (w.dim() - 1))))


def check(d):
    import onnxruntime as ort
    rng = np.random.default_rng(0)
    B, T, L = 2, 37, 41
    tm = np.ones((B, 1, T), np.float32); tm[1, :, 30:] = 0
    lm = np.ones((B, 1, L), np.float32); lm[1, :, 33:] = 0
    r = lambda *s: rng.standard_normal(s).astype(np.float32)
    ids = rng.integers(1, 100, (B, T)).astype(np.int64)
    feeds = {
        "duration_predictor": dict(text_ids=ids, style_dp=r(B, 8, 16) * .1, text_mask=tm),
        "text_encoder": dict(text_ids=ids, style_ttl=r(B, 50, 256) * .1, text_mask=tm),
        "vector_estimator": dict(noisy_latent=r(B, 144, L) * lm, text_emb=r(B, 256, T) * tm, style_ttl=r(B, 50, 256) * .1, latent_mask=lm, text_mask=tm,
                                 current_step=np.array([1, 3], np.float32), total_step=np.array([5, 5], np.float32)),
        "vocoder": dict(latent=r(B, 144, L)),
    }
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    for n, f in feeds.items():
        o = ort.InferenceSession(f"{d}/{n}.onnx", providers=["CPUExecutionProvider"]).run(None, f)[0]
        for dv in ("cpu", dev):
            m = OnnxModule(f"{d}/{n}.onnx").to(dv)
            with torch.no_grad():
                y = m(**{k: torch.from_numpy(v).to(dv) for k, v in f.items()}).cpu().numpy()
            print(f"{n:20s} {dv:5s} params {sum(p.numel() for p in m.parameters()) / 1e6:6.2f}M  max|diff| {np.abs(o - y).max():.2e}  rms {np.sqrt((o ** 2).mean()):.3f}", flush=True)


if __name__ == "__main__":
    check(sys.argv[1])
