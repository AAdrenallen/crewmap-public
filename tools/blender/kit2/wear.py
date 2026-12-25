"""Clothes, shoes, hats and glasses. Cloth is the body's own shape grown outwards, then tailored: hems, folds, seams."""
import math

import numpy as np

from body import ELBOW, KNEE, WRIST, arm, arm_pts, leg_pts, leg_r, torso
from head import EZ
from sdf import Box, Cone, Ell, Fn, Prism, Shape, Sweep, Torus, bake_ao, box_zone, catmull, link, mesh_from, rot, sculpt, set_colors, set_normals, settle, smax, smin, ss, v3

F = np.float32


def gau(x, w):
    return np.exp(-(x / w) ** 2)


def plane(z0, up=True):
    """Half space above (or below) z0 as a huge box."""
    return Box((0, 0, z0 + (1 if up else -1)), (2, 2, 1))


def fold(s, pts, w, t, k=0.02, up=(0, -1, 0)):
    """A soft pulled fold lying on the cloth."""
    s.add(Sweep(pts, [w * 0.35, w, w * 0.3], [t * 0.35, t, t * 0.3], up=up, n=12), k)


def on_front(s, pts, out=0.0):
    return [(x, s.front(x, z) - out, z) for x, z in pts]


def cloth_paint(P, N, lo=0.92):
    """Barely uneven dye: keeps large areas from looking like plastic."""
    k = lo + (1 - lo) * (0.5 + 0.5 * np.sin(P[:, 0] * 61 + 1.7 * np.sin(P[:, 2] * 47)) * np.sin(P[:, 2] * 53 + P[:, 1] * 40))
    return np.stack([k, k, k], 1)


# ------------------------------------------------------------------------------------------------ tops


def rib_band(name, field, axis, z0, z1, ribs, material, parent, depth=0.0016, grow=0.0):
    """Knit band (hem, cuff) wrapped round `field` between two heights, with real ribs and a rolled edge. Built as a
    regular strip: a decimated sculpt frays at this size."""
    n = ribs * 4
    rows = [(z1 + 0.003, -0.0045, 0.3), (z1 - 0.004, 0.0004, 1), (z0 + 0.0022, 0.0, 1), (z0, -0.0070, 0.3)]
    A = [2 * math.pi * i / n for i in range(n)]
    P, C, faces = [], [], []
    for z, inset, amp in rows:
        o = axis(min(max(z, z0 + 0.002), z1))
        R = np.linalg.norm(field.rays(o, [(math.cos(a), math.sin(a), 0) for a in A], 0.2, 500) - o, axis=1)
        for i, a in enumerate(A):
            w = 0.5 + 0.5 * math.cos(2 * math.pi * i / 4)
            r = R[i] + grow + inset - depth * (1 - w) * amp
            P.append((o[0] + r * math.cos(a), o[1] + r * math.sin(a), z))
            C.append([1 - 0.42 * (1 - w) * amp] * 3)
    for j in range(len(rows) - 1):
        for i in range(n):
            p, q = j * n + i, j * n + (i + 1) % n
            faces += [(p, p + n, q + n), (p, q + n, q)]
    me = mesh_from(name, P, faces, material)
    for f in me.polygons:
        f.use_smooth = True
    set_colors(me, C)
    return link(name, me, parent)


def hoodie(bn, M, piv):
    pre = f"top_hoodie_B{bn}"
    s = torso(bn)
    # roomy fleece that blouses over the ribbed hem
    s.warp(lambda d, x, y, z: (d - (F(0.0135) + F(0.0085) * gau(z - 0.415, 0.032) + F(0.003) * gau(z - 0.50, 0.05))).astype(F))
    s.cut(plane(0.376), 0.012)
    s.sub(Cone((0, 0.016, 0.585), (0, 0.016, 0.66), 0.050, 0.058), 0.008)
    for d in (-1, 1):  # folds: armpit to waist, and at the blouse
        fold(s, on_front(s, [(d * 0.092, 0.520), (d * 0.066, 0.478), (d * 0.048, 0.452)], 0.001), 0.013, 0.0055)
        fold(s, on_front(s, [(d * 0.100, 0.470), (d * 0.080, 0.436), (d * 0.070, 0.412)], 0.001), 0.012, 0.0055)
        fold(s, [(d * 0.090, 0.055, 0.515), (d * 0.055, 0.082, 0.470), (d * 0.02, 0.085, 0.445)], 0.013, 0.006, up=(0, 1, 0))
    # kangaroo pocket: a raised panel with slanted hand openings
    pocket = Prism([(-0.062, 0.386), (0.062, 0.386), (0.064, 0.408), (0.041, 0.452), (-0.041, 0.452), (-0.064, 0.408)], "y", -1, 1)

    def tailor(d, x, y, z):
        q = pocket.d2(x, z)
        front = y < 0
        d = d - np.where(front, F(0.0055) * ss(0.0012, -0.0016, q), 0)
        d = d + np.where(front, F(0.0013) * gau(q + 0.0055, 0.0011), 0)
        return d.astype(F)

    s.warp(tailor)
    body = sculpt(f"{pre}_body", s, M["top"], piv["root"], tris=2000, h=0.0021, zones=[(box_zone((-0.075, -0.3, 0.383), (0.075, -0.03, 0.459)), 700)], color=cloth_paint, cavity=0.5)
    hem = rib_band(f"{pre}_hem", torso(bn), lambda z: v3((0, 0.004, z)), 0.350, 0.383, 28, M["top"], piv["root"], grow=0.0215)
    # hood: a thick soft roll that opens at the throat and hangs behind the neck
    h = Shape()
    ring = [(0.0, -0.066, 0.566), (0.040, -0.052, 0.577), (0.066, -0.012, 0.596), (0.066, 0.038, 0.612), (0.040, 0.078, 0.617), (0.0, 0.090, 0.617)]
    pts = ring + [(-x, y, z) for x, y, z in ring[-2:0:-1]] + [ring[0]]
    rr = [0.0125, 0.016, 0.020, 0.023, 0.025, 0.026, 0.025, 0.023, 0.020, 0.016, 0.0125]
    h.add(Sweep(pts, rr, [r * 0.86 for r in rr], up=(0, 0, 1), n=56))
    h.add(Ell((0, 0.086, 0.578), (0.074, 0.036, 0.050)), 0.026)
    h.add(Ell((0, 0.098, 0.540), (0.042, 0.022, 0.030)), 0.03)
    h.sub(Ell((0, 0.066, 0.622), (0.046, 0.024, 0.034)), 0.016)
    h.sub(Cone((0, 0.018, 0.56), (0, 0.018, 0.68), 0.046, 0.055), 0.008)
    fold(h, [(-0.05, 0.118, 0.585), (0, 0.126, 0.556), (0.05, 0.118, 0.585)], 0.007, 0.006, 0.012, up=(0, 1, 0))
    fold(h, [(-0.036, 0.118, 0.560), (0, 0.124, 0.533), (0.036, 0.118, 0.560)], 0.006, 0.005, 0.012, up=(0, 1, 0))
    hood = sculpt(f"{pre}_hood", h, M["top"], piv["root"], tris=1100, h=0.0022, color=cloth_paint, cavity=0.5)
    for d in (-1, 1):
        cord = [(d * 0.021, -0.078, 0.566), (d * 0.027, s.front(d * 0.027, 0.535) - 0.004, 0.535), (d * 0.029, s.front(d * 0.029, 0.495) - 0.0035, 0.495)]
        sculpt(f"{pre}_cord{d}", Shape(("add", Sweep(cord, 0.0036, up=(0, -1, 0), n=16), 0)), M["top2"], piv["root"], tris=170, h=0.0011)
        e = v3(cord[-1])
        sculpt(f"{pre}_aglet{d}", Shape(("add", Cone(e, e - v3((0, 0.0004, 0.013)), 0.0042, 0.0038), 0)), M["metal"], piv["root"], tris=90, h=0.0011)
    sl = [sleeve(pre, bn, d, M["top"], piv) for d in (-1, 1)]
    bake_ao([body, hood, hem, *sum(sl, [])], rays=30, dist=0.07, strength=0.8, tint=(0.42, 0.40, 0.50))


def sleeve(pre, bn, d, material, piv, room=0.0125, rib=True):
    """Long sleeve: soft bunching above the elbow and wrist, a snug cuff."""
    p = arm_pts(bn, d)
    s = Shape(("add", arm(bn, d, room), 0))
    ax = catmull(p, 40)[::-1]

    def tailor(dd, x, y, z):
        zc = np.clip(z, WRIST - 0.05, 0.6)
        cx = np.interp(zc, ax[:, 2], ax[:, 0]).astype(F)
        cy = np.interp(zc, ax[:, 2], ax[:, 1]).astype(F)
        a = np.arctan2(y - cy, (x - cx) * d)
        # rings of fabric that tilt around the arm; strongest in front of the elbow and over the cuff
        ph = z + F(0.007) * np.sin(a + 0.6)
        w = F(0.0028) * gau(z - (ELBOW + 0.004), 0.026) * (F(0.6) + F(0.4) * np.cos(a + 1.5)) + F(0.0030 if rib else 0.0018) * gau(z - 0.392, 0.018)
        dd = dd - w * np.sin(ph * 330) - F(0.0050) * gau(z - 0.394, 0.014)
        return (dd + (0 if rib else F(0.0050) * ss(0.379, 0.374, z))).astype(F)

    s.warp(tailor)
    s.cut(plane(WRIST + (0.024 if rib else 0.002)), 0.008 if rib else 0.005)
    s.sub(Cone(p[-1] - v3((0, 0, 0.03)), p[-1] + v3((0, 0, 0.012)), 0.0215), 0.003)
    par = piv["armL" if d < 0 else "armR"]
    out = [sculpt(f"{pre}_sleeve{d}", s, material, par, tris=1100, h=0.0019, color=cloth_paint, cavity=0.5)]
    if rib:
        out.append(rib_band(f"{pre}_cuff{d}", Shape(("add", arm(bn, d), 0)), lambda z: v3((np.interp(z, ax[:, 2], ax[:, 0]), np.interp(z, ax[:, 2], ax[:, 1]), z)), WRIST - 0.001, WRIST + 0.029, 11, material, par, grow=0.0058))
    return out


def jacket(bn, M, piv):
    """Open denim-style jacket over a plain tee."""
    pre = f"top_jacket_B{bn}"
    t = torso(bn)
    t.warp(lambda d, x, y, z: (d - F(0.0090) - F(0.003) * gau(z - 0.375, 0.02)).astype(F))
    t.cut(plane(0.358), 0.005)
    t.sub(Cone((0, 0.004, 0.590), (0, -0.002, 0.70), 0.050, 0.075), 0.004)
    fold(t, on_front(t, [(-0.03, 0.44), (0.0, 0.425), (0.03, 0.40)], 0.0), 0.009, 0.004, 0.014)
    neck = [(math.sin(a) * 0.0535, 0.010 - math.cos(a) * 0.056, 0.588 + 0.014 * (0.5 - 0.5 * math.cos(a))) for a in np.linspace(0, 2 * math.pi, 17)]
    t.add(Sweep(neck, 0.0052, 0.0065, up=(0, 0, 1), n=40), 0.002)
    tee = sculpt(f"{pre}_tee", t, M["top2"], piv["root"], tris=1500, h=0.0022, color=cloth_paint, cavity=0.4, keep=lambda P: (P[:, 1] < 0.03) | (P[:, 2] > 0.57))
    s = torso(bn)
    s.warp(lambda d, x, y, z: (d - (F(0.0195) + F(0.005) * ss(0.50, 0.38, z))).astype(F))
    s.cut(plane(0.350), 0.004)
    hollow = torso(bn).warp(lambda d, x, y, z: (d - F(0.0125) - F(0.004) * ss(0.50, 0.38, z)).astype(F))

    def shell(d, x, y, z):
        q = d * 0 + F(9)
        for _, p, k in hollow.ops:
            q = p(q, x, y, z) if callable(p) else smin(q, p.ev(x, y, z), k)
        d = smax(d, -q, 0.003)
        # opening: narrow at the hem, wider at the chest
        w = F(0.022) + F(0.020) * ss(0.36, 0.56, z) + F(0.030) * ss(0.545, 0.585, z)
        gap = np.maximum(np.abs(x) - w, y - F(0.02))
        return smax(d, -gap, 0.004).astype(F)

    s.warp(shell)
    s.sub(Cone((0, 0.014, 0.588), (0, 0.010, 0.70), 0.052, 0.078), 0.006)

    def tailor(d, x, y, z):
        ax = np.abs(x)
        back = y > 0.02
        mid = ss(0.532, 0.528, z) * ss(0.374, 0.378, z)
        g = gau(z - (F(0.532) - F(0.10) * (ax - F(0.05))), 0.0012) * (ax > 0.028)  # yoke
        g = np.maximum(g, gau(ax - (F(0.062) + F(0.05) * (F(0.53) - z)), 0.0012) * mid * ~back)
        g = np.maximum(g, gau(z - 0.3755, 0.0012))
        g = np.maximum(g, gau(ax - F(0.045) - F(0.05) * (F(0.53) - z), 0.0012) * mid * back)
        return (d + F(0.0016) * g).astype(F)

    s.warp(tailor)
    body = sculpt(f"{pre}_body", s, M["top"], piv["root"], tris=3000, h=0.0021, color=cloth_paint, cavity=0.7, reach=0.003, soft=0.8)
    from clothes import decal
    flaps = []
    for d in (-1, 1):
        def flap(x, y, z, d=d):
            fx = np.abs(x * F(d) - F(0.076))
            low = F(0.5035) + F(0.22) * np.maximum(F(0.012) - fx, 0) * F(-1) + F(0.0035)
            return smax(smax(fx - F(0.0205), z - F(0.5290), 0.003), smax(low - z, y, 0.003), 0.003)
        flaps.append(decal(f"{pre}_flap{d}", s, flap, 0.0034, M["top"], piv["root"], tris=420, h=0.0013, lo=(-0.12, -0.2, 0.48), hi=(0.12, -0.01, 0.545), color=cloth_paint))
    # collar: a leaf lying on the jacket itself, wider towards two points on the chest, folded over a roll at the neck
    c = s.copy()

    def leaf(d, x, y, z):
        r = np.sqrt(x * x + (y - F(0.012)) ** 2)
        down = (r - F(0.055)) + np.maximum(F(0.634) - z, 0)  # way from the neck, over the shoulder or down the front
        a = np.arctan2(np.abs(x), y - F(0.012))  # 0 = back, pi = front
        width = F(0.058) - F(0.010) * ss(0.6, 1.5, a) + F(0.081) * ss(1.75, 2.62, a) ** F(1.3)
        return smax(d - F(0.0052), down - width, 0.003).astype(F)
    c.warp(leaf)
    A = np.linspace(-2.25, 2.25, 19)
    ring = np.stack([np.sin(A) * 0.0610, 0.012 + np.cos(A) * 0.0610], 1)
    rim = [s.ray((x, y, 0.50), (0, 0, 1), 0.2, 800)[2] for x, y in ring]
    rim = np.polyval(np.polyfit(A ** 2, rim, 2), A ** 2) + 0.005 * np.clip(np.cos(A), 0, 1)  # an even line, a little higher at the back
    c.add(Sweep([(x, y, z - 0.003) for (x, y), z in zip(ring, rim)], [0.007, *[0.0125] * 17, 0.007], 0.0056, up=lambda q: (q - [0, 0.012, 0]) * [1, 1, 0], n=54), 0.008)
    collar = sculpt(f"{pre}_collar", c, M["top"], piv["root"], tris=2200, h=0.0016, color=cloth_paint, cavity=0.5, keep=lambda P: s.at(P) > -0.0006)
    btn = []
    for z in (0.395, 0.435, 0.475, 0.515):
        x = 0.0305 + 0.020 * float(ss(0.36, 0.56, z))
        btn.append((x, s.front(x, z) - 0.001, z))
    btn += [(d * 0.075, s.front(d * 0.075, 0.5110) - 0.0040, 0.5110) for d in (-1, 1)]
    sculpt(f"{pre}_btn", Shape(*[("add", Ell(p, (0.0046, 0.0026, 0.0046)), 0) for p in btn]), M["metal"], piv["root"], tris=60 * len(btn), h=0.0011)
    sl = [sleeve(pre, bn, d, M["top"], piv, room=0.0115, rib=False) for d in (-1, 1)]
    bake_ao([body, collar, tee, *flaps, *sum(sl, [])], rays=30, dist=0.06, strength=0.85, tint=(0.40, 0.38, 0.48))


# ------------------------------------------------------------------------------------------------ bottoms


def pelvis(bn, grow, top=0.445, low=0.318):
    s = torso(bn)
    s.ops = [o for o in s.ops if o[1].lo[2] < 0.40]
    s.both(lambda d: Ell((d * 0.050, 0.003, 0.352), (0.056, 0.060, 0.044)), 0.022)
    s.warp(lambda d, x, y, z: (d - F(grow)).astype(F))
    s.cut(plane(top, False), 0.003).cut(plane(low), 0.01)
    return s


def denim(P, N):
    """Washed: paler on the thighs and knees, darker towards seams and hem."""
    front = np.clip(-N[:, 1], 0, 1)
    wash = front * np.exp(-((P[:, 2] - 0.265) / 0.065) ** 2) + 0.6 * front * np.exp(-((P[:, 2] - 0.15) / 0.05) ** 2)
    n = 0.5 + 0.5 * np.sin(P[:, 2] * 260 + 2 * np.sin(P[:, 0] * 90))
    k = np.clip(0.74 + 0.26 * wash + 0.03 * n, 0, 1)
    return np.stack([k * 0.98, k, k * 1.02], 1)


def trouser_leg(bn, d, grow, room, hem_z, wrinkles=1.0):
    """Trouser leg over the body's leg; `room` = extra radius at ankle, shin, calf, knee, thigh, hip."""
    q = leg_pts(d)
    s = Shape(("add", Sweep([*q[:-1], q[-1] - v3((0, 0.004, 0.02))], leg_r(bn, 0.027), up=(0, -1, 0), n=26), 0))
    c = catmull(q, 40)[::-1]
    zs = [0.045, 0.10, 0.16, KNEE, 0.27, 0.36]

    def tailor(dd, x, y, z):
        zc = np.clip(z, 0, 0.36)
        cx = np.interp(zc, c[:, 2], c[:, 0]).astype(F)
        cy = np.interp(zc, c[:, 2], c[:, 1]).astype(F)
        a = np.arctan2(y - cy, (x - cx) * d)
        dd = dd - np.interp(zc, zs, room).astype(F) - F(grow)
        ph = z + F(0.010) * np.sin(a + 2.2)
        knee = gau(z - (KNEE - 0.012), 0.022) * (F(0.55) + F(0.45) * np.sin(a))  # creases gather behind the knee
        stack = gau(z - (hem_z + 0.034), 0.018)
        dd = dd - F(wrinkles) * (F(0.0022) * knee * np.sin(ph * 340) + F(0.0032) * stack * np.sin(ph * 300 + a))
        return (dd + F(0.0011) * gau(np.sin(a / 2), 0.020)).astype(F)  # outer seam

    s.warp(tailor)
    s.cut(plane(hem_z), 0.004)
    return s


def jeans(bn, M, piv):
    pre = f"bottom_jeans_B{bn}"
    p = pelvis(bn, 0.0062)

    def fly(d, x, y, z):
        d = d - F(0.0022) * ss(0.4205, 0.4225, z)
        f = y < 0
        d = d + F(0.0013) * gau(x, 0.0012) * f * ss(0.345, 0.35, z)
        q = np.clip(np.abs(x) - F(0.045), 0, 1)
        pk = z - (F(0.418) - F(0.30) * q - F(4.0) * q * q)
        return (d + F(0.0014) * gau(pk, 0.0013) * f * (np.abs(x) > 0.045)).astype(F)

    p.warp(fly)
    hips = sculpt(f"{pre}_hips", p, M["bottom"], piv["root"], tris=1000, h=0.0023, color=denim, cavity=0.7, reach=0.003)
    legs, shapes = [], {}

    def paint(P, N):
        up = (P[:, 2] < 0.0550)[:, None]
        return np.where(up, 0.96, denim(P, N))  # the turn-up shows the paler inside of the cloth

    for d, n in ((-1, "legL"), (1, "legR")):
        s = shapes[d] = trouser_leg(bn, d, 0.0055, [0.0095, 0.0055, 0.0045, 0.0045, 0.0030, 0.0010], 0.034)
        s.warp(lambda dd, x, y, z: (dd - F(0.0036) * ss(0.0555, 0.0535, z) + F(0.0012) * gau(z - F(0.0560), 0.0010)).astype(F))
        q = leg_pts(d)[-1]
        s.sub(Cone(q - v3((0, 0.004, 0.03)), q + v3((0, -0.002, -0.004)), 0.031), 0.003)

        def pockets(dd, x, y, z, d=d):
            """Back pocket: a raised patch; front pocket: the curved opening."""
            px = (x - F(d * 0.052)) / F(0.0255)
            patch = np.maximum(np.abs(px) - 1, np.maximum(z - F(0.341), F(0.284) + F(0.010) * np.abs(px) - z) / F(0.0255))
            dd = dd - F(0.0034) * ss(0.05, -0.05, patch) * (y > 0.02)
            cut = z - (F(0.318) + F(9.0) * np.clip(x * d - F(0.050), -0.03, 0.03) ** 2 + F(0.55) * np.clip(F(0.055) - x * d, 0, 1))
            return (dd + F(0.0026) * gau(cut, 0.0015) * (y < 0) * (x * d > 0.030) * (z < 0.356)).astype(F)

        s.warp(pockets)
        legs.append(sculpt(f"{pre}_leg{d}", s, M["bottom"], piv[n], tris=950, h=0.0021, zones=[(box_zone((-1, -1, 0.0), (1, 1, 0.060)), 460)], color=paint, cavity=0.7, reach=0.004))
    bake_ao([hips, *legs], rays=30, dist=0.05, strength=0.7, tint=(0.36, 0.36, 0.48))
    settle([hips, *legs], 0.55)
    # contrast thread: a line down the outer seam, one round the turn-up, pocket and fly
    for d, n in ((-1, "legL"), (1, "legR")):
        s = shapes[d]
        c = catmull(leg_pts(d), 40)[::-1]

        def at(z, a):
            o = v3((np.interp(z, c[:, 2], c[:, 0]), np.interp(z, c[:, 2], c[:, 1]), z))
            return s.ray(o, (d * math.cos(a), math.sin(a), 0), 0.12, 400)

        t = Shape()
        for a in (-0.32,):
            t.add(Sweep([at(z, a) for z in np.linspace(0.062, 0.335, 13)], 0.0012, 0.0010, up=(d, 0, 0), n=37))
        t.add(Sweep([at(0.0515, a) for a in np.linspace(0, 2 * math.pi, 25)], 0.0012, 0.0010, up=(0, 0, 1), n=49))
        t.add(Sweep([at(z, a) for z, a in ((0.352, -1.02), (0.333, -0.92), (0.322, -0.68), (0.320, -0.42))], 0.0012, 0.0010, up=(0, -1, 0), n=17))  # front pocket
        t.add(Sweep([at(z, a) for z, a in ((0.338, 1.02), (0.296, 1.06), (0.287, 1.38), (0.296, 1.70), (0.338, 1.74), (0.338, 1.38), (0.338, 1.02))], 0.0012, 0.0010, up=(0, 1, 0), n=43))  # back pocket
        sculpt(f"{pre}_thread{d}", t, M["bottom2"], piv[n], tris=1100, h=0.00075)


def shorts(bn, M, piv):
    pre = f"bottom_shorts_B{bn}"
    p = pelvis(bn, 0.0070)

    def fly(d, x, y, z):
        d = d - F(0.0024) * ss(0.4205, 0.4225, z)
        f = y < 0
        d = d + F(0.0013) * gau(x, 0.0012) * f * ss(0.345, 0.35, z)
        return (d + F(0.0016) * gau((z - F(0.418)) * F(0.45) + (np.abs(x) - F(0.052)) * F(0.9), 0.0012) * f * (z < 0.418)).astype(F)

    p.warp(fly)
    hips = sculpt(f"{pre}_hips", p, M["bottom"], piv["root"], tris=1000, h=0.0023, color=cloth_paint, cavity=0.7, reach=0.003)
    legs = []
    hz = 0.236
    for d, n in ((-1, "legL"), (1, "legR")):
        s = trouser_leg(bn, d, 0.0060, [0.010, 0.010, 0.012, 0.0150, 0.0100, 0.0010], hz, 0.35)
        s.warp(lambda dd, x, y, z: (dd - F(0.0032) * ss(hz + 0.0225, hz + 0.0205, z) + F(0.0013) * gau(z - F(hz + 0.0230), 0.0010)).astype(F))
        x = leg_pts(d)[2][0]
        s.sub(Cone((x, -0.004, hz - 0.02), (x, -0.004, hz + 0.026), 0.0475 if bn != "curvy" else 0.050, 0.047), 0.003)
        fold(s, [(d * 0.030, -0.054, 0.345), (d * 0.052, -0.060, 0.318), (d * 0.075, -0.052, 0.296)], 0.009, 0.004, 0.014)
        legs.append(sculpt(f"{pre}_leg{d}", s, M["bottom"], piv[n], tris=900, h=0.0021, zones=[(box_zone((-1, -1, 0.0), (1, 1, hz + 0.028)), 620)], color=cloth_paint, cavity=0.7, reach=0.004))
    bake_ao([hips, *legs], rays=30, dist=0.05, strength=0.75, tint=(0.40, 0.38, 0.46))
    settle([hips, *legs], 0.55)
    for sg in (-1, 1):  # drawcord
        cord = [(sg * 0.004, p.front(sg * 0.004, 0.425) - 0.002, 0.425), (sg * 0.011, p.front(sg * 0.011, 0.385) - 0.004, 0.385), (sg * 0.014, p.front(sg * 0.013, 0.340) - 0.006, 0.332)]
        sculpt(f"{pre}_cord{sg}", Shape(("add", Sweep(cord, 0.0028, up=(0, -1, 0), n=16), 0)), M["bottom2t"], piv["root"], tris=200, h=0.0011)


# ------------------------------------------------------------------------------------------------ shoes


def foot_outline(cx, d, grow=0.0, n=40):
    """Sole outline (x, y): rounded heel, arch on the inside, broad toes. d = +1 for the foot at +x."""
    side = [(0.0, 0.043), (0.017, 0.038), (0.0235, 0.022), (0.0225, 0.000), (0.0255, -0.028), (0.0290, -0.052), (0.0262, -0.074), (0.0150, -0.088), (0.0, -0.0915)]
    inner = [(0.0, -0.0915), (-0.0130, -0.0885), (-0.0225, -0.076), (-0.0245, -0.054), (-0.0195, -0.026), (-0.0180, 0.000), (-0.0215, 0.022), (-0.0165, 0.038), (0.0, 0.043)]
    P = np.vstack([catmull(side, n // 2)[:-1], catmull(inner, n // 2)[:-1]])
    c = np.array([0, -0.024])
    q = P - c
    q = q * (1 + grow / np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-6)) + c
    return [(cx + d * x, y) for x, y in q]


def toe_spring(y, z):
    return z - F(0.010) * ss(-0.058, -0.098, y)


def sneakers(M, piv):
    pre = "shoes_sneakers"
    objs = []
    for d, n in ((-1, "legL"), (1, "legR")):
        cx = d * 0.0575
        base = Prism(foot_outline(cx, d, 0.0035), "z", 0.0005, 0.024, 0.006)
        sole = Shape(("add", Fn(lambda x, y, z: base.ev(x, y, toe_spring(y, z)), base.lo, base.hi + v3((0, 0, 0.012))), 0))

        def tread(dd, x, y, z):
            zz = toe_spring(y, z)
            dd = dd + F(0.0016) * gau(zz - F(0.0085), 0.0012)
            return (dd + F(0.0014) * ss(0.0045, 0.003, zz) * (F(0.5) + F(0.5) * np.cos(y * 520)) ** 2).astype(F)

        sole.warp(tread)

        def sole_paint(P, N):
            low = ss(0.0095, 0.0075, toe_spring(P[:, 1], P[:, 2]))[:, None]
            return 1 - low * (1 - np.array([[0.32, 0.33, 0.38]]))

        a = sculpt(f"{pre}_sole{d}", sole, M["rubber"], piv[n], tris=640, h=0.0016, color=sole_paint, soft=0.7)
        u = Shape()
        u.add(Ell((cx + d * 0.001, -0.060, 0.026), (0.0265, 0.032, 0.0265)))
        u.add(Ell((cx, -0.020, 0.034), (0.0235, 0.044, 0.030)), 0.02)
        u.add(Ell((cx, 0.012, 0.042), (0.0235, 0.029, 0.034)), 0.016)
        u.add(Cone((cx, 0.012, 0.045), (cx, 0.009, 0.068), 0.0255, 0.0285), 0.012)
        u.cut(plane(0.017), 0.002)
        u.add(Torus((cx, 0.009, 0.0705), (0.0255, 0.0275), 0.0052, rot(0.16, 0, 0)), 0.005)  # padded collar
        u.sub(Cone((cx, 0.009, 0.060), (cx, 0.004, 0.10), 0.0215, 0.026), 0.003)
        u.add(Sweep([(cx, -0.043, 0.0535), (cx, -0.027, 0.0665), (cx, -0.0205, 0.0825)], [0.0125, 0.0135, 0.0125], [0.0042, 0.0042, 0.0032], up=(0, -0.6, 0.5), n=12), 0.004)  # tongue

        def panels(dd, x, y, z):
            q = ((y + F(0.052)) / F(0.030)) ** 2 + ((z - F(0.030)) / F(0.034)) ** 2
            g = gau(np.sqrt(q) - 1, 0.034) * (y < -0.030)  # toe cap seam
            g = np.maximum(g, gau(y - (F(0.020) - F(0.35) * (z - F(0.03))), 0.0011) * (z > 0.02) * (z < 0.062))  # heel counter
            return (dd + F(0.0013) * g).astype(F)

        u.warp(panels)
        b = sculpt(f"{pre}_upper{d}", u, M["shoe"], piv[n], tris=1050, h=0.0016, cavity=0.7, reach=0.003, soft=0.8)
        # saddle band, heel tab and laces in the second colour
        t = Shape()
        for sd in (-1, 1):
            pts = []
            for k in np.linspace(0, 1, 6):
                y, z = -0.006 - 0.016 * k, 0.0235 + 0.0290 * k
                pts.append((u.ray((cx, y, z), (sd, 0, 0), 0.06, 300)[0], y, z))
            t.add(Sweep(pts, [0.0090, 0.0080, 0.0068], 0.0015, up=(sd, 0, 0), n=14), 0)
        t.add(Box((cx, 0.0375, 0.052), (0.0095, 0.0032, 0.015), 0.0028, rot(-0.10, 0, 0)), 0)
        for i, y in enumerate((-0.050, -0.041, -0.032, -0.0245)):
            pts = []
            for k in np.linspace(-1, 1, 7):
                o = v3((cx + k * (0.0125 + 0.0007 * i), y - 0.0030 * k * (1 if i % 2 else -1), 0.03))
                pts.append(u.ray(o, (0, -0.32, 1), 0.08, 400) + v3((0, -0.0004, 0.0012)))
            t.add(Sweep(pts, 0.0024, 0.0019, up=(0, -0.3, 1), n=13), 0)
        o = u.ray((cx, -0.0235, 0.04), (0, -0.32, 1), 0.08, 400) + v3((0, -0.001, 0.0016))
        for sg in (-1, 1):  # bow
            t.add(Sweep([o, o + v3((sg * 0.009, -0.004, 0.0035)), o + v3((sg * 0.0135, -0.0085, -0.0005)), o + v3((sg * 0.006, -0.0065, -0.001)), o], 0.0018, up=(0, -0.3, 1), n=16), 0.0005)
        objs += [a, b, sculpt(f"{pre}_trim{d}", t, M["shoe2"], piv[n], tris=640, h=0.0011)]
    bake_ao(objs, rays=28, dist=0.03, strength=0.75, tint=(0.42, 0.42, 0.5))


# ------------------------------------------------------------------------------------------------ hats, glasses


def beanie(M, piv):
    """Fisherman's knit: a soft ribbed crown with a little slouch and a deep folded cuff, worn high on the forehead."""
    pre = "hat_beanie"
    tilt = rot(-0.27, 0, 0)  # lower at the back
    R = tilt.astype(F)
    c = v3((0, 0.012, 0.880))

    def loc(x, y, z):
        px, py, pz = x - F(c[0]), y - F(c[1]), z - F(c[2])
        return px, R[1, 1] * py + R[2, 1] * pz, R[1, 2] * py + R[2, 2] * pz

    s = Shape(("add", Ell(c + tilt @ v3((0, 0.006, 0.010)), (0.186, 0.190, 0.128), tilt), 0))
    s.add(Ell(c + v3((0.004, 0.044, 0.082)), (0.120, 0.112, 0.056)), 0.05)

    def knit(d, x, y, z):
        u, v, w = loc(x, y, z)
        a = np.arctan2(v, u)
        up = np.clip((w - F(0.055)) / F(0.10), 0, 1)
        d = smax(d, F(0.004) - w, 0.006)
        amp = F(0.0042) * (1 - F(0.55) * up)
        return (d - amp * (np.abs(np.cos(a * 17)) - F(0.6)) * ss(0.98, 0.70, up)).astype(F)

    s.warp(knit)

    def band(x, y, z):
        """Cuff: a thick rolled band with the same ribs."""
        u, v, w = loc(x, y, z)
        e = np.sqrt((u / F(0.186)) ** 2 + (v / F(0.190)) ** 2)
        rad = (e - 1) * F(0.187) - F(0.004)
        q = np.sqrt((rad / F(0.0125)) ** 2 + ((w - F(0.024)) / F(0.0285)) ** 4 + F(1e-9))
        a = np.arctan2(v, u)
        return ((q - 1) * F(0.012) - F(0.0036) * (np.abs(np.cos(a * 17)) - F(0.6)) * ss(1.3, 0.6, np.abs(w - F(0.024)) / F(0.0285))).astype(F)

    cuff = Shape(("add", Fn(band, (-0.22, -0.21, 0.80), (0.22, 0.24, 0.98)), 0))
    a = sculpt(f"{pre}_crown", s, M["hat"], piv["head"], tris=3400, h=0.0026, cavity=0.75, reach=0.006, lo=(-0.21, -0.2, 0.84), hi=(0.21, 0.26, 1.08))
    b = sculpt(f"{pre}_cuff", cuff, M["hat"], piv["head"], tris=3000, h=0.0024, cavity=0.75, reach=0.006)
    f = v3((0, cuff.front(0, 0.945) - 0.0005, 0.945))
    patch = Shape(("add", Box(f, (0.021, 0.0028, 0.0135), 0.0026, rot(-0.10, 0, 0)), 0))
    e = sculpt(f"{pre}_patch", patch, M["hat2"], piv["head"], tris=160, h=0.0014)
    bake_ao([a, b, e], rays=30, dist=0.05, strength=0.85, tint=(0.42, 0.38, 0.46))


def visor(M, piv):
    """One wrap shield, lacquered, in a thick frame that runs back over the ears."""
    pre = "glasses_visor"
    zc = EZ + 0.004
    W = 0.148

    def x_at(u):
        return W * math.sin(u * 1.25) / math.sin(1.25)

    def y_at(u):  # u -1..1 across; curved round the face
        return -0.190 + 0.100 * abs(u) ** 2.6

    def lo_hi(u):
        return -0.0300 + 0.012 * math.exp(-(u / 0.13) ** 2) + 0.010 * abs(u) ** 3, 0.0420 - 0.006 * abs(u) ** 3

    P, C, faces = [], [], []
    nu, nv = 41, 9
    for j in range(nv):
        for i in range(nu):
            u, v = -1 + 2 * i / (nu - 1), j / (nv - 1)
            lo, hi = lo_hi(u)
            P.append((x_at(u), y_at(u) - 0.010 * (1 - (2 * v - 1) ** 2), zc + lo + (hi - lo) * v))
            C.append([0.55 + 0.45 * v] * 3)
    P = np.array(P)
    for j in range(nv - 1):
        for i in range(nu - 1):
            a, b = j * nu + i, j * nu + i + 1
            faces += [(a, b, b + nu), (a, b + nu, a + nu)]
    G = P.reshape(nv, nu, 3)
    N = np.cross(np.gradient(G, axis=1), np.gradient(G, axis=0)).reshape(-1, 3)
    N /= np.linalg.norm(N, axis=1, keepdims=True)
    N = N if N[:, 1].mean() < 0 else -N
    a, b, e = (P[k] for k in faces[0])
    faces = faces if np.cross(b - a, e - a)[1] < 0 else [f[::-1] for f in faces]
    me = mesh_from(f"{pre}_shield", P, faces, M["lens_dark"])
    set_normals(me, N)
    set_colors(me, C)
    link(f"{pre}_shield", me, piv["head"])
    us = np.linspace(-1, 1, 21)

    def edge(k):
        return [(x_at(u), y_at(u) + 0.001, zc + lo_hi(u)[k]) for u in us]

    fr = Shape()
    fr.add(Sweep(edge(1), [0.0062, 0.0074, 0.0078, 0.0074, 0.0062], [0.0066, 0.0078, 0.0082, 0.0078, 0.0066], up=(0, -1, 0), n=48))
    fr.add(Sweep(edge(0), [0.0042, 0.0046, 0.0050, 0.0046, 0.0042], up=(0, -1, 0), n=48), 0.002)
    for d in (-1, 1):
        fr.add(Sweep([(d * W, y_at(1), zc + 0.029), (d * (W + 0.002), y_at(1) + 0.002, zc + 0.004), (d * W, y_at(1), zc - 0.020)], [0.007, 0.009, 0.006], up=(d, -0.6, 0), n=10), 0.004)
        fr.add(Sweep([(d * W, y_at(1), zc + 0.010), (d * 0.170, -0.045, zc + 0.012), (d * 0.174, 0.010, zc + 0.012), (d * 0.168, 0.055, zc - 0.004)], [0.0125, 0.0105, 0.0080, 0.0060], [0.0050, 0.0045, 0.0042, 0.0040], up=(d, 0, 0), n=20), 0.006)
    bake_ao([sculpt(f"{pre}_frame", fr, M["frame"], piv["head"], tris=1500, h=0.0017)], rays=20, dist=0.03, strength=0.5)


TOPS = {"hoodie": hoodie, "jacket": jacket}
BOTTOMS = {"jeans": jeans, "shorts": shorts}
SHOES = {"sneakers": sneakers}
HATS = {"beanie": beanie}
GLASSES = {"visor": visor}
