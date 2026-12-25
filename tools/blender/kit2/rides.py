"""
The rides. Each one is a character with its own idea and proportions: surfaced body, real glass over a real interior,
lights with depth, wheels with spokes, and a seat the rider actually sits in. Vehicle-local units, front = -Y.
"""
import math

import numpy as np

from common import empty, mat
from sdf import Box, Cone, Ell, Fn, Lathe, Prism, Shape, Sweep, Torus, bake_ao, catmull, rot, sculpt, smax, ss, v3

F = np.float32
SIDE = rot(0, math.pi / 2, 0)  # lathe axis Z -> X (wheels)


def gau(x, w):
    return np.exp(-(x / w) ** 2)


def materials():
    return dict(
        paint=mat("paint", (0.12, 0.53, 0.9), rough=0.45, coat=0.85),
        bun=mat("paint_bun", (0.93, 0.66, 0.34), rough=0.55, coat=0.18, fuzz=0.2),
        accent=mat("accent", (0.96, 0.96, 0.95), rough=0.5, coat=0.5),
        accent_seat=mat("accent_seat", (0.50, 0.27, 0.15), rough=0.55, fuzz=0.2),
        rim=mat("accent_rim", (0.80, 0.81, 0.85), rough=0.25, metal=1.0),
        chrome=mat("chrome", (0.90, 0.90, 0.93), rough=0.1, metal=1.0),
        steel=mat("steel", (0.42, 0.43, 0.47), rough=0.35, metal=1.0),
        trim=mat("trim", (0.055, 0.058, 0.07), rough=0.6),
        gloss=mat("trim_gloss", (0.03, 0.032, 0.04), rough=0.35, coat=0.7),
        cabin=mat("interior", (0.16, 0.165, 0.19), rough=0.8, fuzz=0.15),
        tyre=mat("tyre", (0.060, 0.062, 0.070), rough=0.75),
        glass=mat("glass", (0.55, 0.72, 0.80), rough=0.1, coat=0.45, double=True, alpha=0.12),
        light=mat("light", (1.0, 0.97, 0.88), rough=0.3, emit=0.75),
        lamp=mat("lamp", (0.86, 0.90, 0.95), rough=0.15, coat=1.0),
        tail=mat("taillight", (0.90, 0.05, 0.07), rough=0.25, emit=0.35, coat=0.8),
        amber=mat("amber", (1.0, 0.52, 0.08), rough=0.3, emit=0.3),
        sausage=mat("sausage", (0.70, 0.19, 0.10), rough=0.40, coat=0.55),
        mustard=mat("mustard", (1.0, 0.74, 0.05), rough=0.35, coat=0.35),
        ketchup=mat("ketchup", (0.80, 0.045, 0.03), rough=0.3, coat=0.5),
        wood=mat("paint_wood", (0.72, 0.46, 0.22), rough=0.55, coat=0.25),
        rug=mat("paint_rug", (0.55, 0.06, 0.09), rough=0.95, fuzz=0.45),
        pattern=mat("pattern", (0.95, 0.66, 0.24), rough=0.9, fuzz=0.35),
        urethane=mat("accent_urethane", (1.0, 0.80, 0.34), rough=0.45, coat=0.2),
        accent_trim=mat("accent_trim", (0.055, 0.058, 0.07), rough=0.7, fuzz=0.15),
        accent_chrome=mat("accent_chrome", (0.86, 0.87, 0.90), rough=0.15, metal=1.0),
        accent_glow=mat("accent_glow", (0.25, 0.95, 0.85), rough=0.5, emit=0.6),
        accent_gold=mat("accent_gold", (1.0, 0.74, 0.30), rough=0.2, metal=1.0),
        accent_porcelain=mat("accent_porcelain", (0.96, 0.96, 0.95), rough=0.3, coat=0.8),
        accent_wood=mat("accent_wood", (0.62, 0.38, 0.17), rough=0.8),
        porcelain=mat("porcelain", (0.96, 0.96, 0.95), rough=0.3, coat=0.8),
        foam=mat("foam", (0.97, 0.98, 1.0), rough=0.7, fuzz=0.35),
        flame=mat("flame", (1.0, 0.80, 0.25), rough=0.9, emit=1.1),
        lettuce=mat("lettuce", (0.42, 0.68, 0.16), rough=0.6, fuzz=0.25, double=True),
    )


def setup(_parts=()):
    return materials()


def place(P, _pivot):
    return P


def pose(legs=(0.0, 0.0), arms=(0.0, 0.0), lean=0.0, yaw=0.0, armR=None, legR=None, knee=(0.0, 0.0), elbow=(0.0, 0.0), head=(0.0, 0.0)):
    """Pivot angles [x, z] (z mirrored per side), see kit.ts RiderPose."""
    lr, ar = legR or legs, armR or arms
    return {"legL": [legs[0], -legs[1]], "legR": [lr[0], lr[1]], "armL": [arms[0], -arms[1]], "armR": [ar[0], ar[1]], "lean": lean, "yaw": yaw, "knee": list(knee), "elbow": list(elbow), "head": list(head)}


# kit rig in three.js axes (Y up, front +Z), see avatar.py: hip height, limb roots, upper and lower limb lengths
HIP = 0.408
LIMB = {"arm": ((0.132, 0.617, -0.004), 0.112, 0.140, -1, 0.035), "leg": ((0.059, 0.408, 0.0), 0.178, 0.189, 1, 0.002)}


def reach(R, limb, side, target):
    """Two-bone reach: pivot angles [x, z] and joint bend that put a hand or the ball of the ankle on `target` (vehicle units)."""
    root, a, b, sg, dx = LIMB[limb]
    k = R["scale"]
    y3 = lambda p: np.array([p[0], p[2], -p[1]]) * k  # noqa: E731
    Ry, Rx = rot(0, R["pose"]["yaw"], 0), rot(R["pose"]["lean"], 0, 0)
    t = (Ry @ Rx).T @ (y3(target) - y3(R["seat"])) / R["rider"] + [0, HIP, 0]
    t = t - np.array(root) * [side, 1, 1]
    t0 = t
    L = min(np.linalg.norm(t), math.hypot(a + b, dx) * 0.995)
    c = np.clip((L * L - dx * dx - a * a - b * b) / (2 * a * b), -1, 1)
    e = sg * math.acos(c)
    p = np.array([side * dx, -a - b * math.cos(e), -b * math.sin(e)])
    t = t / max(np.linalg.norm(t), 1e-9) * np.linalg.norm(p)
    r = math.hypot(p[0], p[1])
    z = math.asin(np.clip(t[0] / r, -1, 1)) - math.atan2(p[0], -p[1])
    y1 = p[0] * math.sin(z) + p[1] * math.cos(z)
    x = math.atan2(t[2], t[1]) - math.atan2(p[2], y1)
    x = (x + math.pi) % (2 * math.pi) - math.pi
    R["gap"] = max(R.get("gap", 0.0), float(np.linalg.norm(t0) - np.linalg.norm(t)) * R["rider"] / k)
    return [round(float(x), 4), round(float(z), 4)], round(float(e), 4)


def sit(R, hands=(None, None), feet=(None, None)):
    """Put hands and feet (left = -x first) on the ride's controls; None keeps the authored pose."""
    P = R["pose"]
    for i, (side, tag) in enumerate(((-1, "L"), (1, "R"))):
        if hands[i] is not None:
            P["arm" + tag], P["elbow"][i] = reach(R, "arm", side, hands[i])
        if feet[i] is not None:
            P["leg" + tag], P["knee"][i] = reach(R, "leg", side, feet[i])
    return R


# ------------------------------------------------------------------------------------------------ shared parts


def wheel(pre, M, par, x, y, r, w, side, rim="rim", spokes=5, hub="paint", tread=22, offset=0.0, thin=False):
    """Tyre with shoulder and tread blocks, dished rim with fillets between the spokes, hub cap."""
    c = v3((x, y, r))
    ri = r * (0.80 if thin else 0.66)
    t = Shape(("add", Lathe(c, [(ri, -w * 0.40), (r * 0.90, -w * 0.5), (r * 0.985, -w * 0.36), (r, -w * 0.15), (r, w * 0.15), (r * 0.985, w * 0.36), (r * 0.90, w * 0.5), (ri, w * 0.40)], 0.0, SIDE), 0))
    k = F(r * 0.022)

    def treads(d, px, py, pz):
        a = np.arctan2(pz - F(c[2]), py - F(c[1]))
        u = (px - F(c[0])) / F(w)
        rad = np.sqrt((py - F(c[1])) ** 2 + (pz - F(c[2])) ** 2)
        edge = ss(r * 0.90, r * 0.97, rad)
        g = ss(0.75, 0.95, np.cos(a * tread + np.sign(u) * 1.2 + u * 5)) * ss(0.05, 0.12, np.abs(u))
        g = np.maximum(g, gau(u, 0.035))
        side_ring = gau(rad - F(r * 0.84), r * 0.012) * (np.abs(u) > 0.3)
        return (d + k * g * edge + k * F(0.8) * side_ring).astype(F)

    t.warp(treads)
    h = r / 46
    a = sculpt(f"{pre}_tyre", t, M["tyre"], par, tris=900 if not thin else 760, h=h * 1.3, color=lambda P, N: np.full((len(P), 3), 1.0), cavity=0.5, reach=h * 2)
    face = c + v3((side * w * (0.36 - offset), 0, 0))
    s = Shape(("add", Lathe(c, [(ri * 0.90, -w * 0.38), (ri * 1.03, -w * 0.42), (ri * 1.03, w * 0.42), (ri * 0.90, w * 0.38)], 0.004, SIDE), 0))
    for i in range(spokes):
        a0 = 2 * math.pi * (i + 0.25) / spokes
        dirn = v3((0, math.cos(a0), math.sin(a0)))
        s.add(Sweep([face + dirn * r * 0.08 + v3((side * w * 0.05, 0, 0)), face + dirn * r * 0.36 + v3((side * w * 0.02, 0, 0)), face + dirn * ri * 0.97], [r * 0.105, r * 0.070, r * 0.085] if not thin else [r * 0.03] * 3, [w * 0.09, w * 0.07, w * 0.08] if not thin else [r * 0.03] * 3, up=(side, 0, 0), n=8), r * 0.05 if not thin else r * 0.02)
    if not spokes:  # pressed steel disc with a dished centre and vent slots
        R = SIDE if side > 0 else rot(0, -math.pi / 2, 0)
        s.add(Lathe(c, [(0, w * 0.20), (ri * 0.45, w * 0.26), (ri * 0.80, w * 0.16), (ri * 1.0, w * 0.22), (ri * 1.0, w * 0.10), (ri * 0.80, w * 0.05), (0, w * 0.08)], 0.004, R), 0.01)
        for i in range(8):
            a0 = 2 * math.pi * i / 8
            s.sub(Ell(c + v3((side * w * 0.16, ri * 0.80 * math.cos(a0), ri * 0.80 * math.sin(a0))), (w * 0.3, r * 0.055, r * 0.055)), 0.004)
    s.add(Ell(face + v3((side * w * 0.02, 0, 0)), (w * 0.10, r * 0.17, r * 0.17)), r * 0.03)
    b = sculpt(f"{pre}_rim", s, M[rim], par, tris=1100 if not thin else 1300, h=h * (0.9 if not thin else 0.65))
    back = Shape(("add", Lathe(c, [(0.0, -w * 0.05), (ri * 0.95, -w * 0.05), (ri * 0.95, w * 0.05), (0, w * 0.05)], 0.0, SIDE), 0))
    objs = [a, b]
    if not thin:
        objs.append(sculpt(f"{pre}_back", back, M["trim"], par, tris=120, h=h * 1.6))
        objs.append(sculpt(f"{pre}_hub", Shape(("add", Ell(face + v3((side * w * 0.10, 0, 0)), (w * 0.055, r * 0.105, r * 0.105)), 0)), M[hub], par, tris=150, h=h * 0.8))
    return objs


def steering(pre, M, par, c, R0, tilt):
    s = Shape(("add", Torus(c, R0, R0 * 0.12, rot(tilt, 0, 0)), 0))
    n = rot(tilt, 0, 0) @ v3((0, 0, 1))
    e = rot(tilt, 0, 0) @ v3((0, 1, 0))
    for q in (v3((1, 0, 0)), v3((-1, 0, 0)), -e):
        s.add(Sweep([c, v3(c) + q * R0], [R0 * 0.14, R0 * 0.10], R0 * 0.05, up=n, n=6), R0 * 0.06)
    s.add(Cone(c, v3(c) - n * R0 * 1.6, R0 * 0.16, R0 * 0.12), R0 * 0.08)
    return sculpt(f"{pre}_wheel", s, M["trim"], par, tris=420, h=R0 / 22)


# ------------------------------------------------------------------------------------------------ hot dog


def hotdog(M):
    """A grilled sausage racer: toasted bun as the body, a chunky blue kart underneath, driver in a bite-shaped cockpit."""
    par = empty("car_hotdog")
    pre = "car_hotdog"
    axis = catmull([(0, -1.78, 1.06), (0, -1.20, 0.96), (0, 0, 0.90), (0, 1.15, 0.96), (0, 1.66, 1.07)], 40)

    def top(y):
        return float(np.interp(y, axis[:, 1], axis[:, 2]))

    saus = Shape(("add", Sweep(axis, [0.29, 0.355, 0.365, 0.365, 0.36, 0.35, 0.28], up=(0, 0, 1), n=26), 0))
    for y, d in ((-1.98, -1), (1.84, 1)):  # tied ends
        saus.add(Ell((0, y, 1.13), (0.07, 0.075, 0.06)), 0.09)
    cy = 0.30  # cockpit
    pit = [("sub", Ell((0, cy, 1.30), (0.33, 0.50, 0.50)), 0.05)]
    marks = [(-1.36, 1), (-1.02, 1), (-0.68, 1), (1.02, 1), (1.34, 1)]

    def sear(P):
        w = np.zeros(len(P))
        for y0, _ in marks:
            w = np.maximum(w, np.exp(-((P[:, 1] - y0 - 0.55 * P[:, 0]) / 0.045) ** 2) * ss(0.75, 0.95, P[:, 2]))
        return w

    saus.warp(lambda d, x, y, z: (d + F(0.012) * sum(gau(y - F(y0) - F(0.55) * x, 0.05) for y0, _ in marks) * ss(0.80, 0.95, z)).astype(F))
    saus.ops += pit

    def meat(P, N):
        w = sear(P)[:, None]
        low = ss(1.15, 0.75, P[:, 2])[:, None]
        cut = ss(0.012, 0.0, np.abs(pit[0][1].ev(*P.T.astype(F))) - 0.01)[:, None]
        C = 1 - w * (1 - np.array([[0.30, 0.20, 0.18]]))
        C = C * (1 - 0.25 * low)
        return C * (1 - cut) + cut * np.array([[1.0, 0.95, 0.90]])

    a = sculpt(f"{pre}_sausage", saus, M["sausage"], par, tris=1900, h=0.022, color=meat)

    # bun: one soft roll split along the top
    bun = Shape()
    for d in (-1, 1):
        bun.add(Sweep([(d * 0.30, -1.36, 0.80), (d * 0.42, -0.95, 0.80), (d * 0.45, 0.0, 0.78), (d * 0.42, 0.95, 0.80), (d * 0.30, 1.34, 0.80)], [0.20, 0.33, 0.35, 0.33, 0.20], [0.24, 0.41, 0.43, 0.41, 0.24], up=(0, 0, 1), n=26), 0.10)
    bun.add(Sweep([(0, -1.30, 0.60), (0, 0, 0.56), (0, 1.28, 0.60)], [0.40, 0.62, 0.40], [0.20, 0.26, 0.20], up=(0, 0, 1), n=18), 0.12)
    bun.sub(Sweep(axis, [0.32, 0.375, 0.385, 0.385, 0.375, 0.32], up=(0, 0, 1), n=26), 0.05)
    bun.sub(Ell((0, cy, 1.33), (0.42, 0.50, 0.46)), 0.05)

    def risen(d, x, y, z):
        """Soft dough: gentle swells along the roll, a pinched seam low on the side, little dimples."""
        sx = np.sign(x)
        swell = np.sin(y * F(3.6) + sx * F(0.9)) * F(0.016) + np.sin(y * F(8.3) + z * F(5) + sx) * F(0.006)
        seam = F(0.030) * gau(z - F(0.60) - F(0.02) * np.sin(y * F(5)), 0.030) * (np.abs(x) > 0.45)
        return (d - swell * (np.abs(x) > 0.2) + seam).astype(F)

    bun.warp(risen)

    def crust(P, N):
        inner = np.clip(1.0 - np.abs(P[:, 0]) / 0.34, 0, 1) * (P[:, 2] > 0.75)
        out = np.clip(N[:, 2], 0, 1) * ss(0.95, 1.15, P[:, 2])
        base = np.array([[1.0, 0.98, 0.95]])
        toast = np.array([[0.74, 0.47, 0.26]])
        crumb = np.array([[1.05, 1.25, 1.75]])
        side = (np.clip(np.abs(N[:, 0]) * 1.4, 0, 1) * np.exp(-((P[:, 2] - 0.86) / 0.17) ** 2))[:, None] * 0.95
        n = 0.5 + 0.5 * np.sin(P[:, 1] * 9 + 2 * np.sin(P[:, 0] * 7)) * np.sin(P[:, 2] * 11)
        C = base * (1 - side) + toast * side
        C = C * (1 - 0.35 * out[:, None]) + toast * 0.35 * out[:, None]
        C = C * (1 - 0.06 * n[:, None])
        k = np.clip(inner * 1.6, 0, 1)[:, None]
        return np.clip(C * (1 - k) + crumb * k, 0, 1)

    b = sculpt(f"{pre}_bun", bun, M["bun"], par, tris=3600, h=0.020, color=crust, cavity=0.35, reach=0.05)
    # a frill of lettuce between bun and sausage
    let = Shape()
    for d in (-1, 1):
        for y0, y1, n in ((-1.40, -0.28, 15), (0.86, 1.42, 8)):
            pts = [(d * (0.385 + 0.030 * math.sin(i * 1.9)), y0 + (y1 - y0) * i / (n - 1), 1.095 + 0.040 * math.sin(i * 1.57 + d)) for i in range(n)]
            let.add(Sweep(pts, 0.085, 0.022, up=(d * 0.7, 0, 0.7), n=3 * n), 0.02)
    lt = sculpt(f"{pre}_lettuce", let, M["lettuce"], par, tris=1000, h=0.017, cavity=0.5, reach=0.04)

    def squeeze(y0, y1, n, amp, r, m, name, phase=0.0):
        pts = []
        for i in range(n):
            y = y0 + (y1 - y0) * i / (n - 1)
            x = amp * math.sin(i * math.pi / 2 + phase)
            q = saus.ray((0, y, top(y)), (x, 0, 0.36), 0.8, 500)
            pts.append(q + v3((x * 0.03, 0, r * 0.35)))
        rr = [r * 0.9] + [r * (1 + 0.10 * math.sin(i * 2.3)) for i in range(1, n - 1)] + [r * 0.7]
        return sculpt(f"{pre}_{name}", Shape(("add", Sweep(pts, rr, [q * 0.85 for q in rr], up=(0, 0, 1), n=5 * n), 0.0)), m, par, tris=900, h=0.013)

    mu = squeeze(-1.74, -0.42, 17, 0.17, 0.060, M["mustard"], "mustard")
    ke = squeeze(0.92, 1.66, 10, 0.16, 0.052, M["ketchup"], "ketchup", 0.6)

    # kart: pan, fenders over each wheel, nose bumper
    WX, WY, WR = 0.80, 1.06, 0.34
    k = Shape(("add", Box((0, 0, 0.40), (0.56, 1.42, 0.13), 0.12), 0))
    k.add(Box((0, -1.42, 0.42), (0.62, 0.20, 0.17), 0.15), 0.10)
    k.add(Box((0, 1.42, 0.44), (0.62, 0.18, 0.17), 0.15), 0.10)
    for d in (-1, 1):
        for y in (-WY, WY):
            k.add(Fn(lambda x, yy, z, c=(d * WX * 0.985, y): (np.sqrt(((np.sqrt((yy - F(c[1])) ** 2 + (z - F(WR + 0.01)) ** 2) - F(WR + 0.115)) / F(0.060)) ** 2 + ((x - F(c[0])) / F(0.205)) ** 4 + F(1e-9)) - 1).astype(F) * F(0.055), (d * WX - 0.24, y - 0.56, 0.0), (d * WX + 0.24, y + 0.56, 0.90)), 0.05)
        k.add(Sweep([(d * 0.60, -0.62, 0.36), (d * 0.74, 0, 0.34), (d * 0.60, 0.62, 0.36)], [0.17, 0.17, 0.17], [0.055] * 3, up=(0, 0, 1), n=12), 0.06)  # running board
    for d in (-1, 1):
        for y in (-WY, WY):
            k.sub(Cone((d * 0.56, y, WR), (d * 1.2, y, WR), WR + 0.055), 0.02)
    k.cut(Box((0, 0, 1.24), (3, 3, 1.0)), 0.04)
    c = sculpt(f"{pre}_kart", k, M["paint"], par, tris=2600, h=0.017)
    objs = [a, b, lt, mu, ke, c]
    # bright work
    ch = Shape()
    for d in (-1, 1):
        ch.add(Torus((d * 0.37, -1.615, 0.50), 0.118, 0.022, rot(math.pi / 2, 0, 0)))
        ch.add(Cone((d * 0.30, -1.58, 0.28), (d * 0.30, -1.70, 0.27), 0.028))
        ch.add(Cone((d * 0.30, 1.56, 0.30), (d * 0.30, 1.68, 0.29), 0.028))
        ch.add(Cone((d * 0.40, 1.50, 0.24), (d * 0.40, 1.80, 0.25), 0.050, 0.058))
        ch.sub(Cone((d * 0.40, 1.74, 0.25), (d * 0.40, 1.90, 0.25), 0.038))
    ch.add(Sweep([(-0.66, -1.58, 0.29), (-0.45, -1.72, 0.27), (0, -1.755, 0.265), (0.45, -1.72, 0.27), (0.66, -1.58, 0.29)], 0.036, up=(0, 0, 1), n=24))
    ch.add(Sweep([(-0.62, 1.56, 0.31), (-0.42, 1.69, 0.29), (0, 1.72, 0.285), (0.42, 1.69, 0.29), (0.62, 1.56, 0.31)], 0.034, up=(0, 0, 1), n=24))
    objs.append(sculpt(f"{pre}_chrome", ch, M["chrome"], par, tris=1500, h=0.012))
    li = Shape().both(lambda d: Ell((d * 0.37, -1.612, 0.50), (0.105, 0.055, 0.105)))
    objs.append(sculpt(f"{pre}_light", li, M["light"], par, tris=260, h=0.014))
    ta = Shape().both(lambda d: Ell((d * 0.40, 1.595, 0.52), (0.085, 0.035, 0.060)))
    objs.append(sculpt(f"{pre}_tail", ta, M["tail"], par, tris=220, h=0.012))
    # cockpit: padded rim, seat back, screen, wheel
    rim = []
    for i in range(33):
        an = 2 * math.pi * i / 32
        x, y = 0.335 * math.sin(an), cy - 0.485 * math.cos(an)
        z = max(saus.ray((x, y, 0.5), (0, 0, 1), 1.2, 700)[2], 1.02)
        rim.append((x, y, z + 0.004))
    objs.append(sculpt(f"{pre}_rim", Shape(("add", Sweep(rim, 0.036, up=(0, 0, 1), n=66), 0)), M["accent_seat"], par, tris=700, h=0.013))
    seat = Shape(("add", Box((0, cy + 0.36, 1.27), (0.235, 0.065, 0.27), 0.06, rot(-0.22, 0, 0)), 0))
    seat.add(Box((0, cy + 0.02, 0.93), (0.25, 0.34, 0.06), 0.055), 0.03)
    seat.warp(lambda d, x, y, z: (d + F(0.010) * (gau(x - F(0.085), 0.012) + gau(x + F(0.085), 0.012)) * (z > 1.05)).astype(F))
    objs.append(sculpt(f"{pre}_seat", seat, M["accent_seat"], par, tris=620, h=0.014, cavity=0.5, reach=0.02))
    objs.append(steering(pre, M, par, (0, cy - 0.33, 1.42), 0.135, 0.95))
    # windscreen: a bent pane in a chrome bead
    zb = top(-0.3) + 0.31
    arc = [(0.33 * math.sin(t), cy - 0.36 - 0.17 * math.cos(t) + 0.02, zb - 0.10 * (1 - math.cos(t))) for t in np.linspace(-1.25, 1.25, 15)]
    H = 0.27

    def pane(u, v):
        p = v3(catmull(arc, 41)[int(round(u * 40))])
        return p + v3((0, 0.10, 1.0)) * H * v * (1 - 0.35 * abs(2 * u - 1) ** 3)

    from sdf import patch
    objs_glass = patch(f"{pre}_screen", pane, 21, 4, M["glass"], par)
    del objs_glass
    bead = [pane(0, 0), pane(0, 0.6), *[pane(u, 1.0) for u in np.linspace(0, 1, 17)], pane(1, 0.6), pane(1, 0)]
    objs.append(sculpt(f"{pre}_bead", Shape(("add", Sweep(bead, 0.017, up=(0, -1, 0), n=60), 0)), M["chrome"], par, tris=560, h=0.009))
    for d in (-1, 1):
        for y, n in ((-WY, "f"), (WY, "r")):
            objs += wheel(f"{pre}_w{n}{d}", M, par, d * WX, y, WR, 0.30, d, hub="accent")
    bake_ao(objs, rays=30, dist=0.45, strength=0.85, tint=(0.40, 0.34, 0.38))
    return sit({"scale": 0.31, "seat": [0, cy + 0.06, 1.13], "rider": 0.62, "pose": pose(legs=(-1.42, 0.06), armR=(-2.55, 0.42), knee=(0.95, 0.95), elbow=(0, -0.45), head=(-0.12, 0))}, hands=((-0.10, cy - 0.27, 1.46), None))


# ------------------------------------------------------------------------------------------------ hatchback


def hatchback(M):
    """A chunky electric hot hatch: short nose, wide hips, big wheels, black pillars and a full glass roof."""
    par = empty("car_hatchback")
    pre = "car_hatchback"
    W, L0, L1 = 0.86, -1.60, 1.56
    WY0, WY1, WR, WX = -1.02, 1.00, 0.37, 0.76
    BELT = 0.93

    def squeeze(x, y, z):
        """Plan taper at nose and tail, tumblehome above the belt."""
        k = 1 - F(0.17) * np.clip(-(y + F(0.75)) / F(0.85), 0, 1) ** 2 - F(0.12) * np.clip((y - F(0.80)) / F(0.76), 0, 1) ** 2
        k = k * (1 - F(0.24) * np.clip((z - F(BELT)) / F(0.60), 0, 1.2) ** 1.15)
        k = k * (1 - F(0.05) * np.clip((F(0.50) - z) / F(0.30), 0, 1))
        return x / k

    side = [(-1.56, 0.26), (-1.62, 0.45), (-1.58, 0.70), (-1.44, 0.84), (-1.05, 0.925), (-0.80, 0.965), (-0.62, 1.09), (-0.34, 1.33), (-0.10, 1.445), (0.35, 1.50), (0.85, 1.46), (1.16, 1.36), (1.36, 1.12), (1.52, 0.94), (1.58, 0.70), (1.56, 0.42), (1.48, 0.26)]
    P2 = np.array(catmull(side, 60))
    body = Prism(P2, "x", -W, W, 0.10)
    outer = Shape(("add", Fn(lambda x, y, z: body.ev(squeeze(x, y, z), y, z) * F(0.92), (-W, L0 - 0.05, 0.24), (W, L1 + 0.05, 1.54)), 0))
    for d in (-1, 1):  # hips over the wheels
        for y, g in ((WY0, 0.0), (WY1, 0.015)):
            outer.add(Ell((d * (0.70 + g), y, 0.50), (0.215, 0.56, 0.43)), 0.10)
    outer.cut(Box((0, 0, 1.26), (3, 3, 1.0)), 0.05)

    TALL = 1.30  # the cabin is drawn low and stretched up: room for a big head under the glass roof

    def low_z(z):
        return np.where(z > F(0.95), F(0.95) + (z - F(0.95)) / F(TALL), z)

    def oev(x, y, z):
        z = low_z(z)
        d = None
        for op, p, k in outer.ops:
            e = p.ev(x, y, z)
            d = e if d is None else (smax(d, e, k) if op == "int" else -smax(-d, -e, k))
        return d

    # cabin space (everything inside the glass and doors)
    room = lambda x, y, z: smax(smax(oev(x, y, z) + F(0.060), F(0.46) - z, 0.08), np.maximum(F(-0.66) - y, y - F(1.22)), 0.10)  # noqa: E731
    # openings: windscreen, roof, tailgate seen from above/front; side windows seen from the side
    front = Prism(catmull([(-0.66, -0.76), (0, -0.83), (0.66, -0.76), (0.58, -0.05), (0, -0.05), (-0.58, -0.05), (-0.66, -0.76)], 40)[:-1], "z", 0.955, 1.9, 0.0)
    roof = Prism([(-0.57, -0.36), (0.57, -0.36), (0.55, 0.84), (-0.55, 0.84)], "z", 1.2, 1.9, 0.0)
    rear = Prism([(-0.54, 1.13), (0.54, 1.13), (0.64, 1.50), (-0.64, 1.50)], "z", 1.00, 1.32, 0.0)
    sides = [Prism(catmull(q, 30)[:-1], "x", -2, 2, 0.0) for q in (
        [(-0.60, 0.995), (0.0, 0.975), (0.26, 0.975), (0.285, 1.18), (0.27, 1.385), (0.02, 1.385), (-0.20, 1.315), (-0.42, 1.15), (-0.60, 0.995)],
        [(0.39, 0.975), (0.72, 0.985), (0.98, 1.03), (1.05, 1.13), (0.93, 1.30), (0.72, 1.365), (0.40, 1.385), (0.375, 1.18), (0.39, 0.975)])]

    def openings(x, y, z):
        z = low_z(z)
        d = front.ev(x, y, z)
        d = np.minimum(d, roof.d2(x, y) + np.maximum(F(1.26) - z, 0) * 9)
        d = np.minimum(d, rear.ev(x, y, z))
        for s in sides:
            d = np.minimum(d, s.d2(y, z))
        return d

    def panes(x, y, z):
        """Openings that carry glass: the roof panel is slid open, so the driver shows from the map camera."""
        return np.maximum(openings(x, y, z), F(0.030) - np.maximum(np.abs(y - F(0.40)) - F(0.62), F(1.36) - z))

    car = Shape(("add", Fn(oev, (-1.0, L0 - 0.05, 0.24), (1.0, L1 + 0.05, 1.72)), 0))
    for d in (-1, 1):
        for y in (WY0, WY1):
            car.sub(Cone((d * 0.50, y, WR + 0.01), (d * 1.4, y, WR + 0.01), WR + 0.065), 0.025)

    def shut(dd, x, y, z):
        """Shell, windows and panel gaps."""
        dd = smax(dd, -room(x, y, z), 0.02)
        dd = smax(dd, -openings(x, y, z), 0.022)
        ax = np.abs(x)
        on_side = ax > 0.55
        gap = np.maximum(gau(y + F(0.60) + F(0.10) * (z - F(0.6)), 0.009), gau(y - F(0.33), 0.009)) * (z > 0.37) * (z < 0.96) * on_side
        gap = np.maximum(gap, gau(z - F(0.37), 0.009) * (y > -0.62) * (y < 0.33) * on_side)
        gap = np.maximum(gap, gau(y + F(0.80) + F(0.05) * ax, 0.010) * (z > 0.80) * (ax < 0.70))  # bonnet to screen
        gap = np.maximum(gap, gau(ax - (F(0.60) - F(0.10) * np.clip(-(y + F(0.8)), 0, 1)), 0.010) * (y < -0.80) * (y > -1.50) * (z > 0.74))
        gap = np.maximum(gap, gau(z - F(0.60), 0.010) * (y > 1.3) * (ax < 0.62))
        crease = gau(z - (F(0.80) + F(0.05) * y), 0.030) * on_side * (y > -1.2)
        scallop = gau(z - F(0.50), 0.085) * ss(-0.60, -0.40, y) * ss(0.50, 0.25, y) * on_side
        return (dd + F(0.013) * gap - F(0.010) * crease + F(0.016) * scallop).astype(F)

    car.warp(shut)
    # painted body, black upper (the roof seems to float on glass) and sill cladding: cut as solids for clean edges
    def split(y):
        return F(0.985) - F(0.020) * ss(-0.75, -0.35, y) + F(0.055) * ss(1.10, 1.40, y)

    def part_of(lo_f, hi_f, grow=0.0):
        s = car.copy()
        s.warp(lambda d, x, y, z: smax(smax(d - F(grow), lo_f(y) - z, 0.006), z - hi_f(y), 0.006).astype(F))
        return s

    sill = lambda y: F(0.345)  # noqa: E731
    room_at = lambda P: room(*[P[:, i].astype(F) for i in range(3)])  # noqa: E731
    lo, hi = (-1.0, L0 - 0.05, 0.22), (1.0, L1 + 0.08, 1.74)
    h = 0.0165
    objs = [sculpt(f"{pre}_body", part_of(sill, lambda y: split(y) + F(0.004)), M["paint"], par, tris=5200, h=h, lo=lo, hi=hi, keep=lambda P: room_at(P) > 0.012, cavity=0.55, reach=0.018, soft=0.9)]
    objs.append(sculpt(f"{pre}_upper", part_of(split, lambda y: F(9.0), 0.003), M["gloss"], par, tris=2600, h=h, lo=lo, hi=hi))
    objs.append(sculpt(f"{pre}_clad", part_of(lambda y: F(-1.0), lambda y: F(0.350), 0.006), M["trim"], par, tris=1000, h=h * 1.2, lo=lo, hi=hi))
    objs.append(sculpt(f"{pre}_inner", car, M["cabin"], par, tris=1000, h=h * 1.3, lo=lo, hi=hi, keep=lambda P: (room_at(P) < 0.034) & (P[:, 2] < 0.98)))
    # glass: a thin skin just under the outer surface, only in the openings
    g = Shape(("add", Fn(lambda x, y, z: smax(np.abs(oev(x, y, z) + F(0.028)) - F(0.010), panes(x, y, z) - F(0.034), 0.004), lo, hi), 0))
    glass = sculpt(f"{pre}_glass", g, M["glass"], par, tris=1300, h=0.012, keep=lambda P: oev(*[P[:, i].astype(F) for i in range(3)]) > -0.030, lo=(-0.9, -0.95, 0.93), hi=(0.9, 1.56, 1.73))
    del glass
    # face: slim black mask, two tall lamp ovals side by side in each end, low intake
    mask = Shape(("add", Fn(lambda x, y, z: smax(np.abs(oev(x, y, z)) - F(0.014), np.sqrt((np.maximum(np.abs(x) - F(0.44), 0) / F(0.20)) ** 2 + ((z - F(0.655)) / F(0.098)) ** 2 + F(1e-9)) * F(0.1) - F(0.1), 0.012), (-0.75, -1.72, 0.5), (0.75, -1.2, 0.8)), 0))
    mask.cut(Box((0, -1.6, 0.6), (2, 0.45, 2)))
    objs.append(sculpt(f"{pre}_mask", mask, M["gloss"], par, tris=700, h=0.013))
    front_y = lambda x, z: outer.front(x, z, -1.9, 0.0, 800)  # noqa: E731
    rings, lens = Shape(), Shape()
    for d in (-1, 1):
        for x, rx in ((0.350, 0.034), (0.470, 0.046)):
            y = front_y(d * x, 0.655)
            R = rot(math.pi / 2 - 0.10, 0, d * (0.18 + (x - 0.35) * 1.4))
            rings.add(Torus((d * x, y - 0.028, 0.655), (rx, 0.066), (0.010, 0.016), R))
            lens.add(Ell((d * x, y - 0.014, 0.655), (rx * 0.92, 0.061, 0.022), R))
    objs.append(sculpt(f"{pre}_drl", rings, M["light"], par, tris=520, h=0.0085))
    objs.append(sculpt(f"{pre}_lens", lens, M["lamp"], par, tris=300, h=0.010))
    low = Shape(("add", Fn(lambda x, y, z: smax(np.abs(oev(x, y, z)) - F(0.012), np.maximum(np.abs(x) - F(0.46) + (z - F(0.40)) * F(0.6), np.abs(z - F(0.415)) - F(0.055)), 0.012), (-0.6, -1.72, 0.3), (0.6, -1.2, 0.5)), 0))
    low.warp(lambda d, x, y, z: (d + F(0.006) * (F(0.5) + F(0.5) * np.cos(z * 210))).astype(F))
    objs.append(sculpt(f"{pre}_intake", low, M["trim"], par, tris=520, h=0.012))
    lip = Shape(("add", Sweep([(-0.62, front_y(-0.62, 0.32) - 0.0, 0.315), (-0.34, front_y(-0.34, 0.32) - 0.02, 0.305), (0, front_y(0, 0.32) - 0.025, 0.30), (0.34, front_y(0.34, 0.32) - 0.02, 0.305), (0.62, front_y(0.62, 0.32), 0.315)], 0.055, 0.016, up=(0, 0, 1), n=20), 0))
    objs.append(sculpt(f"{pre}_lip", lip, M["accent"], par, tris=240, h=0.012))
    # tail: a full-width light bar in a black panel, plate, diffuser
    by = lambda x, z: -Shape(("add", Fn(lambda a, b, c: oev(a, -b, c), (-1, -2, 0), (1, 2, 2)), 0)).front(x, z, -1.9, 0.0, 800)  # noqa: E731
    bar = Shape(("add", Sweep([(x, by(x, 0.80) + 0.004, 0.80) for x in np.linspace(-0.66, 0.66, 11)], [0.018, 0.034, 0.024, 0.024, 0.034, 0.018], 0.018, up=(0, 1, 0), n=30), 0))
    objs.append(sculpt(f"{pre}_tail", bar, M["tail"], par, tris=420, h=0.0095))
    dif = Shape(("add", Box((0, by(0, 0.36) - 0.01, 0.36), (0.50, 0.040, 0.062), 0.02), 0))
    for x in (-0.24, -0.08, 0.08, 0.24):
        dif.add(Box((x, by(0, 0.36) + 0.02, 0.33), (0.010, 0.05, 0.05), 0.006), 0.006)
    objs.append(sculpt(f"{pre}_diff", dif, M["trim"], par, tris=420, h=0.012))
    plate = Shape(("add", Box((0, by(0, 0.60) + 0.006, 0.66), (0.17, 0.012, 0.045), 0.010), 0))
    objs.append(sculpt(f"{pre}_plate", plate, M["accent"], par, tris=120, h=0.010))
    # roof spoiler, mirrors, handles
    sp = Shape(("add", Sweep([(-0.55, 1.20, 1.516), (0, 1.27, 1.555), (0.55, 1.20, 1.516)], [0.13, 0.14, 0.13], 0.022, up=(0, 0.35, 1), n=16), 0))
    objs.append(sculpt(f"{pre}_spoiler", sp, M["gloss"], par, tris=300, h=0.014))
    mi = Shape()
    for d in (-1, 1):
        mi.add(Ell((d * 0.90, -0.50, 1.04), (0.085, 0.060, 0.062)))
        mi.add(Cone((d * 0.76, -0.47, 0.985), (d * 0.88, -0.49, 1.02), 0.022))
    objs.append(sculpt(f"{pre}_mirror", mi, M["paint"], par, tris=360, h=0.013))
    skin = lambda d, y, z: outer.ray((0, y, z), (d, 0, 0), 1.2, 900)  # noqa: E731
    ha = Shape().both(lambda d: Box(skin(d, 0.18, 0.84), (0.016, 0.085, 0.015), 0.012))
    objs.append(sculpt(f"{pre}_handle", ha, M["gloss"], par, tris=160, h=0.010))
    # door shut lines as fine inlays (a groove this thin would not survive the triangle budget) and dark wheel wells
    dl = Shape()
    for d in (-1, 1):
        door = [(-0.53, 0.93), (-0.56, 0.70), (-0.54, 0.47), (-0.42, 0.40), (0.15, 0.40), (0.30, 0.47), (0.35, 0.70), (0.35, 0.93)]
        dl.add(Sweep([skin(d, y, z) for y, z in door], 0.0085, 0.0045, up=(d, 0, 0), n=36))
    objs.append(sculpt(f"{pre}_shut", dl, M["trim"], par, tris=1100, h=0.0052))
    wl = Shape()
    for d in (-1, 1):
        for y in (WY0, WY1):
            wl.add(Lathe((d * 0.62, y, WR + 0.01), [(0, -0.10), (WR + 0.075, -0.10), (WR + 0.075, 0.12), (WR + 0.050, 0.12), (WR + 0.050, -0.07), (0, -0.07)], 0.0, SIDE if d > 0 else rot(0, -math.pi / 2, 0)))
    wl.cut(Box((0, 0, 1.28), (3, 3, 1.0)))
    objs.append(sculpt(f"{pre}_wells", wl, M["trim"], par, tris=900, h=0.015))
    # interior: seats, dash, wheel
    st = Shape()
    for x in (-0.30, 0.20):  # the driver nearer the middle: room for big hats beside the door
        st.add(Box((x, 0.18, 0.53), (0.22, 0.25, 0.085), 0.07), 0)
        st.add(Box((x, 0.45, 0.84), (0.205, 0.070, 0.30), 0.065, rot(-0.18, 0, 0)), 0.05)
        st.add(Box((x, 0.53, 1.18), (0.105, 0.045, 0.070), 0.04, rot(-0.18, 0, 0)), 0.02)
    st.add(Box((0, 0.98, 0.76), (0.56, 0.09, 0.24), 0.07, rot(-0.2, 0, 0)), 0)
    objs.append(sculpt(f"{pre}_seats", st, M["accent_seat"], par, tris=1200, h=0.018, cavity=0.4, reach=0.02))
    da = Shape(("add", Box((0, -0.58, 0.86), (0.62, 0.13, 0.10), 0.08), 0))
    objs.append(sculpt(f"{pre}_dash", da, M["cabin"], par, tris=240, h=0.018))
    objs.append(steering(pre, M, par, (0.20, -0.37, 1.00), 0.155, 1.05))
    for d in (-1, 1):
        for y, n in ((WY0, "f"), (WY1, "r")):
            objs += wheel(f"{pre}_w{n}{d}", M, par, d * WX, y, WR, 0.27, d)
    bake_ao(objs, rays=30, dist=0.40, strength=0.85, tint=(0.36, 0.36, 0.42))
    return sit({"scale": 0.335, "seat": [0.20, 0.16, 0.65], "rider": 0.62, "pose": pose(legs=(-1.50, 0.05), knee=(0.30, 0.30), head=(-0.12, 0))}, hands=((0.06, -0.29, 1.03), (0.34, -0.29, 1.03)))


# ------------------------------------------------------------------------------------------------ motorcycle


def motorcycle(M):
    """Cafe racer: long teardrop tank, stitched brown seat with a hump, big finned engine, low clip-on bars."""
    par = empty("car_motorcycle")
    pre = "car_motorcycle"
    FY, RY, WR = -0.70, 0.64, 0.345
    objs = []
    # tank with knee cut-outs
    t = Shape(("add", Sweep([(0, -0.45, 0.805), (0, -0.29, 0.850), (0, -0.09, 0.830), (0, 0.04, 0.775)], [0.095, 0.172, 0.145, 0.080], [0.080, 0.132, 0.112, 0.060], up=(0, 0, 1), n=20), 0))
    t.both(lambda d: Ell((d * 0.215, -0.05, 0.77), (0.085, 0.15, 0.10)), 0.05, "sub")
    t.cut(Box((0, 0, 1.72), (2, 2, 1)), 0.03)
    tail = Sweep([(0, 0.36, 0.825), (0, 0.52, 0.875), (0, 0.69, 0.865)], [0.105, 0.115, 0.050], [0.055, 0.072, 0.030], up=(0, 0, 1), n=14)
    t.add(tail, 0)
    fl = Shape(("add", Lathe((0, FY, WR), [(WR + 0.030, -0.088), (WR + 0.055, -0.060), (WR + 0.062, 0), (WR + 0.055, 0.060), (WR + 0.030, 0.088), (WR + 0.022, 0.082), (WR + 0.040, 0.045), (WR + 0.045, 0), (WR + 0.040, -0.045), (WR + 0.022, -0.082)], 0.003, SIDE), 0))
    fl.cut(Fn(lambda x, y, z: (-(z - F(WR)) + F(0.30) * np.abs(y - F(FY) - F(0.06)) - F(0.0)).astype(F), (-1, -2, 0), (1, 1, 2)), 0.02)
    rl = Shape(("add", Lathe((0, RY, WR), [(WR + 0.035, -0.108), (WR + 0.062, -0.072), (WR + 0.070, 0), (WR + 0.062, 0.072), (WR + 0.035, 0.108), (WR + 0.026, 0.100), (WR + 0.045, 0.054), (WR + 0.052, 0), (WR + 0.045, -0.054), (WR + 0.026, -0.100)], 0.003, SIDE), 0))
    rl.cut(Fn(lambda x, y, z: (-(z - F(WR)) + F(0.45) * np.abs(y - F(RY) - F(0.05)) + F(0.10)).astype(F), (-1, -2, 0), (1, 2, 2)), 0.02)
    for s in (fl, rl):
        t.ops += [("add", Fn(lambda x, y, z, s=s: smax(s.ops[0][1].ev(x, y, z), s.ops[1][1].ev(x, y, z), 0.02), s.ops[0][1].lo, s.ops[0][1].hi), 0)]
    objs.append(sculpt(f"{pre}_tank", t, M["paint"], par, tris=2400, h=0.0085))
    # racing stripe over tank and tail
    st = Shape()
    for y0, y1 in ((-0.45, 0.02), (0.47, 0.68)):
        pts = [t.ray((0, y, 0.78), (0, 0, 1), 0.4, 900) + v3((0, 0, -0.001)) for y in np.linspace(y0, y1, 8)]
        st.add(Sweep(pts, [0.030, 0.042, 0.042, 0.030], 0.0055, up=(0, 0, 1), n=18), 0)
    objs.append(sculpt(f"{pre}_stripe", st, M["accent"], par, tris=420, h=0.0055))
    seat = Shape(("add", Sweep([(0, -0.01, 0.785), (0, 0.18, 0.790), (0, 0.34, 0.820), (0, 0.395, 0.868)], [0.085, 0.120, 0.112, 0.070], [0.040, 0.048, 0.048, 0.034], up=(0, -0.2, 1), n=20), 0))
    seat.warp(lambda d, x, y, z: (d + F(0.0065) * gau(np.abs(np.sin(y * 58)), 0.16) * (z > 0.78)).astype(F))
    objs.append(sculpt(f"{pre}_seat", seat, M["accent_seat"], par, tris=800, h=0.0075, cavity=0.5, reach=0.012))
    # frame, swing arm, bars, pegs
    fr = Shape()
    for d in (-1, 1):
        fr.add(Sweep([(d * 0.035, -0.50, 0.76), (d * 0.085, -0.38, 0.50), (d * 0.105, -0.22, 0.25), (d * 0.105, 0.12, 0.23), (d * 0.095, 0.24, 0.42), (d * 0.085, 0.34, 0.72)], 0.0175, up=(d, 0, 0), n=30))
        fr.add(Sweep([(d * 0.075, 0.10, 0.76), (d * 0.080, 0.38, 0.78), (d * 0.060, 0.62, 0.82)], 0.0160, up=(d, 0, 0), n=12))
        fr.add(Sweep([(d * 0.095, 0.20, 0.36), (d * 0.110, 0.45, 0.345), (d * 0.110, RY, WR)], [0.026, 0.022, 0.024], up=(d, 0, 0), n=10))
        fr.add(Sweep([(d * 0.095, 0.27, 0.50), (d * 0.120, 0.24, 0.50), (d * 0.235, 0.22, 0.505)], 0.0150, up=(0, 0, 1), n=8))
        fr.add(Sweep([(d * 0.030, -0.500, 0.885), (d * 0.130, -0.480, 0.955), (d * 0.235, -0.380, 1.005), (d * 0.290, -0.270, 1.000)], 0.0145, up=(0, 0, 1), n=12))
    fr.add(Cone((-0.06, RY, WR), (0.06, RY, WR), 0.02))
    objs.append(sculpt(f"{pre}_frame", fr, M["trim"], par, tris=1700, h=0.0062))
    grip = Shape().both(lambda d: Cone((d * 0.262, -0.330, 1.004), (d * 0.318, -0.195, 0.992), 0.0235))
    grip.warp(lambda d, x, y, z: (d + F(0.002) * (F(0.5) + F(0.5) * np.cos(np.abs(x) * 420))).astype(F))
    objs.append(sculpt(f"{pre}_grip", grip, M["accent_seat"], par, tris=340, h=0.0048))
    # fork
    fk = Shape()
    for d in (-1, 1):
        fk.add(Cone((d * 0.072, FY, WR), (d * 0.072, -0.600, 0.60), 0.0290, 0.0290))
        fk.add(Cone((d * 0.072, -0.600, 0.60), (d * 0.072, -0.505, 0.880), 0.0185))
        fk.add(Cone((d * 0.105, 0.34, 0.72), (d * 0.118, 0.50, 0.40), 0.014))
    fk.add(Box((0, -0.515, 0.850), (0.098, 0.030, 0.016), 0.012, rot(0.38, 0, 0)), 0.004)
    fk.add(Box((0, -0.560, 0.720), (0.098, 0.030, 0.016), 0.012, rot(0.38, 0, 0)), 0.004)
    fk.add(Cone((-0.075, FY, WR), (0.075, FY, WR), 0.018))
    for d in (-1, 1):  # clocks
        fk.add(Lathe((d * 0.040, -0.560, 0.905), [(0, 0), (0.034, 0), (0.036, 0.030), (0, 0.030)], 0.003, rot(0.55, 0, 0)))
    objs.append(sculpt(f"{pre}_fork", fk, M["chrome"], par, tris=1300, h=0.0062))
    sr = Shape()
    for d in (-1, 1):
        a, b = v3((d * 0.105, 0.345, 0.71)), v3((d * 0.118, 0.495, 0.41))
        coil = []
        for i in range(48):
            q = a + (b - a) * (0.10 + 0.72 * i / 47)
            w = i * 0.72
            coil.append(q + v3((math.cos(w) * 0.027, math.sin(w) * 0.024, math.sin(w) * 0.012)))
        sr.add(Sweep(coil, 0.0062, up=(0, 0, 1), n=96))
    objs.append(sculpt(f"{pre}_spring", sr, M["accent"], par, tris=1300, h=0.0042))
    # engine: crankcase, leaning cylinder with fins, side covers
    en = Shape(("add", Box((0, -0.045, 0.335), (0.115, 0.175, 0.095), 0.06), 0))
    en.both(lambda d: Lathe((d * 0.108, -0.085, 0.335), [(0, -0.030), (0.084, -0.030), (0.084, 0.018), (0.066, 0.030), (0, 0.034)], 0.006, SIDE if d > 0 else rot(0, -math.pi / 2, 0)), 0.01)
    en.both(lambda d: Lathe((d * 0.108, 0.085, 0.345), [(0, -0.030), (0.058, -0.030), (0.058, 0.014), (0.045, 0.022), (0, 0.024)], 0.005, SIDE if d > 0 else rot(0, -math.pi / 2, 0)), 0.01)
    objs.append(sculpt(f"{pre}_engine", en, M["steel"], par, tris=900, h=0.0082))
    cy = Shape()
    R = rot(0.20, 0, 0)
    for i in range(7):
        q = v3((0, -0.085, 0.435)) + R @ v3((0, 0, 0.030 * i))
        cy.add(Box(q, (0.112 - 0.0035 * abs(i - 3), 0.098 - 0.003 * abs(i - 3), 0.0085), 0.006, R))
    cy.add(Box(v3((0, -0.085, 0.435)) + R @ v3((0, 0, 0.09)), (0.080, 0.070, 0.115), 0.02, R))
    objs.append(sculpt(f"{pre}_fins", cy, M["chrome"], par, tris=1100, h=0.0072, cavity=0.6, reach=0.012))
    # exhaust: header sweeps under the engine into a megaphone, both sides
    ex = Shape()
    for d in (-1, 1):
        ex.add(Sweep([(d * 0.060, -0.175, 0.545), (d * 0.090, -0.300, 0.470), (d * 0.125, -0.270, 0.275), (d * 0.150, -0.080, 0.205), (d * 0.165, 0.180, 0.225), (d * 0.175, 0.400, 0.275), (d * 0.185, 0.760, 0.350)], [0.0235, 0.0235, 0.0235, 0.0240, 0.0290, 0.0410, 0.0480], up=(d, 0, 0), n=44))
        ex.sub(Cone((d * 0.1845, 0.740, 0.3465), (d * 0.189, 0.90, 0.38), 0.036))
    objs.append(sculpt(f"{pre}_exhaust", ex, M["chrome"], par, tris=1300, h=0.0075))
    # headlight, bikini fairing, tail light
    hl = Shape(("add", Ell((0, -0.655, 0.800), (0.112, 0.105, 0.112)), 0))
    hl.cut(Box((0, 0.262, 0.800), (1, 1, 1), 0, rot(-0.10, 0, 0)), 0.004)
    hl.add(Torus((0, -0.735, 0.800), 0.092, (0.015, 0.018), rot(math.pi / 2 - 0.10, 0, 0)), 0.002)
    objs.append(sculpt(f"{pre}_shell", hl, M["chrome"], par, tris=560, h=0.0068))
    objs.append(sculpt(f"{pre}_beam", Shape(("add", Ell((0, -0.735, 0.800), (0.087, 0.034, 0.087)), 0)), M["light"], par, tris=200, h=0.0068))
    objs.append(sculpt(f"{pre}_tail", Shape(("add", Ell((0, 0.725, 0.835), (0.042, 0.022, 0.024)), 0)), M["tail"], par, tris=140, h=0.005))
    am = Shape()
    for d in (-1, 1):
        am.add(Ell((d * 0.155, -0.600, 0.790), (0.022, 0.026, 0.022)))
        am.add(Ell((d * 0.115, 0.660, 0.790), (0.020, 0.024, 0.020)))
    objs.append(sculpt(f"{pre}_amber", am, M["amber"], par, tris=260, h=0.005))
    for y, n, w in ((FY, "f", 0.150), (RY, "r", 0.190)):
        objs += wheel(f"{pre}_w{n}", M, par, 0, y, WR, w, 1, rim="chrome", spokes=14, thin=True, offset=0.36, tread=26)
    bake_ao(objs, rays=30, dist=0.18, strength=0.85, tint=(0.38, 0.36, 0.42))
    return sit({"scale": 0.57, "seat": [0, 0.09, 0.905], "rider": 0.68, "pose": pose(lean=0.46, head=(-0.50, 0.0))}, hands=((-0.292, -0.255, 1.012), (0.292, -0.255, 1.012)), feet=((-0.205, 0.225, 0.575), (0.205, 0.225, 0.575)))


RIDES = {"hotdog": hotdog, "hatchback": hatchback, "motorcycle": motorcycle}


def make(part):
    from garage import GARAGE
    return (RIDES | GARAGE)[part.split("_", 1)[1]](materials())
