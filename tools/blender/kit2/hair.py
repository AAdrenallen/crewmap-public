"""
Hair as layered, directional locks: each lock is a tapered ribbon that follows the scalp from its root to its tip with
fine strand grooves, melted together just enough to read as one combed mass. Every style has a clean hairline.
"""
import math

import numpy as np

from head import cranium
from sdf import Ell, Fn, Shape, Sweep, Torus, bake_ao, rot, sculpt, settle, unit, v3

C = v3((0, 0.010, 0.832))  # hair is laid out in directions from here
CR = cranium("mid")
HAT_PLANE = (0.892, 0.30)  # height at y=0 and slope (dz/dy < 0: lower at the back) of the line a hat rests on


def scalp(dirs, lift=0.0):
    """Points above the scalp in directions (x, y, z); lift per point."""
    D = np.asarray(dirs, dtype=np.float64)
    D = D / np.linalg.norm(D, axis=1, keepdims=True)
    return CR.rays(C, D) + D * np.broadcast_to(np.asarray(lift, dtype=np.float64), (len(D),))[:, None]


def sph(phi, th):
    """Direction from azimuth (0 = face, +90 = the character's left) and elevation, degrees."""
    a, e = math.radians(phi), math.radians(th)
    return (math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))


def lock(dirs, lift, w, t, strands=4, depth=0.2, n=None, phase=0.0):
    """Lock over the scalp through directions `dirs`."""
    P = scalp(dirs, lift)
    return Sweep(P, w, t, up=lambda q: q - C, strands=strands, depth=depth, n=n or 4 * (len(P) - 1) + 1, phase=phase)


def free(pts, w, t, up=None, strands=4, depth=0.2, n=None, phase=0.0):
    """Lock through free points."""
    P = np.asarray(pts, dtype=np.float64)
    return Sweep(P, w, t, up=(lambda q: (q - C) * [1, 1, 0.15]) if up is None else up, strands=strands, depth=depth, n=n or 4 * (len(P) - 1) + 1, phase=phase)


def hairline(front=27.0, temple=16.0, burn=-14.0, ear=-8.0, nape=-46.0):
    """Lowest elevation of the hair by |azimuth|, degrees."""
    A = [0, 30, 52, 66, 78, 88, 104, 125, 150, 180]
    E = [front, front + 1, temple + 5, temple - 6, burn, ear, -24, nape + 12, nape + 3, nape]
    return lambda a: np.interp(a, A, E)


def cap(thick, line, k=0.008):
    """Scalp layer of given thickness (number or f(|azimuth|, elevation)) that ends in a rolled edge at the hairline."""
    def f(x, y, z):
        x, y, z = np.broadcast_arrays(x, y, z)
        P = np.stack([x.ravel(), y.ravel(), z.ravel()], 1)
        d = CR.at(P).reshape(x.shape)
        dx, dy, dz = x - C[0], y - C[1], z - C[2]
        r = np.sqrt(dx * dx + dy * dy + dz * dz) + 1e-6
        az = np.degrees(np.arctan2(np.abs(dx), -dy))
        el = np.degrees(np.arcsin(np.clip(dz / r, -1, 1)))
        th = thick(az, el) if callable(thick) else thick
        a, b = d - th, (line(az) - el) * (math.pi / 180) * r
        h = np.maximum(k - np.abs(a - b), 0) / k
        return (np.maximum(a, b) + h * h * k * 0.25).astype(np.float32)

    return Fn(f, (-0.24, -0.24, 0.6), (0.24, 0.26, 1.06))


def short(rnd, hat=False):
    """Side-swept crop: combed over from a part on one side, lifted at the front, tight tapered sides."""
    s = Shape(("add", cap(lambda a, e: 0.007 + 0.010 * np.clip((e - 10) / 40, 0, 1), hairline()), 0))
    # sides and back: short, tight, combed back and down
    for row, (t0, t1, L) in enumerate(((22, -20, 0.008), (46, 4, 0.013))):
        for a in np.arange(58, 303, 17) + 8 * row:
            m = min(a, 360 - a)
            sg = 1 if a < 180 else -1
            low = max(t1, float(hairline()(m)) + 1)
            back = sg * (10 if m < 150 else 0)
            s.add(lock([sph(a, t0 + 14), sph(a + back * 0.5, (t0 + low) / 2 + 4), sph(a + back, low)], [0.004, L, 0.003], [0.017, 0.022, 0.017, 0.005], [0.007, 0.010, 0.007, 0.003], strands=5, depth=0.25, phase=rnd.uniform(0, 6)), 0.006)
    # short side of the part
    for y in np.linspace(-0.62, 0.55, 6):
        s.add(lock([(-0.52, y, 0.80), (-0.80, y * 0.92 + 0.05, 0.46), (-0.95, y * 0.85 + 0.12, 0.10)], [0.012, 0.018, 0.004], [0.020, 0.027, 0.018, 0.006], [0.009, 0.012, 0.008, 0.003], strands=5, depth=0.25, phase=rnd.uniform(0, 6)), 0.006)
    # long side: broad locks from the part over the top, back to front so the front ones lie on top
    n = 9
    for i in range(n):
        t = 1 - i / (n - 1)  # 1 crown .. 0 front
        y = -0.74 + 1.30 * t
        up = 0.030 + 0.020 * (1 - t)
        j = rnd.uniform(-0.04, 0.04)
        s.add(lock([(-0.54, y, 0.80), (-0.22, y - 0.10 * (1 - t), 0.98), (0.20, y - 0.16 * (1 - t) + j, 0.92), (0.60, y - 0.08 + j, 0.62), (0.90, y * 0.8 + 0.10 + j, 0.22 + 0.08 * t)],
                   [0.010, up + j * 0.10, up + 0.004, 0.026 + j * 0.08, 0.010], [0.020, 0.029, 0.033, 0.026, 0.004], [0.010, 0.019, 0.021, 0.015, 0.003], strands=6, depth=0.36, phase=rnd.uniform(0, 6)), 0.003)
    # lifted fringe: three locks sweeping off the forehead
    for dx, dz, w, L in ((0.0, 0.02, 0.026, 0.056), (0.10, -0.06, 0.022, 0.044), (0.26, -0.13, 0.019, 0.032), (0.46, -0.21, 0.014, 0.022)):
        s.add(lock([(-0.50 + dx, -0.80, 0.62 + dz), (-0.18 + dx, -0.92, 0.72 + dz), (0.20 + dx, -0.90, 0.62 + dz), (0.52 + dx * 0.7, -0.74, 0.40 + dz), (0.74 + dx * 0.3, -0.56, 0.20 + dz * 0.5)],
                   [0.010, L, L, 0.028, 0.016], [0.014, w, w * 1.1, w * 0.8, 0.003], [0.009, 0.018, 0.019, 0.013, 0.003], strands=5, depth=0.38, phase=rnd.uniform(0, 6)), 0.0025)
    return s


def long(rnd, hat=False):
    """Long loose waves from a soft off-centre part, framing the face and resting on the chest and back."""
    s = Shape(("add", cap(lambda a, e: 0.010 + 0.012 * np.clip((e - 5) / 40, 0, 1), hairline(front=30, burn=-10)), 0))
    px = -0.16  # part
    s.add(Ell((0, 0.085, 0.70), (0.140, 0.075, 0.20)), 0.03)  # mass behind the neck
    for d in (-1, 1):
        order = np.linspace(180, 26, 13)  # back first, the face-framing locks last
        for i, a in enumerate(order):
            if d < 0 and i == 0:
                continue
            f = (180 - a) / 154  # 0 back .. 1 front
            ph = rnd.uniform(-0.6, 0.6) + i * 0.9
            root = (px + d * 0.02, 0.62 - 1.36 * f, 0.92 - 0.12 * f)
            a = max(a, 62)  # the face stays clear; the fringe covers the temples
            over = scalp([root, sph(d * (a * 0.55 + 28), 58), sph(d * a, 24)], [0.026, 0.024, 0.022])
            ax = math.radians(d * a)
            low = 0.470 + 0.05 * f + rnd.uniform(-0.012, 0.012)
            R0 = 0.176 + 0.010 * (1 - f)
            pts = [*over]
            zs = np.linspace(0.800, low, 6)
            for k, z in enumerate(zs):
                t = k / 5
                r = R0 + 0.013 * math.sin(k * 1.75 + ph) - 0.012 * t + (0.012 if f > 0.6 else 0) * t
                sw = math.radians(8) * math.sin(k * 1.75 + ph + 1.2) * d
                # front locks drift forward over the shoulder, side ones fall behind it
                turn = -math.radians(d * 26) * t * max(0, f - 0.55) + math.radians(d * 34) * t * (0.35 < f <= 0.6)
                b = ax + sw + turn
                pts.append((math.sin(b) * r * (0.98 if f < 0.7 else 0.96), C[1] - math.cos(b) * r * (0.86 + 0.06 * f), z))
            w = 0.034 if f < 0.85 else 0.026
            s.add(free(pts, [0.012, 0.026, w, w * 1.05, w, w * 0.85, 0.005], [0.008, 0.013, 0.015, 0.016, 0.015, 0.012, 0.003], strands=6, depth=0.26, phase=rnd.uniform(0, 6)), 0.005)
    # swept fringe on the heavy side
    for k, (e0, e1, w) in enumerate(((0.86, 0.12, 0.024), (0.80, 0.00, 0.018))):
        s.add(lock([(px - 0.02, -0.62, 0.95), (px + 0.20, -0.86, e0), (0.55, -0.86, 0.42 - 0.05 * k), (0.86, -0.56, e1), (0.97, -0.34 + 0.05 * k, -0.24)], [0.010, 0.034, 0.028, 0.020, 0.012], [0.012, w, w * 1.1, w, 0.005], [0.008, 0.014, 0.014, 0.011, 0.003], strands=5, depth=0.28, phase=k), 0.004)
    s.add(lock([(px + 0.02, -0.62, 0.95), (-0.42, -0.86, 0.72), (-0.72, -0.72, 0.30), (-0.90, -0.46, -0.16)], [0.010, 0.030, 0.022, 0.012], [0.012, 0.022, 0.020, 0.005], [0.008, 0.014, 0.012, 0.003], strands=5, depth=0.28), 0.004)
    # keep the face clear
    s.sub(Ell((0, 0.018, 0.60), (0.062, 0.062, 0.12)), 0.01)
    return s


def curly(rnd, hat=False):
    """Afro-textured curls: springy coils over a rounded volume, lined up crisply at forehead and temples."""
    line = hairline(front=25, temple=14, burn=-12, ear=-4, nape=-40)
    vol = lambda a, e: 0.020 + 0.034 * np.clip((e + 10) / 60, 0, 1)  # noqa: E731
    s = Shape(("add", cap(vol, line, 0.012), 0))
    n = 190
    ga = math.pi * (3 - 5 ** 0.5)
    for i in range(n):
        z = 1 - 2 * (i + 0.5) / n
        a = i * ga
        d = v3((math.sqrt(1 - z * z) * math.cos(a), math.sqrt(1 - z * z) * math.sin(a), z))
        az, el = math.degrees(math.atan2(abs(d[0]), -d[1])), math.degrees(math.asin(z))
        if el < line(az) + 3:
            continue
        L = float(vol(az, el)) - 0.007
        p = scalp([d], [L])[0]
        nrm = unit(d)
        t1 = unit(np.cross(nrm, (0.3, 0.1, 1.0)))
        t2 = np.cross(nrm, t1)
        r0, turns, ph, sg = 0.0225 * rnd.uniform(0.88, 1.12), 1.25, rnd.uniform(0, 6.28), rnd.choice((-1, 1))
        pts, w = [], []
        for k in range(12):
            u = k / 11
            b = ph + sg * u * turns * 2 * math.pi
            r = r0 * (1 - 0.62 * u)
            pts.append(p + (t1 * math.cos(b) + t2 * math.sin(b)) * r + nrm * (0.003 + 0.011 * u))
            w.append(0.0112 * (1 - 0.10 * u))
        s.add(Sweep(pts, w, up=nrm, n=14), 0.002)
    return s


def ponytail(rnd, hat=False):
    """Combed back smooth into a high tail with a wrap, two loose strands at the temples."""
    at = (0, 0.72, 0.62) if not hat else (0, 0.96, -0.10)  # a low tail leaves room for a hat
    base = scalp([at], [0.012])[0]
    line = hairline(front=30, temple=18, burn=-6, ear=-4, nape=-44)
    s = Shape(("add", cap(lambda a, e: 0.013 + 0.004 * np.clip(e / 60, 0, 1), line), 0))
    s.add(Ell(base, (0.036, 0.030, 0.034)), 0.03)

    ax = unit(base - C)
    e1 = unit(np.cross(ax, (1, 0, 0)))
    e2 = np.cross(ax, e1)

    def comb(d, x, y, z):  # strands converge on the tail
        qx, qy, qz = x - C[0], y - C[1], z - C[2]
        u = qx * e1[0] + qy * e1[1] + qz * e1[2]
        v = qx * e2[0] + qy * e2[1] + qz * e2[2]
        h = qx * ax[0] + qy * ax[1] + qz * ax[2]
        a = np.arctan2(v, u)
        rad = np.sqrt(u * u + v * v)
        fade = np.clip((rad - 0.03) / 0.05, 0, 1)
        g = 0.55 * np.cos(a * 26) + 0.45 * np.cos(a * 41 + 1.3 + 4 * h)
        return d + (0.0017 * fade * g).astype(np.float32)

    s.warp(comb)
    for d in (-1, 1):
        s.add(lock([sph(d * 56, 30), sph(d * 68, 12), sph(d * 73, -14), sph(d * 70, -34)], [0.010, 0.018, 0.022, 0.014], [0.006, 0.0085, 0.007, 0.002], [0.004, 0.006, 0.005, 0.002], strands=3), 0.002)
    B = base + ax * 0.018
    for i in range(9):
        a = i * 2 * math.pi / 8
        off = v3((math.cos(a), 0, 0)) * (0 if i == 8 else 1) + v3((0, math.sin(a) * 0.8, 0)) * (0 if i == 8 else 1)
        k = 1 + 0.25 * math.sin(i * 2.1)
        pts = [B + off * 0.010, *[B + v3(p) * [1, 1 if not hat else 0.35, 1 if not hat else 0.72] + off * g for p, g in (((0, 0.045, 0.040 if not hat else -0.02), 0.026), ((0.004, 0.105, 0.005 if not hat else -0.06), 0.042 * k), ((0.010, 0.120, -0.090), 0.046 * k), ((0.0, 0.098, -0.185 + 0.03 * math.sin(i * 1.7)), 0.032), ((0.012, 0.112, -0.270 + 0.05 * math.sin(i * 2.3)), 0.012))]]
        s.add(Sweep(pts, [0.012, 0.022, 0.028, 0.027, 0.018, 0.003], [0.010, 0.017, 0.020, 0.019, 0.013, 0.003], up=(lambda q, o=off: o + v3((0, 0.4, 0.2))), n=20, strands=5, depth=0.25, phase=i), 0.006)
    c = scalp([at], [0.038])[0]
    ring = Shape(("add", Torus(c, 0.0235, (0.0095, 0.0105), rot(-math.atan2(ax[1], ax[2]))), 0))
    ring.warp(lambda d, x, y, z: d + (0.0012 * np.cos(np.arctan2((y - c[1]) * ax[2] - (z - c[2]) * ax[1], x) * 14)).astype(np.float32))
    return s, [(ring, 520)]


STYLES = {"short": (short, 5600), "long": (long, 6800), "curly": (curly, 7600), "ponytail": (ponytail, 5400)}


def hat_cut(s):
    """The same hair pressed under a hat: nothing above the line the hat rests on."""
    z0, k = HAT_PLANE
    w = s.copy()
    n = unit((0, k, 1.0))
    w.ops.append(("fn", lambda d, x, y, z: np.maximum(d, ((z - np.float32(z0)) * n[2] + (y * n[1])).astype(np.float32)), 0))
    return w


def shade(root=0.72, tip=1.06):
    def f(P, N):
        r = np.linalg.norm((P - C) / v3((0.2, 0.2, 0.2)), axis=1)
        k = np.clip(root + (tip - root) * np.clip((r - 0.78) / 0.35, 0, 1), 0, 1)
        streak = 1 + 0.05 * np.sin(P[:, 0] * 160 + P[:, 2] * 40) * np.sin(P[:, 1] * 130)
        return np.clip(np.stack([k * streak] * 3, 1), 0, 1)
    return f


def build_hair(name, M, parent):
    """Free hair (`_H`), the version under a hat (`_W`), a crest with room for the party hat (`_Xparty`) and hair ties."""
    import random

    from styles import MORE
    fn, tris = STYLES.get(name) or MORE[name]
    for tag, hat in (("H", False), ("W", True), *([("Xparty", "party")] if name == "mohawk" else [])):
        s = fn(random.Random(7), hat)
        s, extra = s if isinstance(s, tuple) else (s, [])
        if name not in OVER_EARS:  # hair stays behind and above the ear
            s.both(lambda d: Ell((d * 0.176, 0.016, 0.770), (0.026, 0.036, 0.047)), 0.004, "sub")
        o = sculpt(f"hair_{name}_{tag}", hat_cut(s) if hat is True else s, M["hair"], parent, tris=int(tris * (0.62 if hat is True else 1)), h=0.0021, color=shade(), cavity=0.75, reach=0.005)
        bake_ao([o], rays=32, dist=0.06, strength=0.95, tint=(0.35, 0.3, 0.32))
        settle([o], 0.62)
        for i, (t, n) in enumerate(extra):
            b = sculpt(f"hair_{name}_{tag}_tie{i}", t, M["hair2"], parent, tris=n, h=0.0014)
            bake_ao([b], [o], rays=24, dist=0.04)


# styles that cover the ears
OVER_EARS = {"braids", "long", "wavy", "bob", "lob", "curtainBangs", "shag", "bowl", "dreads", "afro"}

__all__ = ["HAT_PLANE", "STYLES", "build_hair"]
