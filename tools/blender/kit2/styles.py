"""
The rest of the hair styles, built from the parts in hair.py. Each keeps one clear idea that reads in silhouette at map
size. A style is f(rnd, hat): `hat` builds the version worn under a hat (knots and tails move down out of its way).
Extra pieces in the tie colour are returned beside the hair as [(Shape, tris)].
"""
import math

import numpy as np

from hair import C, cap, free, hairline, lock, scalp, sph
from sdf import Cone, Ell, Fn, Shape, Sweep, Torus, rot, smax, ss, unit, v3

F = np.float32
PI = math.pi


def jit(rnd, a):
    return rnd.uniform(-a, a)


def frizz(amp, f, warp=0.0):
    """Woven 3D bumps: tight curl texture without modelling each curl."""
    def g(d, x, y, z):
        q = z + F(warp) * np.sin(x * F(f * 0.31)) if warp else z
        n = np.sin(x * F(f)) * np.cos(y * F(f)) + np.sin(y * F(f)) * np.cos(q * F(f)) + np.sin(q * F(f)) * np.cos(x * F(f))
        return (d - F(amp) * np.abs(n)).astype(F)
    return g


def comb(target, freq=30, amp=0.0017, mask=None):
    """Fine strands converging on a point (tight pulled-back hair)."""
    ax = unit(v3(target) - C)
    e1 = unit(np.cross(ax, (1, 0, 0.01)))
    e2 = np.cross(ax, e1)

    def g(d, x, y, z):
        qx, qy, qz = x - F(C[0]), y - F(C[1]), z - F(C[2])
        u = qx * F(e1[0]) + qy * F(e1[1]) + qz * F(e1[2])
        v = qx * F(e2[0]) + qy * F(e2[1]) + qz * F(e2[2])
        a = np.arctan2(v, u)
        fade = np.clip((np.sqrt(u * u + v * v) - F(0.03)) / F(0.05), 0, 1)
        w = F(amp) * fade * (F(0.55) * np.cos(a * F(freq)) + F(0.45) * np.cos(a * F(freq * 1.6) + F(1.3)))
        return (d + (w if mask is None else w * mask(x, y, z))).astype(F)
    return g


def part_line(s, x0, y0=-0.62, y1=0.45, depth=0.006, w=0.005):
    """A combed parting running back from the forehead."""
    pts = scalp([(x0, y, 0.95 - 0.25 * abs(y)) for y in np.linspace(y0, y1, 7)], 0.016)
    s.sub(Sweep(pts, [w, w, w * 0.4], [depth * 1.6, depth * 1.6, depth * 0.6], up=lambda q: q - C, n=22), 0.006)


def knot(c, r, turns=2.6, axis=(0, 0.2, 1), tube=None, squash=0.8):
    """A bun: hair wound into a spiral, with grooves between the turns."""
    s = Shape(("add", Ell(c, (r * 0.86, r * 0.86, r * 0.7 * squash)), 0))
    ax = unit(axis)
    e1 = unit(np.cross(ax, (0.3, 1, 0.1)))
    e2 = np.cross(ax, e1)
    pts, w = [], []
    n = int(turns * 12)
    for i in range(n + 1):
        t = i / n
        a = t * turns * 2 * PI
        el = -0.55 + 1.85 * t
        q = r * 0.80 * math.cos(min(1.35, max(-0.6, el)))
        pts.append(v3(c) + (e1 * math.cos(a) + e2 * math.sin(a)) * q + ax * r * 0.80 * math.sin(max(-0.6, el)) * squash)
        w.append((tube or r * 0.33) * (1 - 0.45 * t))
    s.add(Sweep(pts, w, up=ax, n=n * 2, strands=3, depth=0.16), r * 0.05)
    return s


def tie(c, axis, r, t=0.0075):
    ax = unit(axis)
    R = rot(-math.atan2(ax[1], math.hypot(ax[0], ax[2]) if False else ax[2]), 0, 0) if abs(ax[0]) < 0.2 else np.stack([unit(np.cross((0, 1, 0), ax)), unit(np.cross(ax, np.cross((0, 1, 0), ax))), ax], 1)
    return Shape(("add", Torus(c, r, (t, t * 1.15), R), 0))


def merge(s, o, k=0.004):
    for op, p, q in o.ops:
        s.ops.append((op, p, max(q, k) if op == "add" else q))
    return s


def sides(s, rnd, top=40, low=None, lift=0.012, w=0.022, start=58, step=17, sweep=8, line=None, k=0.006):
    """Short hair on the sides and back, combed down and slightly back in two rows."""
    line = line or hairline()
    for row, (t0, t1) in enumerate(((top - 18, -20), (top, 2))):
        for a in np.arange(start, 361 - start, step) + step / 2 * row:
            m = min(a, 360 - a)
            sg = 1 if a < 180 else -1
            lo = max(t1 if low is None else low, float(line(m)) + 1)
            if t0 <= lo:
                continue
            bk = sg * (sweep if m < 150 else 0)
            s.add(lock([sph(a, t0 + 12), sph(a + bk * 0.5, (t0 + lo) / 2 + 4), sph(a + bk, lo)], [0.004, lift, 0.003], [w * 0.75, w, w * 0.75, 0.005], [0.007, 0.010, 0.007, 0.003], strands=5, depth=0.28, phase=rnd.uniform(0, 6)), k)
    return s


def shaved(line, t=0.0035):
    """Clippered sides: a thin even layer with a crisp edge."""
    return cap(t, line, 0.0015)


def tail(base, pts, w, t, rnd, n=8, spread=0.018, strands=5, tip=0.003):
    """A bundle of locks from `base` through offsets `pts`."""
    s = Shape()
    for i in range(n):
        a = i * 2 * PI / max(1, n - 1)
        o = v3((math.cos(a), math.sin(a) * 0.8, 0)) * (0 if i == n - 1 else 1)
        P = [v3(base) + o * spread * 0.4]
        for j, p in enumerate(pts):
            q = v3(base) + v3(p) + o * spread * (1.0 + 0.5 * math.sin(i * 2.1 + j)) * (0.35 if j == len(pts) - 1 else 1)
            if j == len(pts) - 1:
                q[2] += jit(rnd, 0.018)
            P.append(q)
        ww = [w * 0.6] + [w] * (len(pts) - 1) + [tip]
        tt = [t * 0.6] + [t] * (len(pts) - 1) + [tip]
        s.add(Sweep(P, ww, tt, up=lambda q, o=o: o + v3((0, 0.4, 0.15)), n=5 * len(P), strands=strands, depth=0.26, phase=i), 0.005)
    return s


def fall(rnd, part=-0.16, length=0.50, front=None, wave=0.012, waves=1.75, w=0.034, blunt=False, turn=0.0, n=13, vol=0.0, clear=62, taper=0.85, mass=True, over=True, root=0.024):
    """
    Hair that hangs: locks from a parting over the crown, down past the ears to `length` (height of the ends; `front`
    for the locks beside the face). blunt = level ends, turn > 0 = ends curl under.
    """
    front = length + 0.05 if front is None else front
    s = Shape(("add", cap(lambda a, e: 0.010 + 0.010 * np.clip((e - 5) / 40, 0, 1), hairline(front=30, burn=-10)), 0))
    if mass:
        zc = (0.86 + length) / 2
        s.add(Ell((0, 0.085, zc), (0.138 + vol, 0.074, max(0.06, (0.90 - length) / 2 * 0.92))), 0.03)
    for d in (-1, 1):
        for i, a in enumerate(np.linspace(180, 26, n)):
            if d < 0 and i == 0:
                continue
            f = (180 - a) / 154
            a = max(a, clear)
            ph = (rnd.uniform(-0.6, 0.6) + i * 0.9) if wave > 0.006 else 0
            low = length + (front - length) * f + (0 if blunt else jit(rnd, 0.014))
            top = [(part + d * 0.02, 0.62 - 1.36 * f, 0.92 - 0.12 * f), sph(d * (a * 0.55 + 28), 58), sph(d * a, 24)]
            pts = [*scalp(top, [root, root, root - 0.002])]
            ax = math.radians(d * a)
            zs = np.linspace(0.800, low, max(4, int((0.80 - low) / 0.045) + 2))
            for j, z in enumerate(zs):
                t = j / (len(zs) - 1)
                s1 = math.sin(j * waves + ph)
                r = 0.177 + vol * math.sin(PI * min(1, t + 0.3)) + 0.010 * (1 - f) + wave * s1 - 0.010 * t - turn * t ** 3
                sw = math.radians(8) * (wave / 0.012) * math.sin(j * waves + ph + 1.2) * d
                go = 0.0
                if length < 0.60:  # past the shoulders: front locks fall before them, the next ones behind
                    go = -math.radians(d * 24) * t * max(0, f - 0.55) + math.radians(d * 34) * t * (0.35 < f <= 0.6)
                b = ax + sw + go
                pts.append((math.sin(b) * r * 0.98, C[1] - math.cos(b) * r * (0.86 + 0.06 * f), z))
            m = len(zs)
            end = w * 0.8 if blunt else 0.005
            s.add(free(pts, [w * 0.35, w * 0.8, w] + [w] * (m - 2) + [w * taper, end], [0.008, 0.013, 0.015] + [0.015] * (m - 2) + [0.013, 0.010 if blunt else 0.003], strands=6, depth=0.26, phase=rnd.uniform(0, 6)), 0.005)
    s.sub(Ell((0, 0.018, 0.60), (0.062, 0.062, 0.12)), 0.01)
    if blunt:  # level hem with a soft edge
        s.ops.append(("fn", lambda d, x, y, z: np.maximum(d, (F(length - 0.004) + (F(front - length)) * np.clip(-y / F(0.12), 0, 1) - z) * F(0.95)).astype(F), 0))
    return s


def fringe(s, rnd, x0, x1, z=0.30, n=6, lift=0.024, w=0.020, sweep=0.10, top=0.95, k=0.0035):
    """Locks falling over the forehead between x0 and x1 (direction units); z = where they end."""
    for x in np.linspace(x0, x1, n):
        dz = jit(rnd, 0.025)
        s.add(lock([(x * 0.55, -0.45, top), (x * 0.85 + sweep * 0.4, -0.86, 0.74), (x + sweep * 0.8, -0.99, 0.50), (x + sweep * 1.2, -0.985, z + dz)], [0.012, lift, lift * 0.9, 0.012], [w * 0.6, w, w * 1.05, 0.004], [0.008, 0.013, 0.013, 0.003], strands=4, depth=0.30, phase=rnd.uniform(0, 6)), k)
    return s


# ------------------------------------------------------------------------------------------------ short


def buzz(rnd, hat):
    s = Shape(("add", cap(0.0065, hairline(front=26, temple=15), 0.002), 0))
    s.warp(frizz(0.0007, 520))
    return s


def fade(rnd, hat):
    """Skin fade: clippered low, growing evenly into dense short texture on top; sharp line-up."""
    line = hairline(front=26, temple=13, burn=-2, ear=6, nape=-22)
    s = Shape(("add", cap(lambda a, e: 0.0050 + 0.021 * ss(2, 58, e), line, 0.003), 0))
    curl = frizz(0.0038, 250)
    s.warp(lambda d, x, y, z: (d + (curl(d, x, y, z) - d) * ss(0.0, 1.0, (z - F(0.835) - F(0.075) * ss(0.02, -0.08, y)) / F(0.075))).astype(F))
    return s


def french_crop(rnd, hat):
    """Short on the sides, a textured top combed forward into a straight, level fringe."""
    line = hairline(front=27, temple=16, burn=-8, ear=0, nape=-34)
    s = Shape(("add", cap(lambda a, e: 0.0050 + 0.012 * ss(22, 46, e), line, 0.003), 0))
    for y in np.linspace(0.60, -0.40, 5):  # flat overlapping layers
        for x in np.linspace(-0.62, 0.62, 6):
            j = jit(rnd, 0.03)
            s.add(lock([(x * 0.9 + j, y + 0.34, 0.92 - 0.2 * abs(x)), (x + j, y, 0.90 - 0.2 * abs(x)), (x * 1.04 + j, y - 0.36, 0.80 - 0.2 * abs(x))], [0.012, 0.021, 0.014], [0.018, 0.026, 0.012], [0.009, 0.011, 0.005], strands=4, depth=0.16, phase=rnd.uniform(0, 6)), 0.007)
    f = Shape()
    for x in np.linspace(-0.66, 0.66, 10):
        f.add(lock([(x * 0.86, -0.50, 0.90), (x * 0.95, -0.86, 0.66), (x, -0.98, 0.42), (x, -1.0, 0.24)], [0.010, 0.019, 0.015, 0.012], [0.024, 0.027, 0.027, 0.026], [0.010, 0.012, 0.010, 0.009], strands=4, depth=0.14, phase=rnd.uniform(0, 6)), 0.007)
    # level cut across the forehead, following its curve
    hem = lambda x: F(0.897) + F(0.35) * x * x  # noqa: E731
    f.ops.append(("fn", lambda d, x, y, z: smax(d, hem(x) - z, 0.004).astype(F), 0))
    return merge(s, Shape(("add", Fn(lambda x, y, z: f_at(f, x, y, z), (-0.21, -0.24, 0.84), (0.21, 0.05, 1.05)), 0)), 0.006)


def f_at(s, x, y, z):
    """A finished shape as one field inside another."""
    x, y, z = np.broadcast_arrays(x, y, z)
    return s.at(np.stack([x.ravel(), y.ravel(), z.ravel()], 1)).reshape(x.shape).astype(F)


def receding(rnd, hat):
    """Neat and short with an M-shaped hairline: temples well back, a point in the middle."""
    A, E = [0, 16, 32, 46, 58, 68, 78, 88, 104, 125, 150, 180], [33, 39, 50, 52, 42, 20, -10, -6, -24, -34, -43, -46]
    s = Shape(("add", cap(lambda a, e: 0.008 + 0.006 * np.clip((e - 10) / 40, 0, 1), lambda a: np.interp(a, A, E), 0.004), 0))
    sides(s, rnd, top=36, lift=0.010, w=0.020, start=70)
    for x in np.linspace(-0.42, 0.42, 7):
        y0 = -0.62 + 0.55 * min(1, abs(x) / 0.25) * 0.75
        s.add(lock([(x, y0, 0.86), (x * 1.05, y0 + 0.40, 0.98), (x * 1.02, 0.55, 0.80), (x * 0.9, 0.86, 0.42)], [0.006, 0.017, 0.016, 0.006], [0.022, 0.028, 0.028, 0.012], [0.007, 0.011, 0.011, 0.004], strands=4, depth=0.15, phase=rnd.uniform(0, 6)), 0.010)
    return s


def slicked(rnd, hat):
    """Combed straight back in one smooth sheet: it rolls up off the forehead and lies down over the crown."""
    s = Shape(("add", cap(lambda a, e: 0.011 + 0.010 * np.clip((e - 10) / 40, 0, 1), hairline(front=30, temple=20)), 0))
    sides(s, rnd, top=30, lift=0.010, w=0.024, sweep=26, k=0.010)
    up = 0.016 if hat else 0.036
    for x in np.linspace(-0.70, 0.70, 11):
        q = 1 - 0.55 * abs(x) ** 1.5
        s.add(lock([(x * 0.94, -0.80, 0.56 - 0.12 * abs(x)), (x * 0.98, -0.70, 0.80 - 0.2 * abs(x)), (x, -0.42, 0.96 - 0.28 * abs(x)), (x * 1.0, 0.10, 1.0 - 0.3 * abs(x)), (x * 0.96, 0.62, 0.72 - 0.3 * abs(x)), (x * 0.82, 0.95, 0.20)], [0.004, up * 0.80 * q, up * q, up * 0.74 * q, 0.020, 0.008], [0.032, 0.034, 0.034, 0.034, 0.030, 0.014], [0.010, 0.016, 0.017, 0.016, 0.014, 0.006], strands=4, depth=0.13, phase=rnd.uniform(0, 6)), 0.013)
    s.warp(comb((0, 0.90, -0.10), 58, 0.0015, lambda x, y, z: ss(-0.17, -0.08, y) * ss(0.86, 0.92, z)))
    return s


def quiff(rnd, hat):
    """Tight sides and one tall roll swept up off the forehead, combed as a single wave."""
    s = Shape(("add", cap(lambda a, e: 0.007 + 0.012 * np.clip((e - 20) / 35, 0, 1), hairline()), 0))
    sides(s, rnd, top=32, lift=0.009, w=0.022, k=0.010)
    h = 0.03 if hat else 0.070
    for x in np.linspace(-0.66, 0.66, 11):
        q = 1 - 0.50 * abs(x / 0.66) ** 2.2
        s.add(lock([(x * 0.98, -0.82, 0.48), (x * 1.04, -0.97, 0.72), (x * 1.0, -0.66, 0.98), (x * 0.94, -0.08, 1.0), (x * 0.9, 0.50, 0.80), (x * 0.8, 0.85, 0.42)], [0.006, h * 0.62 * q, h * q, h * 0.62 * q, 0.022, 0.008], [0.030, 0.034, 0.035, 0.034, 0.028, 0.012], [0.013, 0.021, 0.023, 0.019, 0.013, 0.005], strands=4, depth=0.15, phase=rnd.uniform(0, 6)), 0.012)
    return s


def spiky(rnd, hat):
    """Chunky gelled spikes all round."""
    s = Shape(("add", cap(lambda a, e: 0.009 + 0.010 * np.clip((e - 5) / 40, 0, 1), hairline()), 0))
    sides(s, rnd, top=24, lift=0.010, w=0.020)
    n = 46
    for i in range(n):
        z = 1 - 0.74 * (i + 0.5) / n
        a = i * PI * (3 - 5 ** 0.5)
        r = math.sqrt(1 - z * z)
        d = v3((r * math.cos(a), r * math.sin(a), z))
        if d[1] < -0.55 and z < 0.52:
            continue
        L = (0.022 if hat else 0.078) * (0.8 + 0.35 * rnd.random()) * (0.75 + 0.35 * z)
        lean = unit(d * [1.25, 1.1, 0.7] + v3((0, -0.12, 0.35)))
        b = scalp([d], 0.004)[0]
        s.add(Sweep([b, b + unit(d) * L * 0.45, b + lean * L * 1.05], [0.024, 0.017, 0.002], [0.022, 0.015, 0.002], up=(0.2, 0.3, 1), n=11, strands=4, depth=0.2, phase=i), 0.006)
    return s


def side_part(rnd, hat):
    """A deep low part; long smooth hair carried right over to the other ear."""
    s = Shape(("add", cap(lambda a, e: 0.010 + 0.010 * np.clip((e - 10) / 40, 0, 1), hairline(front=30, temple=18)), 0))
    sides(s, rnd, top=30, lift=0.013, w=0.024)
    for y in np.linspace(-0.55, 0.45, 5):
        s.add(lock([(-0.74, y, 0.60), (-0.90, y * 0.9 + 0.05, 0.32), (-0.97, y * 0.85 + 0.10, 0.02)], [0.010, 0.015, 0.004], [0.020, 0.026, 0.006], [0.009, 0.011, 0.003], strands=5, depth=0.26, phase=rnd.uniform(0, 6)), 0.006)
    up = 0.022 if hat else 0.040
    for i in range(10):
        t = 1 - i / 9
        y = -0.72 + 1.25 * t
        s.add(lock([(-0.74, y, 0.62), (-0.42, y - 0.12 * (1 - t), 0.92), (0.10, y - 0.20 * (1 - t), 1.0), (0.62, y - 0.14 * (1 - t), 0.70), (0.95, y * 0.75 + 0.02, 0.24), (1.0, y * 0.5 + 0.12, -0.12 + 0.05 * t)], [0.006, up * 0.8, up, up * 0.8, 0.026, 0.014], [0.020, 0.031, 0.034, 0.032, 0.026, 0.005], [0.010, 0.017, 0.019, 0.017, 0.013, 0.003], strands=7, depth=0.24, phase=rnd.uniform(0, 6)), 0.005)
    part_line(s, -0.86, -0.5, 0.3)
    return s


def pixie(rnd, hat):
    """Cropped and piecey, a long pointed fringe across one brow."""
    s = Shape(("add", cap(lambda a, e: 0.010 + 0.010 * np.clip((e - 5) / 40, 0, 1), hairline(front=30, burn=-20)), 0))
    for row, (t0, t1) in enumerate(((22, -30), (44, -4), (64, 20))):
        for a in np.arange(50, 311, 19) + 9 * row:
            m = min(a, 360 - a)
            sg = 1 if a < 180 else -1
            lo = max(t1, float(hairline(burn=-24, ear=-16)(m)) - 2) + jit(rnd, 4)
            s.add(lock([sph(a - sg * 5, t0 + 16), sph(a, (t0 + lo) / 2 + 4), sph(a + sg * (4 + jit(rnd, 6)), lo)], [0.010, 0.020, 0.011], [0.016, 0.023, 0.003], [0.009, 0.013, 0.003], strands=4, depth=0.36, phase=rnd.uniform(0, 6)), 0.003)
    for i, (z, e) in enumerate(((0.62, 0.02), (0.72, 0.10), (0.84, 0.16), (0.92, 0.30))):
        s.add(lock([(-0.50 + 0.05 * i, -0.52 + 0.12 * i, 0.90), (-0.14, -0.86 + 0.10 * i, z), (0.34, -0.93 + 0.10 * i, 0.44 + 0.06 * i), (0.72, -0.72 + 0.08 * i, e)], [0.012, 0.034, 0.028, 0.014], [0.014, 0.025, 0.024, 0.003], [0.009, 0.015, 0.014, 0.003], strands=5, depth=0.32, phase=i), 0.0035)
    return s


def bowl(rnd, hat):
    """Mushroom dome with one level, thick hem from brow to nape."""
    def hem(a):
        return np.interp(a, [0, 40, 75, 110, 150, 180], [13, 10, -8, -20, -28, -32])
    s = Shape(("add", cap(lambda a, e: 0.022 + 0.013 * np.exp(-((e - np.interp(a, [0, 75, 180], [20, 0, -18])) / 18.0) ** 2), hem, 0.022), 0))
    s.add(cap(0.007, hairline(front=30, burn=-6, ear=-10, nape=-40), 0.004), 0.0)
    s.warp(comb(C + v3((0, 0.02, 0.16)), 26, 0.0022))
    return s


def undercut(rnd, hat):
    """Clippered under-layer, the long top flopped over to one side."""
    s = Shape(("add", shaved(hairline(front=28, temple=16, burn=-8, ear=0, nape=-40), 0.0045), 0))
    up = 0.022 if hat else 0.044
    for i in range(9):
        t = 1 - i / 8
        y = -0.70 + 1.20 * t
        s.add(lock([(-0.50, y, 0.80), (-0.18, y - 0.10 * (1 - t), 1.0), (0.28, y - 0.18 * (1 - t), 0.92), (0.70, y - 0.14 * (1 - t), 0.56), (0.94, y * 0.8 - 0.06, 0.14 + 0.10 * t)], [0.012, up, up * 1.05, up * 0.85, 0.034], [0.020, 0.030, 0.034, 0.030, 0.004], [0.012, 0.020, 0.021, 0.017, 0.003], strands=6, depth=0.32, phase=rnd.uniform(0, 6)), 0.004)
    return s


def mohawk(rnd, hat):
    s = Shape(("add", shaved(hairline(front=26, temple=16, burn=-8, ear=0, nape=-40), 0.004), 0))
    if hat is True:
        return s
    from extras import PARTY
    ho, ax = PARTY()

    def in_hat(p, room):
        q = p - ho
        t = q @ ax
        return -0.05 < t < 0.23 and np.linalg.norm(q - t * ax) < 0.089 * (1 - max(t, 0) / 0.215) + room
    n = 13
    for i in range(n):
        t = i / (n - 1)
        el = 34 + 178 * t  # over the top from the forehead to the nape
        d = v3((0, -math.cos(math.radians(el)), math.sin(math.radians(el))))
        b = scalp([d], 0.0)[0]
        L = 0.120 * (0.72 + 0.5 * math.sin(PI * min(1, t * 1.25 + 0.1)))
        back = unit(d + v3((0, 0.45, 0.25)))
        if hat == "party":  # the hat sits in the crest: spikes under it go, those before it stand up
            if in_hat(b, 0.004):
                continue
            if b[1] < ho[1]:
                back, L = unit(d + v3((0, -0.35, 0.1))), L * 0.8
        for sx in (-1, 0, 1):
            q = b + v3((sx * 0.014, 0, 0))
            s.add(Sweep([q, q + d * L * 0.5 + v3((sx * 0.003, 0, 0)), q + d * L * 0.62 + back * L * 0.5 * (1 - 0.12 * abs(sx)) + v3((sx * 0.004, 0, 0))], [0.014, 0.015, 0.003], [0.026, 0.027, 0.004], up=(0, 1, 0.01), n=13, strands=3, depth=0.2, phase=i + sx), 0.004)
    return s


# ------------------------------------------------------------------------------------------------ textured


def afro(rnd, hat):
    """A big round halo of tight coils."""
    def vol(a, e):
        return 0.030 + 0.062 * np.clip((e + 28) / 62, 0, 1)
    s = Shape(("add", cap(vol, hairline(front=25, temple=14, burn=-18, ear=-22, nape=-46), 0.034), 0))
    s.warp(frizz(0.0078, 165, 0.012))
    s.warp(frizz(0.0026, 400))
    return s


def dreads(rnd, hat):
    """Thick knobbly locs to the shoulders, two of them in front."""
    s = Shape(("add", cap(0.011, hairline(front=29), 0.006), 0))
    for row, (el, n, lo) in enumerate(((72, 7, 0.575), (48, 13, 0.545), (22, 15, 0.525))):
        for i in range(n):
            a = 46 + (314 - 46) * (i + 0.5 * (row % 2)) / (n - 1 + 0.5 * (row % 2))
            m = min(a, 360 - a)
            sd = 1 if a < 180 else -1
            az = math.radians(max(m, 66 + row * 3) * sd)
            z1 = lo + jit(rnd, 0.022) + (0.05 if m < 80 else 0)
            r = 0.186 + 0.012 * (2 - row) + jit(rnd, 0.004)
            p0, p1 = scalp([sph(a, el), sph((m * 0.8 + 18) * sd, max(14, el - 32))], [0.004, 0.020])
            pts = [p0, p1, *[(math.sin(az) * (r - 0.012 * t), C[1] - math.cos(az) * (r - 0.012 * t) * 0.9, 0.80 + (z1 - 0.80) * t) for t in (0, 0.35, 0.7, 1)]]
            P = np.array(pts)
            k = 26
            w = [0.0135 * (1 + 0.13 * math.sin(j * 1.9 + i)) * (0.75 if j > k - 3 else 1) for j in range(k)]
            s.add(Sweep(P, w, up=(0, 0.3, 1), n=k), 0.0022)
    return s


def cornrows(rnd, hat):
    """Snug base with raised braided rows running front to back, short ends at the nape."""
    s = Shape(("add", cap(0.0062, hairline(front=29, temple=18, burn=-4, nape=-42), 0.003), 0))
    for x in np.linspace(-0.80, 0.80, 9):
        q = abs(x)
        path = [(x, -0.80 + 0.35 * q, 0.58 - 0.15 * q), (x * 1.02, -0.42, 0.92 - 0.45 * q), (x * 1.0, 0.18, 0.98 - 0.45 * q), (x * 0.86, 0.72, 0.62 - 0.35 * q), (x * 0.62, 0.92, 0.08 - 0.1 * q), (x * 0.46, 0.84, -0.42)]
        from sdf import catmull
        P = scalp(catmull(path, 58), 0.0072)
        for i, p in enumerate(P):  # braid: lobes leaning left and right in turn
            tg = unit(P[min(i + 1, 57)] - P[max(i - 1, 0)])
            nm = unit(p - C)
            sd = np.cross(tg, nm) * (1 if i % 2 else -1)
            g = min(1.0, 0.30 + i * 0.055)  # rows start flat at the hairline
            p = p - nm * (1 - g) * 0.009
            s.add(Sweep([p - tg * 0.0065 + sd * 0.0056, p + tg * 0.0065 - sd * 0.0016], [0.0086 * g, 0.0062 * g], [0.0056 * g, 0.0044 * g], up=nm, n=4), 0.0022)
        e = P[-1]
        s.add(Sweep([e, e + v3((0, 0.008, -0.018)), e + v3((0, 0.004, -0.034))], [0.0080, 0.0076, 0.0050], up=(0, 1, 0), n=8), 0.002)
    return s


# ------------------------------------------------------------------------------------------------ hanging


def bob(rnd, hat):
    """Blunt chin-length bowl with a side part, the hem turned under."""
    s = fall(rnd, part=-0.30, length=0.672, front=0.668, wave=0.0, w=0.036, blunt=True, turn=0.020, vol=0.014)
    s.add(lock([(-0.34, -0.60, 0.95), (0.02, -0.86, 0.82), (0.48, -0.86, 0.46), (0.86, -0.56, 0.12)], [0.012, 0.034, 0.028, 0.020], [0.014, 0.028, 0.030, 0.020], [0.009, 0.015, 0.014, 0.008], strands=6, depth=0.24), 0.005)
    part_line(s, -0.34)
    return s


def lob(rnd, hat):
    """Long bob: straight blunt hem at the shoulders, side part."""
    s = fall(rnd, part=0.28, length=0.588, front=0.578, wave=0.0, w=0.034, blunt=True, turn=0.004, vol=0.006)
    s.add(lock([(0.32, -0.60, 0.95), (-0.04, -0.86, 0.82), (-0.50, -0.84, 0.44), (-0.88, -0.52, 0.06)], [0.012, 0.032, 0.026, 0.018], [0.014, 0.026, 0.028, 0.018], [0.009, 0.014, 0.013, 0.007], strands=6, depth=0.24), 0.005)
    part_line(s, 0.32)
    return s


def wavy(rnd, hat):
    """Shoulder length with deep S-waves and a side part."""
    s = fall(rnd, part=-0.28, length=0.575, wave=0.021, waves=2.15, w=0.036, vol=0.020, n=11)
    s.add(lock([(-0.32, -0.60, 0.95), (0.04, -0.88, 0.86), (0.50, -0.88, 0.50), (0.90, -0.52, 0.22), (0.98, -0.34, -0.20)], [0.012, 0.044, 0.030, 0.036, 0.018], [0.014, 0.028, 0.030, 0.026, 0.006], [0.009, 0.017, 0.016, 0.014, 0.004], strands=5, depth=0.3), 0.004)
    part_line(s, -0.32)
    return s


def curtain_bangs(rnd, hat):
    """Long and nearly straight; a centre-parted fringe sweeping out to the cheekbones."""
    s = fall(rnd, part=0.0, length=0.480, wave=0.005, waves=1.2, w=0.033)
    for d in (-1, 1):
        for i, (e0, x1, z1) in enumerate(((0.70, 0.80, -0.20), (0.80, 0.86, -0.02), (0.90, 0.90, 0.14))):
            s.add(lock([(d * 0.03, -0.55 + 0.05 * i, 0.95), (d * (0.16 + 0.03 * i), -0.92 + 0.06 * i, e0), (d * 0.46, -0.95 + 0.06 * i, 0.38 + 0.05 * i), (d * x1, -0.66, z1)], [0.014, 0.036, 0.024, 0.026], [0.012, 0.024, 0.025, 0.004], [0.009, 0.015, 0.014, 0.003], strands=5, depth=0.30, phase=i * d), 0.0035)
    part_line(s, 0.0)
    return s


def shag(rnd, hat):
    """Layered and choppy: feathered fringe, piecey ends flicking out at jaw and neck."""
    s = fall(rnd, part=0.0, length=0.590, wave=0.010, waves=2.4, w=0.026, vol=0.012, n=15, taper=0.6)
    for row, (el, z1, r) in enumerate(((54, 0.755, 0.206), (34, 0.690, 0.210))):
        for a in np.arange(56, 305, 21) + 10 * row:
            m = min(a, 360 - a)
            sd = 1 if a < 180 else -1
            az = math.radians(max(m, 64) * sd)
            p0, p1 = scalp([sph(a, el + 14), sph(a, el - 12)], [0.026, 0.032])
            z = z1 + jit(rnd, 0.018)
            s.add(free([p0, p1, (math.sin(az) * r * 0.97, C[1] - math.cos(az) * r * 0.90, z + 0.04), (math.sin(az) * (r + 0.026), C[1] - math.cos(az) * (r + 0.026) * 0.92, z)], [0.014, 0.024, 0.020, 0.003], [0.009, 0.014, 0.011, 0.003], strands=4, depth=0.34, phase=rnd.uniform(0, 6)), 0.003)
    # feathered fringe: parted in the middle, each lock its own length, the outer ones running into the sides
    for lift, xs, w, z0 in ((0.018, np.linspace(-0.72, 0.72, 10), 0.021, 0.15), (0.029, (-0.62, -0.42, -0.21, 0.16, 0.37, 0.58), 0.018, 0.25)):
        for i, x in enumerate(xs):
            sd, m = (1 if x > 0 else -1), abs(x)
            z = z0 - 0.42 * m ** 2 + 0.05 * (-1) ** i + jit(rnd, 0.03)
            s.add(lock([(x * 0.35, -0.42, 0.95), (x * 0.72, -0.84, 0.74), (x * 1.02 + sd * 0.02, -0.98 + 0.25 * m ** 2, 0.46), (x * 1.16 + sd * 0.06, -0.97 + 0.42 * m ** 2, z)], [0.012, lift, lift * 0.95, 0.013], [w * 0.6, w, w * 0.86, 0.0025], [0.008, 0.012, 0.011, 0.0025], strands=4, depth=0.32, phase=rnd.uniform(0, 6)), 0.0025)
    return s


def mullet(rnd, hat):
    """Short fringed top, tight sides and a long flicky tail at the nape."""
    s = Shape(("add", cap(lambda a, e: 0.008 + 0.012 * np.clip((e - 10) / 40, 0, 1), hairline()), 0))
    sides(s, rnd, top=30, lift=0.009, w=0.020)
    for y in np.linspace(0.50, -0.30, 4):
        for x in np.linspace(-0.55, 0.55, 5):
            j = jit(rnd, 0.06)
            s.add(lock([(x * 0.9, y + 0.30, 0.95), (x + j, y, 0.96 - 0.2 * abs(x)), (x * 1.1 + j, y - 0.36, 0.84 - 0.2 * abs(x))], [0.014, 0.034, 0.024], [0.016, 0.023, 0.004], [0.010, 0.015, 0.003], strands=4, depth=0.34, phase=rnd.uniform(0, 6)), 0.0035)
    fringe(s, rnd, -0.50, 0.50, 0.34, 6, 0.024, 0.020, 0.08)
    for i, a in enumerate(np.linspace(122, 238, 9)):
        az = math.radians(a)
        L = 0.565 + jit(rnd, 0.014) + 0.03 * abs(a - 180) / 58
        p0, p1 = scalp([sph(a, 26), sph(a, -8)], [0.012, 0.022])
        q = lambda r, z: (math.sin(az) * r, C[1] - math.cos(az) * r * 0.86, z)  # noqa: E731,B023
        s.add(free([p0, p1, q(0.150, 0.70), q(0.142, 0.625), q(0.178, L)], [0.018, 0.028, 0.027, 0.024, 0.003], [0.009, 0.014, 0.015, 0.013, 0.003], strands=5, depth=0.32, phase=i), 0.004)
    return s


# ------------------------------------------------------------------------------------------------ tied up


def pulled(target, line=None, thick=0.013):
    """Combed tight towards a point."""
    s = Shape(("add", cap(lambda a, e: thick + 0.004 * np.clip(e / 60, 0, 1), line or hairline(front=30, temple=18, burn=-6, ear=-4, nape=-44)), 0))
    s.warp(comb(target))
    return s


def wisps(s, d, end=-34, w=0.0075):
    s.add(lock([sph(d * 56, 30), sph(d * 68, 12), sph(d * 73, -14), sph(d * 70, end)], [0.010, 0.018, 0.022, 0.014], [0.006, w, w * 0.85, 0.002], [0.004, 0.006, 0.005, 0.002], strands=3), 0.002)


def bun(rnd, hat):
    d = (0, 0.46, 0.88) if not hat else (0, 0.95, -0.12)
    c = scalp([d], [0.045])[0]
    s = pulled(c)
    merge(s, knot(c + v3((0, 0.006, 0.004)), 0.068 if not hat else 0.050, 2.7, axis=v3(d) + v3((0, 0, 0.25))))
    return s, [(tie(scalp([d], [0.014])[0], d, 0.036, 0.006), 360)]


def space_buns(rnd, hat):
    s = Shape(("add", cap(0.014, hairline(front=30, temple=18, burn=-6, ear=-4, nape=-44)), 0))
    ties = []
    for d in (-1, 1):
        dr = (d * 0.62, 0.10, 0.80) if not hat else (d * 0.80, 0.62, -0.10)
        c = scalp([dr], [0.040])[0]
        m = (lambda x, y, z, d=d: ss(-0.01, 0.01, x * F(d)))
        s.warp(comb(c, 26, 0.0018, m))
        merge(s, knot(c, 0.058 if not hat else 0.046, 2.5, axis=dr))
        ties.append((tie(scalp([dr], [0.012])[0], dr, 0.032, 0.006), 320))
    part_line(s, 0.0, -0.66, 0.80, 0.008, 0.004)
    return s, ties


def top_knot(rnd, hat):
    d = (0, 0.52, 0.86) if not hat else (0, 0.95, 0.0)
    c = scalp([d], [0.030])[0]
    s = pulled(c)
    merge(s, knot(c, 0.040, 2.0, axis=d))
    for i in range(7):  # splayed tuft
        a = i * 2 * PI / 7
        o = v3((math.cos(a), math.sin(a) * 0.8, 0))
        up = unit(v3(d) + v3((0, 0.05, 0.25)))
        s.add(Sweep([c + up * 0.018, c + up * 0.046 + o * 0.018, c + up * (0.062 + jit(rnd, 0.008)) + o * 0.044], [0.013, 0.012, 0.002], [0.009, 0.008, 0.002], up=up, n=10, strands=3, depth=0.25), 0.003)
    return s, [(tie(scalp([d], [0.013])[0], d, 0.027, 0.006), 320)]


def messy_bun(rnd, hat):
    """A lumpy pulled-up mass with a lopsided double knot, loops sticking out, long face-framing strands."""
    d = v3((0.14, 0.72, 0.68)) if not hat else v3((0.10, 0.95, -0.10))
    c = scalp([d], [0.048])[0]
    s = pulled(c, thick=0.018)
    s.warp(frizz(0.0022, 95))
    merge(s, knot(c, 0.058, 2.1, axis=d))
    if not hat:
        merge(s, knot(c + v3((-0.050, 0.012, 0.018)), 0.040, 1.8, axis=(-0.6, 0.4, 0.8)))
    for i in range(5):
        a = i * 1.25 + 0.3
        o = v3((math.cos(a), math.sin(a) * 0.7, 0.55 + 0.4 * math.sin(i * 2.0)))
        e = v3((-o[1], o[0], 0.2)) * 0.026
        s.add(Sweep([c + o * 0.040, c + o * 0.074 + e, c + o * 0.072 - e, c + o * 0.038 - e * 0.4], [0.0100, 0.0105, 0.0100, 0.0085], [0.0070, 0.0070, 0.0070, 0.006], up=o, n=16, strands=3), 0.002)
    for dd in (-1, 1):
        s.add(free([*scalp([sph(dd * 40, 40), sph(dd * 58, 18)], [0.016, 0.026]), (dd * 0.168, -0.080, 0.770), (dd * 0.160, -0.092, 0.690), (dd * 0.166, -0.076, 0.625)], [0.010, 0.013, 0.012, 0.010, 0.002], [0.006, 0.008, 0.008, 0.007, 0.002], strands=3, depth=0.3), 0.002)
    return s, [(tie(scalp([d], [0.020])[0], d, 0.034, 0.0065), 340)]


def pigtails(rnd, hat):
    """Centre part, two bouncy tails tied at ear height."""
    s = Shape(("add", cap(0.014, hairline(front=30, temple=18, burn=-6, ear=-4, nape=-44)), 0))
    ties = []
    for d in (-1, 1):
        dr = (d * 0.90, 0.36, -0.02)
        b = scalp([dr], [0.016])[0]
        s.warp(comb(b, 26, 0.0018, lambda x, y, z, d=d: ss(-0.01, 0.01, x * F(d))))
        s.add(Ell(b, (0.030, 0.030, 0.030)), 0.02)
        merge(s, tail(b + v3((d * 0.012, 0, 0)), [(d * 0.040, 0.012, 0.004), (d * 0.066, 0.012, -0.070), (d * 0.050, -0.004, -0.150), (d * 0.066, -0.014, -0.205)], 0.024, 0.018, rnd, 8, 0.026))
        ties.append((tie(b + v3((d * 0.016, 0.004, 0)), (d, 0.4, 0), 0.0235, 0.0075), 380))
    part_line(s, 0.0, -0.66, 0.90, 0.008, 0.004)
    return s, ties


def braids(rnd, hat):
    """Centre part, two thick plaits in front of the shoulders with banded ends."""
    s = Shape(("add", cap(0.015, hairline(front=30, temple=18, burn=-8, ear=-6, nape=-44)), 0))
    ties = []
    from sdf import catmull
    for d in (-1, 1):
        b = scalp([(d * 0.94, 0.16, -0.22)], [0.012])[0]
        s.warp(comb(b, 24, 0.0018, lambda x, y, z, d=d: ss(-0.01, 0.01, x * F(d))))
        P = catmull([b, (d * 0.172, -0.020, 0.690), (d * 0.150, -0.078, 0.610), (d * 0.128, -0.112, 0.530), (d * 0.118, -0.118, 0.465)], 20)
        for i, p in enumerate(P):
            tg = unit(P[min(i + 1, 19)] - P[max(i - 1, 0)])
            nm = unit(v3((d * 0.5, -1, 0.1)))
            sd = unit(np.cross(tg, nm)) * (1 if i % 2 else -1)
            k = 1.28 - 0.26 * i / 19
            s.add(Sweep([p - tg * 0.013 + sd * 0.016 * k, p + sd * 0.005, p + tg * 0.013 - sd * 0.004], [0.0150 * k, 0.0165 * k, 0.010 * k], [0.0135 * k, 0.0145 * k, 0.009 * k], up=nm, n=9, strands=4, depth=0.22, phase=i), 0.0015)
        e = P[-1]
        ties.append((tie(e - v3((0, 0, 0.004)), (0, 0.05, 1), 0.0125, 0.0070), 300))
        for i in range(5):
            o = v3((math.cos(i * 1.26), math.sin(i * 1.26), 0)) * 0.010
            s.add(Sweep([e - v3((0, 0, 0.004)), e + o * 0.8 - v3((0, 0, 0.026)), e + o * 0.7 - v3((0, 0, 0.050 + jit(rnd, 0.006)))], [0.008, 0.0095, 0.002], up=(0, -1, 0), n=9, strands=3), 0.002)
    part_line(s, 0.0, -0.66, 0.90, 0.008, 0.004)
    return s, ties


MORE = {
    "buzz": (buzz, 2600), "fade": (fade, 5200), "frenchCrop": (french_crop, 5200), "receding": (receding, 4600),
    "slicked": (slicked, 4800), "quiff": (quiff, 5000), "spiky": (spiky, 5200), "sidePart": (side_part, 5200),
    "pixie": (pixie, 5600), "bowl": (bowl, 3600), "undercut": (undercut, 4400), "mohawk": (mohawk, 5200),
    "afro": (afro, 9000), "dreads": (dreads, 9000), "cornrows": (cornrows, 11000),
    "bob": (bob, 5400), "lob": (lob, 5400), "wavy": (wavy, 6800), "curtainBangs": (curtain_bangs, 6600), "shag": (shag, 7600), "mullet": (mullet, 6200),
    "bun": (bun, 5600), "spaceBuns": (space_buns, 6200), "topKnot": (top_knot, 5000), "messyBun": (messy_bun, 7200),
    "pigtails": (pigtails, 6400), "braids": (braids, 7600),
}
