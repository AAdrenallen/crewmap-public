"""The rest of the wardrobe: tops, trousers, skirts and shoes. Cut from the body's own shapes like wear.py."""
import math

import numpy as np

from body import KNEE, arm, arm_pts, leg_pts, torso
from sdf import Box, Cone, Ell, Fn, Prism, Shape, Sweep, Torus, bake_ao, box_zone, catmull, link, mesh_from, rot, sculpt, set_colors, settle, smax, ss, v3
from wear import F, cloth_paint, denim, fold, foot_outline, gau, on_front, pelvis, plane, rib_band, sleeve, toe_spring, trouser_leg

PI = math.pi
SIDES = ((-1, "legL"), (1, "legR"))
AO = dict(rays=28, dist=0.06, strength=0.8, tint=(0.42, 0.40, 0.50))


# ------------------------------------------------------------------------------------------------ tops


def shell(bn, room, hem, low=0.0, boxy=0.0):
    """Body of a top: the torso grown by `room`, a little more at the hem."""
    s = torso(bn)
    s.warp(lambda d, x, y, z: (d - F(room) - F(low) * ss(0.44, 0.37, z) - F(boxy) * gau(z - 0.43, 0.04)).astype(F))
    s.cut(plane(hem), 0.004)
    return s


def neck_hole(s, r=0.050, z=0.586, k=0.005, dy=0.0, front=0.0):
    s.sub(Cone((0, 0.014 + dy, z), (0, 0.010 + dy - front, 0.70), r, r * 1.5 + front), k)
    return s


def neck_ring(r=0.0515, z=0.590, drop=0.010, t=0.0052, h=0.0062, dy=0.012):
    """Collar band round the neck, lower at the front."""
    pts = [(math.sin(a) * r, dy - math.cos(a) * r * 1.04, z + drop * (0.5 - 0.5 * math.cos(a)) - drop) for a in np.linspace(0, 2 * PI, 21)]
    return Sweep(pts, t, h, up=(0, 0, 1), n=52)


def decal(name, field, inside, thick, material, parent, tris=300, h=0.0013, lo=None, hi=None, color=None):
    """A print: the garment's own surface raised by a hair inside a region (inside(x, y, z) < 0)."""
    s = field.copy()
    s.warp(lambda d, x, y, z: smax(d - F(thick), inside(x, y, z), 0.0008).astype(F))
    return sculpt(name, s, material, parent, tris=tris, h=h, lo=lo, hi=hi, color=color, keep=lambda P: field.at(P) > -0.0006)


def short_sleeve(pre, bn, d, material, piv, end=0.468, room=0.013, flare=0.004, band=None, rows=()):
    """Set-in short sleeve with a real opening; `band` puts a hem band in another material."""
    p = arm_pts(bn, d)
    s = Shape(("add", arm(bn, d, room), 0))
    s.warp(lambda dd, x, y, z: (dd - F(flare) * ss(end + 0.06, end, z) + F(0.0012) * gau(z - F(end + 0.0125), 0.0011) - F(0.0022) * gau(z - F(end + 0.040), 0.016) * np.sin(z * 300 + x * 60)).astype(F))
    s.cut(plane(end), 0.003)
    c = catmull(p, 30)
    e = c[np.argmin(abs(c[:, 2] - end))]
    r = arm(bn, d).ru[8] + room * 0.55 + flare * 0.7
    s.sub(Cone(e - v3((d * 0.004, 0, 0.03)), e + v3((-d * 0.002, 0, 0.020)), r), 0.003)
    par = piv["armL" if d < 0 else "armR"]
    out = [sculpt(f"{pre}_sleeve{d}", s, material, par, tris=1500, h=0.0021, color=cloth_paint, cavity=0.6)]
    for k, (z0, z1, m) in enumerate(rows or ([(end, end + 0.0125, band)] if band else [])):
        out.append(decal(f"{pre}_band{d}{k}", s, lambda x, y, z, z0=z0, z1=z1: np.maximum(F(z0 - 0.004) - z, z - F(z1)), 0.0011, m, par, tris=360, h=0.0017))
    return out


STAR = [(math.sin(i * PI / 5) * (0.0185 if i % 2 == 0 else 0.0082), math.cos(i * PI / 5) * (0.0185 if i % 2 == 0 else 0.0082) + 0.500) for i in range(10)]


def tee(bn, M, piv):
    pre = f"top_tee_B{bn}"
    s = neck_hole(shell(bn, 0.0115, 0.346, 0.004, 0.003))
    for d in (-1, 1):
        fold(s, on_front(s, [(d * 0.088, 0.515), (d * 0.066, 0.470), (d * 0.050, 0.440)]), 0.010, 0.0040, 0.016)
        fold(s, on_front(s, [(d * 0.092, 0.455), (d * 0.072, 0.415), (d * 0.058, 0.385)]), 0.010, 0.0040, 0.016)
    s.add(neck_ring(), 0.0015)
    s.warp(lambda d, x, y, z: (d + F(0.0012) * gau(z - 0.3585, 0.0011)).astype(F))
    body = sculpt(f"{pre}_body", s, M["top"], piv["root"], tris=3200, h=0.0021, color=cloth_paint, cavity=0.55)
    star = Prism(STAR, "y", -1, 1)
    decal(f"{pre}_star", s, lambda x, y, z: np.maximum(star.d2(x, z), y), 0.0013, M["top2"], piv["root"], tris=360, lo=(-0.03, -0.16, 0.47), hi=(0.03, -0.03, 0.53))
    sl = sum((short_sleeve(pre, bn, d, M["top"], piv) for d in (-1, 1)), [])
    bake_ao([body, *sl], **AO)
    settle([body, *sl])


def tank(bn, M, piv):
    pre = f"top_tank_B{bn}"
    base = shell(bn, 0.0085, 0.346, 0.0095)
    sh = float(arm_pts(bn, 1)[0][0])
    cuts = [Ell((d * (sh + 0.012), 0.004, 0.560), (0.052, 0.085, 0.082)) for d in (-1, 1)] + [Ell((0, -0.055, 0.602), (0.052, 0.062, 0.064)), Ell((0, 0.060, 0.612), (0.050, 0.060, 0.044)), Cone((0, 0.012, 0.590), (0, 0.012, 0.70), 0.049, 0.06)]

    def cut(x, y, z):
        d = cuts[0].ev(x, y, z)
        for c in cuts[1:]:
            d = np.minimum(d, c.ev(x, y, z))
        return d

    s = base.copy()
    s.warp(lambda d, x, y, z: (d + F(0.0009) * (F(0.5) + F(0.5) * np.cos(np.arctan2(y, x) * 64)) * (z < 0.60)).astype(F))
    s.warp(lambda d, x, y, z: smax(d, -cut(x, y, z), 0.002).astype(F))
    for d in (-1, 1):
        fold(s, on_front(s, [(d * 0.080, 0.455), (d * 0.062, 0.420), (d * 0.050, 0.390)]), 0.009, 0.0035, 0.014)
    body = sculpt(f"{pre}_body", s, M["top"], piv["root"], tris=3000, h=0.0021, color=cloth_paint, cavity=0.5)
    b = base.copy()
    b.warp(lambda d, x, y, z: smax(d - F(0.0018), np.maximum(cut(x, y, z) - F(0.0080), -cut(x, y, z) + F(0.0004)), 0.0016).astype(F))
    decal(f"{pre}_hem", base, lambda x, y, z: z - F(0.356), 0.0016, M["top2"], piv["root"], tris=700, h=0.0022)
    bind = sculpt(f"{pre}_bind", b, M["top2"], piv["root"], tris=1800, h=0.0019, keep=lambda P: base.at(P) > -0.001)
    bake_ao([body, bind], **AO)
    settle([body])


def sweater(bn, M, piv):
    """Chunky cable knit with a thick roll neck."""
    pre = f"top_sweater_B{bn}"
    s = torso(bn)
    s.warp(lambda d, x, y, z: (d - F(0.0170) - F(0.008) * gau(z - 0.415, 0.032)).astype(F))
    s.cut(plane(0.376), 0.012)

    def knit(d, x, y, z):
        a = np.arctan2(y, x)
        front = (y < 0) & (np.abs(x) < 0.064)
        rib = F(0.0026) * (np.abs(np.cos(a * 20)) - F(0.6)) * ~front
        dd = d - rib
        for x0 in (-0.040, 0.0, 0.040):  # two strands crossing over each other
            for ph in (0.0, PI):
                c = x - F(x0) - F(0.0075) * np.sin(z * F(118) + F(ph))
                over = F(0.0016) * np.cos(z * F(118) + F(ph))
                dd = np.minimum(dd, d - (F(0.0062) + over) * np.exp(-(c / F(0.0062)) ** 2) + F(0.0014) * (np.abs(x - F(x0)) > 0.0165)) if False else dd - (F(0.0052) + over) * np.exp(-(c / F(0.0066)) ** 2) * front
        dd = dd + F(0.0020) * gau(np.abs(np.abs(x) - F(0.020)), 0.0025) * front
        return (d + (dd - d) * ss(0.578, 0.552, z) * ss(0.384, 0.402, z)).astype(F)  # plain at neck and hem

    s.warp(knit)
    body = sculpt(f"{pre}_body", s, M["top"], piv["root"], tris=7600, h=0.0019, color=cloth_paint, cavity=0.75, reach=0.004)
    hem = rib_band(f"{pre}_hem", torso(bn), lambda z: v3((0, 0.004, z)), 0.348, 0.384, 26, M["top"], piv["root"], depth=0.0024, grow=0.0225)
    n = Shape()
    for z, r, t in ((0.594, 0.0625, 0.0170), (0.619, 0.0600, 0.0155)):
        pts = [(math.sin(a) * r, 0.008 - math.cos(a) * r * 1.06, z - 0.007 * (0.5 + 0.5 * math.cos(a))) for a in np.linspace(0, 2 * PI, 21)]
        n.add(Sweep(pts, t, t * 1.05, up=(0, 0, 1), n=52), 0.004)
    n.warp(lambda d, x, y, z: (d - F(0.0016) * (np.abs(np.cos(np.arctan2(y - F(0.008), x) * 18)) - F(0.6))).astype(F))
    neck = sculpt(f"{pre}_neck", n, M["top"], piv["root"], tris=2200, h=0.0020, color=cloth_paint, cavity=0.6)
    sl = sum((sleeve(pre, bn, d, M["top"], piv, room=0.0160) for d in (-1, 1)), [])
    bake_ao([body, hem, neck, *sl], **AO)
    settle([body, hem, neck, *sl])


def jersey(bn, M, piv):
    """Sports shirt: contrast V-neck, side panels, sleeve stripes and a big 10."""
    pre = f"top_jersey_B{bn}"
    s = neck_hole(shell(bn, 0.0140, 0.338, 0.006, 0.004), 0.051, 0.590)
    v = Prism([(-0.040, 0.640), (0.040, 0.640), (0.030, 0.575), (0.0, 0.536), (-0.030, 0.575)], "y", -0.3, 0.0, 0.0)
    s.sub(v, 0.003)
    for d in (-1, 1):
        fold(s, on_front(s, [(d * 0.092, 0.460), (d * 0.074, 0.418), (d * 0.060, 0.385)]), 0.011, 0.0042, 0.016)
    body = sculpt(f"{pre}_body", s, M["top"], piv["root"], tris=3400, h=0.0021, color=cloth_paint, cavity=0.55)
    full = shell(bn, 0.0140, 0.338, 0.006, 0.004)
    m = M["top2"]
    hole = Cone((0, 0.014, 0.590), (0, 0.010, 0.70), 0.051, 0.0765)

    def collar(x, y, z):
        e = np.minimum(v.ev(x, y, z), hole.ev(x, y, z))
        return np.maximum(e - F(0.0085), -e - F(0.0008))

    decal(f"{pre}_collar", full, collar, 0.0018, m, piv["root"], tris=900, h=0.0018, lo=(-0.08, -0.12, 0.52), hi=(0.08, 0.10, 0.64))
    decal(f"{pre}_hemband", s, lambda x, y, z: z - F(0.3485), 0.0012, m, piv["root"], tris=700, h=0.0022)
    for d in (-1, 1):
        decal(f"{pre}_side{d}", s, lambda x, y, z, d=d: np.maximum(np.abs(y - F(0.004)) - F(0.020) - F(0.05) * np.clip(F(0.50) - z, 0, 1), np.maximum(F(0.05) - x * d, np.maximum(z - F(0.515), F(0.350) - z))), 0.0012, m, piv["root"], tris=420, h=0.0021)
    one = Prism([(-0.0325, 0.4690), (-0.0245, 0.4830), (-0.0145, 0.4830), (-0.0145, 0.4150), (-0.0245, 0.4150), (-0.0245, 0.4690)], "y", -1, 1)

    def digits(x, y, z):
        zero = np.sqrt(((x - F(0.0125)) / F(0.0190)) ** 2 + ((z - F(0.449)) / F(0.0340)) ** 2 + F(1e-9))
        ring = np.maximum((zero - 1) * F(0.018), (F(0.50) - zero) * F(0.018))
        return np.maximum(np.minimum(one.d2(x, z), ring), y)

    decal(f"{pre}_ten", s, digits, 0.0014, m, piv["root"], tris=900, lo=(-0.05, -0.17, 0.40), hi=(0.05, -0.02, 0.50))
    sl = []
    for d in (-1, 1):
        sl += short_sleeve(pre, bn, d, M["top"], piv, end=0.452, room=0.0165, flare=0.007, rows=[(0.452, 0.464, m), (0.4720, 0.4770, m)])
    bake_ao([body, *sl], **AO)
    settle([body, *[x for x in sl if "sleeve" in x.name]])


# ------------------------------------------------------------------------------------------------ trousers


def thread(pre, par, lines, m, r=0.0012, tris=600, tag=""):
    t = Shape(*[("add", Sweep(p, r, r * 0.85, up=(0, -1, 0.01), n=3 * len(p)), 0) for p in lines])
    return sculpt(f"{pre}_thread{tag}", t, m, par, tris=tris, h=0.00075)


def leg_at(s, d):
    """Function (z, angle) -> point on a trouser leg; angle 0 = outside, -90° = front."""
    c = catmull(leg_pts(d), 40)[::-1]

    def at(z, a, out=0.0):
        o = v3((np.interp(z, c[:, 2], c[:, 0]), np.interp(z, c[:, 2], c[:, 1]), z))
        q = v3((d * math.cos(a), math.sin(a), 0))
        return s.ray(o, q, 0.16, 520) + q * out
    return at


def hollow(s, d, hem, r, up=0.012):
    c = catmull(leg_pts(d), 40)
    q = c[np.argmin(abs(c[:, 2] - hem))]
    s.sub(Cone((q[0], q[1], hem - 0.03), (q[0], q[1], hem + up), r, r * 0.96), 0.003)
    return s


def hips(pre, bn, M, piv, mat, grow, paint, fly=True, top=0.445):
    p = pelvis(bn, grow, top=top)

    def f(d, x, y, z):
        d = d - F(0.0022) * ss(top - 0.0245, top - 0.0225, z)
        if fly:
            d = d + F(0.0013) * gau(x, 0.0012) * (y < 0) * ss(0.345, 0.35, z)
        return d.astype(F)
    p.warp(f)
    return sculpt(f"{pre}_hips", p, mat, piv["root"], tris=1300, h=0.0023, color=paint, cavity=0.7, reach=0.003)


def pants(name, bn, M, piv, room, hem, *, mat="twill", grow=0.0055, wrinkles=1.0, paint=cloth_paint, shape=None, after=None, zone=0.03, tris=1700, hole=None, fly=True, hip=0.0062, dist=0.05, cavity=0.7, toe=False):
    """
    A pair of trousers. room: extra radius at ankle, shin, calf, knee, thigh, hip. shape(s, d) tailors the field of a
    leg; after(s, d, node) adds trims and returns the ones that take the garment's colour.
    """
    pre = f"bottom_{name}_B{bn}"
    m = M["b_" + mat]
    objs = [hips(pre, bn, M, piv, m, hip, paint, fly)]
    for d, n in SIDES:
        s = trouser_leg(bn, d, grow, room, hem, wrinkles)
        if shape:
            s.far = 0.065  # bells and balloons stand well off the leg
            shape(s, d)
        if toe:  # the hem breaks over the shoe instead of through it
            s.sub(Ell((d * 0.0575, -0.078, 0.008), (0.037, 0.056, 0.046)), 0.008)
        if hole:
            hollow(s, d, hem, hole)
        objs.append(sculpt(f"{pre}_leg{d}", s, m, piv[n], tris=tris, h=0.0021, zones=[(box_zone((-1, -1, 0), (1, 1, hem + zone)), 760)], color=paint, cavity=cavity, reach=0.004))
        if after:
            objs += after(pre, s, d, piv[n]) or []
    bake_ao(objs, rays=28, dist=dist, strength=0.72, tint=(0.40, 0.38, 0.46))
    settle(objs, 0.55)


def seam(s, a0=0.0, w=0.0011, depth=0.0013):
    pass


def band_groove(s, z, depth=0.0014):
    s.warp(lambda d, x, y, z_: (d + F(depth) * gau(z_ - F(z), 0.0011)).astype(F))


def joggers(bn, M, piv):
    def cuff(pre, s, d, par):
        c = catmull(leg_pts(d), 40)[::-1]
        ax = lambda z: v3((np.interp(z, c[:, 2], c[:, 0]), np.interp(z, c[:, 2], c[:, 1]), z))  # noqa: E731
        from body import leg_r
        base = Shape(("add", Sweep(leg_pts(d), leg_r(bn, 0.0235), up=(0, -1, 0), n=22), 0))
        out = [rib_band(f"{pre}_cuff{d}", base, ax, 0.058, 0.096, 14, M["b_knit"], par, depth=0.0018, grow=0.0050)]
        if d > 0:
            for sg in (-1, 1):
                q = pelvis(bn, 0.0070)
                sculpt(f"{pre}_cord{sg}", Shape(("add", Sweep([(sg * 0.004, q.front(sg * 0.004, 0.425) - 0.002, 0.425), (sg * 0.011, q.front(sg * 0.011, 0.385) - 0.004, 0.385), (sg * 0.013, q.front(sg * 0.013, 0.335) - 0.006, 0.340)], 0.0030, up=(0, -1, 0), n=16), 0)), M["bottom2t"], piv["root"], tris=200, h=0.0011)
        return out
    pants("joggers", bn, M, piv, [0.004, 0.0150, 0.0165, 0.0150, 0.0090, 0.0020], 0.086, mat="knit", wrinkles=1.35, after=cuff, fly=False)


def cargo(bn, M, piv):
    def pocket(pre, s, d, par):
        at = leg_at(s, d)
        c = at(0.226, -0.35)
        R = rot(0, 0, d * -0.35)
        b = Shape(("add", Box(c + v3((d * 0.0035, -0.001, -0.004)), (0.0110, 0.0270, 0.0290), 0.007, R), 0))
        b.add(Box(c + v3((d * 0.0065, -0.002, 0.0215)), (0.0100, 0.0295, 0.0085), 0.004, R), 0.0008)
        b.warp(lambda dd, x, y, z: (dd + F(0.0014) * gau(z - F(c[2] - 0.004), 0.0014)).astype(F))
        out = [sculpt(f"{pre}_pocket{d}", b, M["b_ripstop"], par, tris=700, h=0.0019, color=cloth_paint, cavity=0.6)]
        sn = Shape(*[("add", Ell(c + v3((d * 0.0165, -0.002 + sy * 0.017, 0.0185)), (0.0026, 0.0034, 0.0034)), 0) for sy in (-1, 1)])
        sculpt(f"{pre}_snap{d}", sn, M["metal"], par, tris=120, h=0.001)
        return out

    def knee(s, d):
        band_groove(s, KNEE + 0.022)
        band_groove(s, KNEE - 0.030)
        s.warp(lambda dd, x, y, z: (dd + F(0.0045) * gau(z - 0.050, 0.004)).astype(F))
    pants("cargo", bn, M, piv, [0.0125, 0.0120, 0.0125, 0.0125, 0.0080, 0.0015], 0.034, mat="ripstop", shape=knee, after=pocket, hole=0.030)


def wedge(z0, amount, p=1.0):
    """Extra width growing from height z0 to the floor."""
    def f(s, d):
        s.warp(lambda dd, x, y, z: (dd - F(amount) * np.clip((F(z0) - z) / F(z0 - 0.02), 0, 1) ** F(p)).astype(F))
    return f


def stitched(hem, m, front=True):
    def f(pre, s, d, par):
        at = leg_at(s, d)
        L = [[at(z, -0.30) for z in np.linspace(hem + 0.010, 0.335, 13)], [at(hem + 0.009, a) for a in np.linspace(0, 2 * PI, 25)]]
        if front:
            L.append([at(z, a) for z, a in ((0.352, -1.02), (0.333, -0.92), (0.322, -0.68), (0.320, -0.42))])
        thread(pre, par, L, m, tag=str(d), tris=800)
    return f


def bootcut(bn, M, piv):
    pants("bootcut", bn, M, piv, [0.0060, 0.0040, 0.0030, 0.0030, 0.0025, 0.0010], 0.024, mat="denim", paint=denim, wrinkles=0.4, shape=wedge(KNEE, 0.0200), after=stitched(0.024, M["bottom2"]), hole=0.040, toe=True)


def flares(bn, M, piv):
    def bell(s, d):
        cx = 0.058 * d

        def f(dd, x, y, z):
            t = np.clip((F(0.185) - z) / F(0.165), 0, 1)
            a = np.arctan2(y - F(0.004), x - F(cx))
            return (dd - F(0.050) * t ** F(1.7) * (1 + F(0.09) * np.cos(a * 7 + F(0.6)))).astype(F)
        s.warp(f)
    pants("flares", bn, M, piv, [0.003, 0.0025, 0.0025, 0.0030, 0.0025, 0.0010], 0.022, mat="knit", wrinkles=0.2, shape=bell, hole=0.062, fly=False, dist=0.08, toe=True)


def palazzo(bn, M, piv):
    def flute(s, d):
        cx = 0.060 * d

        def f(dd, x, y, z):
            t = np.clip((F(0.360) - z) / F(0.34), 0, 1)
            a = np.arctan2(y - F(0.002), x - F(cx))
            return (dd - F(0.046) * t - F(0.0048) * t * np.cos(a * 9)).astype(F)
        s.warp(f)
        s.cut(Fn(lambda x, y, z, d=d: (F(0.004) - x * F(d)).astype(F), (-1, -1, 0), (1, 1, 1)), 0.006)
    pants("palazzo", bn, M, piv, [0.010, 0.008, 0.006, 0.006, 0.006, 0.0030], 0.020, mat="knit", wrinkles=0.0, shape=flute, hole=0.060, fly=False, dist=0.08, tris=2600, toe=True)


def skinny(bn, M, piv):
    def rip(s, d):
        for z, w in ((KNEE + 0.012, 0.018), (KNEE - 0.006, 0.021), (KNEE - 0.024, 0.015)):
            s.sub(Ell((0.058 * d, -0.052, z), (w, 0.030, 0.0062)), 0.0015)

    def frays(pre, s, d, par):
        t = Shape()
        for i, z in enumerate(np.linspace(KNEE - 0.026, KNEE + 0.015, 9)):
            w = 0.017
            y = -0.0445 - 0.0025 * math.cos(i)
            t.add(Sweep([(0.058 * d - w, y + 0.006, z), (0.058 * d, y - 0.0015, z + 0.0012 * math.sin(i * 2.2)), (0.058 * d + w, y + 0.006, z)], 0.0011, up=(0, -1, 0), n=9), 0)
        sculpt(f"{pre}_fray{d}", t, M["white"], par, tris=420, h=0.0008)
        knee = Shape(('add', Ell((0.058 * d, -0.010, KNEE - 0.004), (0.028, 0.0305, 0.036)), 0), ('add', Cone((0.0575 * d, 0.007, 0.085), (0.057 * d, 0.008, 0.050), 0.0245, 0.0225), 0))
        sculpt(f"{pre}_skin{d}", knee, M["skin"], par, tris=520, h=0.0020)
        band = decal(f"{pre}_roll{d}", s, lambda x, y, z: np.maximum(z - F(0.083), F(0.070) - z), 0.0032, M["b_denim"], par, tris=360, h=0.0018)
        stitched(0.085, M["bottom2"])(pre, s, d, par)
        return [band]
    pants("skinny", bn, M, piv, [0.0012, 0.0010, 0.0010, 0.0014, 0.0014, 0.0008], 0.071, mat="denim", paint=denim, grow=0.0042, wrinkles=0.35, shape=rip, after=frays, hole=0.0265)


def baggy(bn, M, piv):
    def rolls(s, d):
        cx = 0.060 * d

        def f(dd, x, y, z):
            a = np.arctan2(y, x - F(cx))
            q = z + F(0.006) * np.sin(a * 2 + F(d))
            return (dd - F(0.0095) * (np.abs(np.sin(q * F(118))) - F(0.4)) * ss(0.125, 0.055, z)).astype(F)
        s.warp(f)
        s.cut(Fn(lambda x, y, z, d=d: (F(0.0015) - x * F(d)).astype(F), (-1, -1, 0), (1, 1, 1)), 0.006)
    pants("baggy", bn, M, piv, [0.0270, 0.0250, 0.0240, 0.0230, 0.0140, 0.0030], 0.018, mat="denim", paint=denim, wrinkles=1.1, shape=rolls, after=stitched(0.018, M["bottom2"]), hole=0.045, toe=True)


def leggings(bn, M, piv):
    def flat(s, d):
        cx = 0.058 * d

        def f(dd, x, y, z):  # a raised flatlock seam winding down the inner front
            a = np.arctan2(y, (x - F(cx)) * F(d))
            return (dd - F(0.0013) * gau(np.sin((a + F(1.9) + (z - F(0.2)) * F(4.5)) / 2) * F(0.06), 0.0016)).astype(F)
        s.warp(f)
    pants("leggings", bn, M, piv, [0.0, 0.0, 0.0, 0.0, 0.0, 0.0], 0.052, mat="sheen", grow=0.0030, wrinkles=0.0, shape=flat, fly=False, hip=0.0045)


def overalls(bn, M, piv):
    def rollup(pre, s, d, par):
        stitched(0.090, M["bottom2"], front=False)(pre, s, d, par)
        return [decal(f"{pre}_roll{d}", s, lambda x, y, z: z - F(0.078), 0.0055, M["b_denim"], par, tris=500, h=0.0020), decal(f"{pre}_rollb{d}", s, lambda x, y, z: z - F(0.062), 0.0085, M["b_denim"], par, tris=420, h=0.0020)]
    pants("overalls", bn, M, piv, [0.0095, 0.0090, 0.0100, 0.0115, 0.0145, 0.0165], 0.046, mat="denim", paint=denim, after=rollup, hole=0.031, hip=0.0105)
    pre = f"bottom_overalls_B{bn}"
    t = torso(bn)
    t.both(lambda d: Ell((d * 0.050, 0.003, 0.352), (0.056, 0.060, 0.044)), 0.022)
    # clear of a thick top at the bib (kit.ts tucks the top's hem in), then running in under the trousers at the hips
    t.warp(lambda d, x, y, z: (d - F(0.0275) + F(0.0120) * ss(0.436, 0.388, z) + F(0.0085) * ss(0.388, 0.345, z)).astype(F))
    w = 0.050 if bn != "broad" else 0.058
    sh = t.copy()

    def cutout(x, y, z):
        ax = np.abs(x)
        # bib: its sides sweep out into the waist, without a corner
        side = F(w + 0.003) + F(0.085) * np.clip((F(0.478) - z) / F(0.053), 0, 1) ** 2
        f = np.maximum(np.maximum((ax - side) * F(0.7), z - F(0.520)), np.maximum(y - F(0.03), F(0.41) - z))
        low = np.maximum(z - F(0.427), F(0.338) - z)  # waist, all round
        strap = np.abs(ax - (F(w) - F(0.010) - F(0.10) * np.clip(z - F(0.50), 0, 1) * (y > 0.0))) - F(0.0095)
        strap = np.maximum(strap, F(0.41) - z)
        strap = np.where(y < 0.0, np.maximum(strap, F(0.49) - z), strap)
        return np.minimum(np.minimum(f, low), strap)

    def cloth(d, x, y, z):
        return smax(smax(d, -(d + F(0.0060)), 0.001), cutout(x, y, z), 0.002).astype(F)
    sh.warp(cloth)
    o = sculpt(f"{pre}_bib", sh, M["b_denim"], piv["root"], tris=4200, h=0.0022, color=denim, cavity=0.5)
    pk = decal(f"{pre}_pouch", t, lambda x, y, z: np.maximum(np.maximum(np.abs(x) - F(0.026), np.abs(z - F(0.468)) - F(0.022)), y), 0.0036, M["b_denim"], piv["root"], tris=420, h=0.0018, lo=(-0.04, -0.2, 0.43), hi=(0.04, -0.02, 0.50))
    yb = lambda x, z: t.front(x, z)  # noqa: E731
    thread(pre, piv["root"], [[(x, yb(x, z) - 0.0040, z) for x, z in ((-0.023, 0.487), (-0.023, 0.450), (0, 0.4485), (0.023, 0.450), (0.023, 0.487))], [(x, yb(x, 0.514) - 0.0005, 0.514) for x in np.linspace(-w + 0.004, w - 0.004, 7)]], M["bottom2"], tag="bib")
    bk = Shape()
    for d in (-1, 1):
        q = v3((d * (w - 0.010), yb(d * (w - 0.010), 0.512) - 0.002, 0.512))
        bk.add(Torus(q, (0.0098, 0.0080), 0.0021, rot(PI / 2, 0, 0)))
        bk.add(Ell(q + v3((0, -0.001, -0.012)), (0.0052, 0.0030, 0.0052)))
        for z in (0.398, 0.412):
            bk.add(Ell((d * 0.0, 0, 0), 0.0001)) if False else None
    sculpt(f"{pre}_buckle", bk, M["gold"], piv["root"], tris=700, h=0.0010)
    bake_ao([o, pk], **AO)
    settle([o, pk], 0.55)


def capri(bn, M, piv):
    def slit(s, d):
        band_groove(s, 0.134)
        s.sub(Box((d * 0.108, 0.002, 0.120), (0.030, 0.0042, 0.016), 0.002), 0.002)

    def button(pre, s, d, par):
        q = leg_at(s, d)(0.1405, -0.10)
        sculpt(f"{pre}_btn{d}", Shape(("add", Ell(q, (0.0026, 0.0048, 0.0048)), 0)), M["bottom2t"], par, tris=80, h=0.0011)
    pants("capri", bn, M, piv, [0.006, 0.0062, 0.0062, 0.0050, 0.0035, 0.0010], 0.118, mat="twill", wrinkles=0.5, shape=slit, after=button, hole=0.037)


def harem(bn, M, piv):
    def balloon(s, d):
        def f(dd, x, y, z):
            t = np.clip((z - F(0.085)) / F(0.27), 0, 1)
            a = np.arctan2(y, x - F(0.058 * d))
            puff = np.maximum(np.sin(t * F(PI)), 0) ** F(0.75)
            return (dd - F(0.031) * puff - F(0.0038) * np.cos(a * 11) * puff * (1 - t * F(0.6))).astype(F)
        s.warp(f)
        s.cut(Fn(lambda x, y, z, d=d: (F(-0.008) - x * F(d)).astype(F), (-1, -1, 0), (1, 1, 1)), 0.008)

    def band(pre, s, d, par):
        c = catmull(leg_pts(d), 40)[::-1]
        from body import leg_r
        base = Shape(("add", Sweep(leg_pts(d), leg_r(bn, 0.0235), up=(0, -1, 0), n=22), 0))
        return [rib_band(f"{pre}_cuff{d}", base, lambda z: v3((np.interp(z, c[:, 2], c[:, 0]), np.interp(z, c[:, 2], c[:, 1]), z)), 0.050, 0.094, 13, M["b_knit"], par, depth=0.0022, grow=0.0052)]
    pants("harem", bn, M, piv, [0.0050, 0.0060, 0.0060, 0.0060, 0.0060, 0.0040], 0.080, mat="knit", wrinkles=0.0, shape=balloon, after=band, fly=False, tris=2400, dist=0.03, cavity=0.15)
    pre = f"bottom_harem_B{bn}"  # dropped crotch and a sash
    dr = Shape(("add", Ell((0, 0.002, 0.318), (0.070, 0.070, 0.088)), 0))
    dr.warp(lambda d, x, y, z: (d - F(0.0030) * np.cos(np.abs(x) * F(230) + z * F(40))).astype(F))
    a = sculpt(f"{pre}_drape", dr, M["b_knit"], piv["skirt"], tris=900, h=0.0030, color=cloth_paint, cavity=0.5)
    settle([a], 0.55)


def chinos(bn, M, piv):
    def press(s, d):
        s.warp(lambda dd, x, y, z: (dd - F(0.0042) * gau(x - F(0.058 * d), 0.0050) * ss(0.335, 0.300, z)).astype(F))
        s.warp(lambda dd, x, y, z: (dd - F(0.0030) * ss(0.0705, 0.0690, z)).astype(F))

    def welt(pre, s, d, par):
        at = leg_at(s, d)
        t = Shape(("add", Sweep([at(0.352, -0.80), at(0.330, -0.52), at(0.310, -0.30)], 0.0030, 0.0016, up=(d * 0.7, -0.7, 0), n=12), 0))
        thread(pre, par, [[at(z, a) for z, a in ((0.345, -0.90), (0.324, -0.62), (0.304, -0.40))], [at(0.0745, a) for a in np.linspace(0, 2 * PI, 25)]], M["bottom2"], tag=str(d), tris=420)
        return [sculpt(f"{pre}_welt{d}", t, M["b_twill"], par, tris=160, h=0.0012, color=lambda P, N: np.full((len(P), 3), 0.86))]
    pants("chinos", bn, M, piv, [0.0050, 0.0050, 0.0050, 0.0050, 0.0040, 0.0010], 0.050, mat="twill", wrinkles=0.45, shape=press, after=welt, hole=0.0285)


def bikeshorts(bn, M, piv):
    m = M["bottom2t"]

    def panel(pre, s, d, par):
        decal(f"{pre}_panel{d}", s, lambda x, y, z: np.maximum(np.abs(y + F(0.002)) - F(0.0175), np.maximum(F(0.060) - x * F(d), F(0.2620) - z)), 0.0009, m, par, tris=420, h=0.0018)
        decal(f"{pre}_grip{d}", s, lambda x, y, z: z - F(0.2585), 0.0016, m, par, tris=420, h=0.0018)
    pants("bikeshorts", bn, M, piv, [0, 0, 0, 0, 0.0005, 0.0005], 0.248, mat="sheen", grow=0.0034, wrinkles=0.0, after=panel, fly=False, hip=0.0048)


def boardshorts(bn, M, piv):
    m = M["bottom2t"]

    def bands(pre, s, d, par):
        for k, (z0, z1) in enumerate(((0.2060, 0.2230), (0.2275, 0.2320))):
            decal(f"{pre}_band{d}{k}", s, lambda x, y, z, z0=z0, z1=z1: np.maximum(F(z0) - z, z - F(z1)), 0.0010, m, par, tris=620, h=0.0018)
        if d > 0:
            q = pelvis(bn, 0.0070)
            for sg in (-1, 1):
                sculpt(f"{pre}_cord{sg}", Shape(("add", Sweep([(sg * 0.004, q.front(sg * 0.004, 0.425) - 0.002, 0.425), (sg * 0.011, q.front(sg * 0.011, 0.385) - 0.004, 0.385), (sg * 0.014, q.front(sg * 0.013, 0.335) - 0.006, 0.335)], 0.0028, up=(0, -1, 0), n=16), 0)), M["white"], piv["root"], tris=200, h=0.0011)
    pants("boardshorts", bn, M, piv, [0.013, 0.013, 0.0150, 0.0170, 0.0110, 0.0015], 0.188, mat="twill", wrinkles=0.3, after=bands, hole=0.0465)


def cutoffs(bn, M, piv):
    def fringe(pre, s, d, par):
        at = leg_at(s, d)
        t = Shape()
        n = 34
        for i in range(n):
            a = 2 * PI * i / n
            q = at(0.2835, a, -0.0025)
            L = 0.011 + 0.006 * math.sin(i * 2.7) ** 2
            t.add(Sweep([q, q + v3((math.sin(i * 1.7) * 0.0016, 0, -L * 0.55)), q + v3((math.sin(i * 2.9) * 0.0034, math.cos(i * 1.3) * 0.002, -L))], [0.0013, 0.0011, 0.0005], up=(0, -1, 0.01), n=6), 0)
        for a0 in (-1.15,):  # pocket bag below the hem
            q = at(0.290, a0)
            t.add(Box(q + v3((0, 0.0035, -0.016)), (0.0135, 0.0022, 0.0165), 0.002, rot(0, 0, d * 0.4)), 0.001)
        sculpt(f"{pre}_fray{d}", t, M["white"], par, tris=1000, h=0.0010)
        stitched(0.300, M["bottom2"])(pre, s, d, par)
    pants("cutoffs", bn, M, piv, [0.006, 0.006, 0.006, 0.0070, 0.0050, 0.0010], 0.283, mat="denim", paint=denim, wrinkles=0.2, after=fringe, hole=0.049 if bn != "curvy" else 0.052)


# ------------------------------------------------------------------------------------------------ skirts


def skirt_mesh(name, bn, hem, flare, wave, mat, parent, cols=168, rows=14, top=0.428, grow=0.0050, thick=0.0035, shade=None):
    """
    Skirt as a regular strip: waist follows the body, the hem stands off by `flare`; wave(a, t) in -1..1 folds it
    (t: 0 waist, 1 hem). Inside and hem edge included, so it has thickness from below.
    """
    body = pelvis(bn, grow, top=0.47, low=0.30)
    A = np.linspace(0, 2 * PI, cols, endpoint=False)
    dirs = [(math.cos(a), math.sin(a), 0) for a in A]
    T = np.linspace(0, 1, rows)
    rings, col = [], []
    hipz = 0.372
    for t in T:
        z = top + (hem - top) * t
        zz = max(z, hipz)
        R = np.linalg.norm(body.rays((0, 0.004, zz), dirs, 0.25, 500) - v3((0, 0.004, zz)), axis=1)
        u = max(0.0, (0.354 - z) / (0.354 - hem))  # hangs clear of a top's hem before it opens
        w = np.array([wave(a, t) for a in A]) * min(1.0, u * 3)
        rings.append([(q[0] * (r + flare * u ** 1.15 + v), 0.004 + q[1] * (r + flare * u ** 1.15 + v), z) for q, r, v in zip(dirs, R, w)])
        col.append(np.clip(0.80 + (w - w.min()) / max(1e-6, np.ptp(w)) * 0.20, 0, 1) if np.ptp(w) > 1e-6 else np.ones(cols))
    outer = np.array(rings)
    c = np.array([0, 0.004, 0])
    shrink = lambda ring, k: ring - (ring - c) * [1, 1, 0] / np.maximum(np.linalg.norm((ring - c)[:, :2], axis=1, keepdims=True), 1e-6) * k  # noqa: E731
    seq = [*outer, shrink(outer[-1], thick * 0.5) - [0, 0, thick * 0.5], shrink(outer[-1], thick), shrink(outer[max(0, rows - 5)], thick)]
    cc = [*col, col[-1] * 0.8, col[-1] * 0.5, col[-1] * 0.35]
    P = np.vstack(seq)
    C = np.repeat(np.concatenate(cc)[:, None], 3, 1)
    if shade is not None:
        C = C * shade(P, np.tile(A, len(seq)))
    faces = []
    for j in range(len(seq) - 1):
        for i in range(cols):
            p, q = j * cols + i, j * cols + (i + 1) % cols
            faces += [(p, p + cols, q + cols), (p, q + cols, q)]
    me = mesh_from(name, P, faces, mat)
    for f in me.polygons:
        f.use_smooth = True
    if sum(float(np.cross(P[f[1]] - P[f[0]], P[f[2]] - P[f[0]]) @ ((P[f[0]] - c) * [1, 1, 0])) for f in faces[:cols]) < 0:
        me.flip_normals()
    set_colors(me, C)
    return link(name, me, parent)


def stripe_mesh(name, skirt_obj, cols, rows, z0, z1, mat, parent):
    """A band lying on a finished skirt between two heights."""
    from sdf import coords, normals_of
    P, N = coords(skirt_obj.data)[:cols * rows].reshape(rows, cols, 3), normals_of(skirt_obj.data)[:cols * rows].reshape(rows, cols, 3)
    zs = P[:, 0, 2]
    out = []
    for z in np.linspace(z1, z0, 3):
        j = int(np.clip(np.searchsorted(-zs, -z) - 1, 0, rows - 2))
        t = (zs[j] - z) / (zs[j] - zs[j + 1])
        out.append(P[j] * (1 - t) + P[j + 1] * t + (N[j] * (1 - t) + N[j + 1] * t) * 0.0009)
    V = np.vstack(out)
    faces = []
    for j in range(2):
        for i in range(cols):
            p, q = j * cols + i, j * cols + (i + 1) % cols
            faces += [(p, p + cols, q + cols), (p, q + cols, q)]
    f = faces[0]
    if np.cross(V[f[1]] - V[f[0]], V[f[2]] - V[f[0]]) @ N[rows - 2, 0] < 0:
        faces = [g[::-1] for g in faces]
    me = mesh_from(name, V, faces, mat)
    for g in me.polygons:
        g.use_smooth = True
    return link(name, me, parent)


def waistband(pre, bn, M, piv, mat, z0=0.408, z1=0.430, grow=0.0070):
    b = pelvis(bn, grow, top=z1, low=z0)
    return sculpt(f"{pre}_waist", b, mat, piv["skirt"], tris=600, h=0.0024, color=cloth_paint)


def under(pre, bn, M, piv, mat):
    """Short lining, so a lifted hem never shows a gap."""
    return sculpt(f"{pre}_lining", pelvis(bn, 0.0040, top=0.42, low=0.318), mat, piv["root"], tris=400, h=0.0034, color=lambda P, N: np.full((len(P), 3), 0.45))


def skirt(bn, M, piv):
    """Skater skirt: a wide circle falling into soft round flutes."""
    pre = f"bottom_skirt_B{bn}"
    m = M["b_twill"]
    a = skirt_mesh(f"{pre}_skirt", bn, 0.258, 0.056, lambda a, t: 0.0125 * t ** 1.4 * math.cos(a * 11 + 0.5), m, piv["skirt"])
    b = waistband(pre, bn, M, piv, m)
    under(pre, bn, M, piv, m)
    bake_ao([a, b], rays=24, dist=0.07, strength=0.7, tint=(0.42, 0.40, 0.48))
    settle([a, b])


def pleated(bn, M, piv):
    """Smooth yoke, crisp knife pleats all round to the knee, contrast stripe at the hem."""
    pre = f"bottom_pleated_B{bn}"
    m = M["b_twill"]
    n = 24

    def saw(a, t):
        u = (a * n / (2 * PI)) % 1
        return 0.0135 * ss(0.30, 0.46, t) * ((u if u < 0.8 else (1 - u) * 4) - 0.4) * (0.7 + 0.5 * t)
    a = skirt_mesh(f"{pre}_skirt", bn, 0.196, 0.036, saw, m, piv["skirt"], cols=n * 10, rows=12)
    b = waistband(pre, bn, M, piv, m)
    under(pre, bn, M, piv, m)
    st = stripe_mesh(f"{pre}_stripe", a, n * 10, 14, 0.205, 0.216, M["bottom2t"], piv["skirt"])
    # the stripe rides on the skirt's own surface
    del st
    bake_ao([a, b], rays=24, dist=0.07, strength=0.7, tint=(0.42, 0.40, 0.48))
    settle([a, b])


def kilt(bn, M, piv):
    """Tartan: flat front apron, fringed edge and gold pin, box pleats round the back, leather side straps."""
    pre = f"bottom_kilt_B{bn}"
    m = M["b_tartan"]

    def box(a, t):
        front = abs(((a + PI / 2 + PI) % (2 * PI)) - PI)  # 0 = front
        k = ss(0.75, 1.0, front) * ss(0.25, 0.45, t)
        return 0.0095 * k * max(-0.6, min(0.6, 1.6 * math.cos(a * 16)))

    def plaid(P, a):
        u, z = a * 26 / (2 * PI) * 1.0, (P[:, 2] - 0.18) / 0.0235
        def lines(q, w, k):
            f = np.abs((q % 1) - 0.5)
            return 1 - k * (f < w)
        c = lines(u, 0.20, 0.38) * lines(z, 0.20, 0.38)
        c = c * lines(u + 0.5, 0.045, 0.45) * lines(z + 0.5, 0.045, 0.45)
        return np.repeat(c[:, None], 3, 1)
    a = skirt_mesh(f"{pre}_skirt", bn, 0.198, 0.030, box, m, piv["skirt"], cols=288, rows=30, shade=plaid)
    waistband(pre, bn, M, piv, M["leather"], 0.410, 0.430, 0.0072)
    under(pre, bn, M, piv, m)
    fld = pelvis(bn, 0.0100, top=0.47, low=0.30)
    ed = Shape()
    x0 = 0.046
    for i, z in enumerate(np.linspace(0.206, 0.395, 26)):
        u = max(0.0, (0.354 - z) / (0.354 - 0.198))
        y = min(fld.front(x0, max(z, 0.372)) or -0.08, 0) - 0.030 * u ** 1.15 - 0.0015
        ed.add(Sweep([(x0 - 0.002, y, z), (x0 + 0.010, y + 0.001, z - 0.001)], [0.0017, 0.0010], up=(0, -1, 0), n=4), 0.0004)
        if i == 7:
            pin = (x0 - 0.010, y - 0.003, z)
    sculpt(f"{pre}_fringe", ed, M["bottom2t"], piv["skirt"], tris=800, h=0.0010)
    p = v3(pin)
    g = Shape(("add", Sweep([p + v3((0, 0, 0.020)), p + v3((0.003, -0.001, 0)), p - v3((0, 0, 0.020))], 0.0016, up=(0, -1, 0), n=9), 0))
    g.add(Sweep([p + v3((0, 0, 0.020)), p + v3((-0.006, -0.001, 0.004)), p - v3((0, 0, 0.020))], 0.0014, up=(0, -1, 0), n=9))
    g.add(Ell(p + v3((0, 0, 0.021)), 0.0040))
    st = Shape()
    for d in (-1, 1):
        for z in (0.398, 0.374):
            q = fld.ray((0, 0.004, z), (d, -0.45, 0), 0.25, 500)
            st.add(Sweep([q + v3((-d * 0.010, -0.018, 0)), q + v3((d * 0.002, 0, 0)), q + v3((d * 0.003, 0.020, 0))], 0.0050, 0.0018, up=(d, -0.45, 0), n=9), 0)
            g.add(Torus(q + v3((d * 0.002, -0.001, 0)), (0.0062, 0.0058), 0.0015, rot(PI / 2, 0, d * 1.1)))
    sculpt(f"{pre}_strap", st, M["leather"], piv["skirt"], tris=420, h=0.0014)
    sculpt(f"{pre}_pin", g, M["gold"], piv["skirt"], tris=700, h=0.0009)
    bake_ao([a], rays=20, dist=0.07, strength=0.6, tint=(0.42, 0.40, 0.48))
    settle([a], 0.7)


# ------------------------------------------------------------------------------------------------ shoes


def sole(pre, d, par, m, top=0.022, grow=0.003, spring=True, tread=0.0014, freq=520, low=None, z0=0.0005, r=0.005, tris=900, extra=None):
    """Sole following the foot, toe spring and tread; `low` = (height, colour) paints the outsole."""
    cx = d * 0.0575
    base = Prism(foot_outline(cx, d, grow), "z", z0, top, r)
    lift = (lambda y, z: toe_spring(y, z)) if spring else (lambda y, z: z)
    s = Shape(("add", Fn(lambda x, y, z: base.ev(x, y, lift(y, z)), base.lo, base.hi + v3((0, 0, 0.012))), 0))
    if tread:
        s.warp(lambda dd, x, y, z: (dd + F(tread) * ss(0.0045, 0.003, lift(y, z)) * (F(0.5) + F(0.5) * np.cos(y * F(freq))) ** 2).astype(F))
    if extra:
        extra(s, cx)

    def paint(P, N):
        if not low:
            return np.ones((len(P), 3))
        k = ss(low[0] + 0.001, low[0] - 0.001, lift(P[:, 1], P[:, 2]))[:, None]
        return 1 - k * (1 - np.array([low[1]]))
    return sculpt(f"{pre}_sole{d}", s, m, par, tris=tris, h=0.0016, color=paint, soft=0.7)


def lace(u, cx, ys, w0=0.0125, t=0.0024, up=(0, -0.32, 1), z0=0.03):
    s = Shape()
    for i, (y, k) in enumerate(ys):
        pts = [u.ray(v3((cx + q * (w0 + 0.0007 * i), y - 0.0030 * q * (1 if i % 2 else -1), k)), up, 0.10, 400) + v3((0, -0.0004, 0.0012)) for q in np.linspace(-1, 1, 7)]
        s.add(Sweep(pts, t, t * 0.8, up=(0, -0.3, 1), n=13), 0)
    return s


def boots(M, piv):
    pre = "shoes_boots"
    objs = []
    for d, n in SIDES:
        cx = d * 0.0575
        objs.append(sole(pre, d, piv[n], M["shoe2"], top=0.026, grow=0.0050, tread=0.0050, freq=330, tris=1300, extra=lambda s, cx: s.sub(Box((cx, 0.0065, 0.003), (0.05, 0.010, 0.0075), 0.003), 0.003)))
        u = Shape(("add", Ell((cx, -0.060, 0.034), (0.0285, 0.034, 0.0295)), 0))
        u.add(Ell((cx, -0.018, 0.042), (0.0250, 0.044, 0.034)), 0.02).add(Ell((cx, 0.012, 0.048), (0.0255, 0.031, 0.038)), 0.016)
        u.add(Cone((cx, 0.010, 0.055), (cx, 0.007, 0.099), 0.0285, 0.0345), 0.012)
        u.cut(plane(0.020), 0.002)
        u.warp(lambda dd, x, y, z: (dd + F(0.0015) * gau(z - F(0.034), 0.0012) * (y > -0.045) + F(0.0015) * gau(np.sqrt(((y + F(0.062)) / F(0.034)) ** 2 + ((z - F(0.030)) / F(0.036)) ** 2) - 1, 0.034) * (y < -0.036)).astype(F))
        b = sculpt(f"{pre}_upper{d}", u, M["shoe"], piv[n], tris=1700, h=0.0017, cavity=0.7, reach=0.003, soft=0.8)
        c = Shape(("add", Torus((cx, 0.007, 0.102), (0.0300, 0.0315), (0.0075, 0.0095), rot(0.05, 0, 0)), 0))  # padded collar
        c.warp(lambda dd, x, y, z: (dd + F(0.0012) * gau(np.sin(np.arctan2(y - F(0.008), x - F(cx)) * 7), 0.16)).astype(F))
        t = lace(u, cx, [(-0.046, 0.030), (-0.036, 0.034), (-0.0275, 0.040)], up=(0, -0.45, 1))
        for z in (0.070, 0.082, 0.093):
            t.add(Sweep([v3((cx + q * 0.0125, u.front(cx + q * 0.0125, z) - 0.0012, z + 0.003 * q)) for q in np.linspace(-1, 1, 5)], 0.0023, up=(0, -1, 0), n=9), 0)
        t.add(Torus((cx, 0.0405, 0.108), (0.0070, 0.0095), 0.0024, rot(PI / 2, 0, 0)))
        hk = Shape(*[("add", Ell((cx + q * 0.0145, u.front(cx + q * 0.0145, z) - 0.0012, z), 0.0030), 0) for q in (-1, 1) for z in (0.070, 0.082, 0.093)])
        objs += [b, sculpt(f"{pre}_collar{d}", c, M["shoe"], piv[n], tris=700, h=0.0016, color=lambda P, N: np.full((len(P), 3), 0.80)), sculpt(f"{pre}_lace{d}", t, M["shoe2"], piv[n], tris=800, h=0.0011)]
        sculpt(f"{pre}_hook{d}", hk, M["metal"], piv[n], tris=260, h=0.0010)
    bake_ao(objs, rays=26, dist=0.03, strength=0.7, tint=(0.42, 0.42, 0.5))


def bare_foot(cx, d):
    """Foot with a real big toe and four small ones."""
    u = Shape(("add", Ell((cx, -0.030, 0.026), (0.0215, 0.046, 0.0165)), 0))
    u.add(Ell((cx, 0.014, 0.030), (0.0185, 0.024, 0.0215)), 0.014).add(Cone((cx, 0.012, 0.035), (cx, 0.009, 0.075), 0.0195, 0.0225), 0.012)
    for i, (x, y, r) in enumerate(((-0.0150, -0.0800, 0.0082), (-0.0035, -0.0810, 0.0062), (0.0060, -0.0780, 0.0058), (0.0140, -0.0725, 0.0054), (0.0208, -0.0650, 0.0049))):
        u.add(Cone((cx + d * x * 0.92, y + 0.022, 0.0225), (cx + d * x, y, 0.0195), r * 0.96, r), 0.0035)
    u.cut(plane(0.0135), 0.003)
    return u


def sandals(M, piv):
    pre = "shoes_sandals"
    objs = []
    for d, n in SIDES:
        cx = d * 0.0575
        objs.append(sole(pre, d, piv[n], M["shoe2"], top=0.0165, grow=0.0025, spring=False, tread=0.0012, r=0.004))
        fb = Shape(("add", Prism(foot_outline(cx, d, 0.0005), "z", 0.0150, 0.0185, 0.0015), 0))
        u = bare_foot(cx, d)
        objs += [sculpt(f"{pre}_bed{d}", fb, M["leather"], piv[n], tris=360, h=0.0014), sculpt(f"{pre}_foot{d}", u, M["skin"], piv[n], tris=1700, h=0.0014, soft=0.8)]
        s = Shape()
        for y, w in ((-0.052, 0.0098), (-0.029, 0.0088)):
            pts = [(cx - 0.0245, y, 0.0165)] + [u.ray((cx, y, 0.018), (math.cos(a), 0, math.sin(a)), 0.05, 300) + v3((0, 0, 0.0010)) for a in np.linspace(PI * 0.92, PI * 0.08, 9)] + [(cx + 0.0245, y, 0.0165)]
            s.add(Sweep(pts, w, 0.0026, up=lambda q: q - [cx, y, 0.012], n=30), 0)
        ank = [u.ray((cx, 0.010, 0.056 + 0.004 * math.sin(a)), (math.sin(a), math.cos(a), 0), 0.06, 300) + v3((math.sin(a), math.cos(a), 0)) * 0.0032 for a in np.linspace(0, 2 * PI, 17)]
        s.add(Sweep(ank, 0.0062, 0.0024, up=lambda q: (q - [cx, 0.010, 0]) * [1, 1, 0], n=40), 0)
        for sd in (-1, 1):
            s.add(Sweep([(cx + sd * 0.0205, 0.018, 0.0170), (cx + sd * 0.0215, 0.016, 0.036), (cx + sd * 0.0215, 0.011, 0.056)], 0.0058, 0.0022, up=(sd, 0, 0), n=10), 0.001)
        objs.append(sculpt(f"{pre}_strap{d}", s, M["shoe"], piv[n], tris=1300, h=0.0014))
        q = u.ray((cx, 0.010, 0.056), (d, -0.2, 0), 0.06, 300)
        sculpt(f"{pre}_buckle{d}", Shape(("add", Torus(q + v3((d * 0.0022, 0, 0)), (0.0062, 0.0055), 0.0014, rot(PI / 2, 0, PI / 2)), 0)), M["gold"], piv[n], tris=160, h=0.0009)
    bake_ao(objs, rays=26, dist=0.03, strength=0.7, tint=(0.42, 0.38, 0.42))


def hightops(M, piv):
    pre = "shoes_hightops"
    objs = []
    for d, n in SIDES:
        cx = d * 0.0575

        def stripe(s, cx):
            s.warp(lambda dd, x, y, z: (dd - F(0.0010) * (np.abs(z - F(0.0145)) < 0.0024)).astype(F))
        objs.append(sole(pre, d, piv[n], M["rubber"], top=0.0215, grow=0.0025, spring=False, tread=0.0010, low=None, extra=stripe))
        u = Shape(("add", Ell((cx, -0.058, 0.026), (0.0255, 0.031, 0.0240)), 0))
        u.add(Ell((cx, -0.018, 0.034), (0.0230, 0.044, 0.030)), 0.02).add(Ell((cx, 0.012, 0.042), (0.0235, 0.029, 0.034)), 0.016)
        u.add(Cone((cx, 0.012, 0.050), (cx, 0.006, 0.128), 0.0275, 0.0400), 0.014)
        u.cut(plane(0.017), 0.002).cut(plane(0.128, False), 0.003)
        u.sub(Cone((cx, 0.006, 0.118), (cx, 0.004, 0.16), 0.0310, 0.0380), 0.003)
        u.warp(lambda dd, x, y, z: (dd + F(0.0013) * gau(np.sin(z * F(210)), 0.10) * (y > 0.032) + F(0.0014) * gau(np.abs(x - F(cx)) - F(0.0135), 0.0012) * (y < -0.012) * (z > 0.045)).astype(F))
        b = sculpt(f"{pre}_upper{d}", u, M["shoe"], piv[n], tris=1900, h=0.0017, cavity=0.6, reach=0.003)
        t = lace(u, cx, [(-0.047, 0.026), (-0.038, 0.030), (-0.029, 0.036)], 0.0115)
        for i, z in enumerate((0.064, 0.074, 0.084, 0.117)):
            t.add(Sweep([v3((cx + q * 0.0120, u.front(cx + q * 0.0120, z) - 0.0012, z + 0.0035 * q * (1 if i % 2 else -1))) for q in np.linspace(-1, 1, 5)], 0.0023, up=(0, -1, 0), n=9), 0)
        strap = [u.ray((cx, 0.006, 0.100), (math.sin(q), -math.cos(q), 0), 0.07, 300) + v3((math.sin(q), -math.cos(q), 0)) * 0.0010 for q in np.linspace(-2.7, 2.7, 23)]
        t.add(Sweep(strap, 0.0085, 0.0024, up=lambda q, cx=cx: (q - [cx, 0.006, 0]) * [1, 1, 0], n=68), 0)
        t.add(Box((cx, 0.0405, 0.056), (0.0105, 0.0034, 0.016), 0.0030, rot(-0.06, 0, 0)), 0)
        objs += [b, sculpt(f"{pre}_trim{d}", t, M["shoe2"], piv[n], tris=1300, h=0.0011)]
    bake_ao(objs, rays=26, dist=0.03, strength=0.7, tint=(0.42, 0.42, 0.5))


def loafers(M, piv):
    pre = "shoes_loafers"
    objs = []
    for d, n in SIDES:
        cx = d * 0.0575
        objs.append(sole(pre, d, piv[n], M["shoe2"], top=0.0130, grow=0.0015, tread=0, z0=0.0035, r=0.003, tris=700))
        hl = Shape(("add", Prism([(x, y) for x, y in foot_outline(cx, d, 0.0010) if y > 0.004], "z", 0.0003, 0.0130, 0.0025), 0))
        u = Shape(("add", Ell((cx, -0.062, 0.0205), (0.0235, 0.036, 0.0175)), 0))
        u.add(Ell((cx, -0.022, 0.0265), (0.0220, 0.042, 0.0235)), 0.018).add(Ell((cx, 0.012, 0.030), (0.0220, 0.029, 0.0260)), 0.014)
        u.cut(plane(0.0115), 0.002)
        u.sub(Ell((cx, 0.012, 0.062), (0.0195, 0.036, 0.0300)), 0.003)

        def moc(dd, x, y, z):
            q = np.sqrt(((x - F(cx)) / F(0.0165)) ** 2 + ((y + F(0.048)) / F(0.037)) ** 2 + F(1e-9))
            return (dd - F(0.0022) * gau(q - 1, 0.075) * (z > 0.022) * (y < -0.020) + F(0.0010) * gau(q - F(1.14), 0.045) * (z > 0.02) * (y < -0.02)).astype(F)
        u.warp(moc)
        st = [(cx - 0.0225, -0.024, 0.021)] + [u.ray((cx, -0.026, 0.020), (math.cos(a), 0, math.sin(a)), 0.05, 300) + v3((0, 0, 0.0006)) for a in np.linspace(PI * 0.90, PI * 0.10, 9)] + [(cx + 0.0225, -0.024, 0.021)]
        sp = Shape(("add", Sweep(st, 0.0085, 0.0022, up=lambda q: q - [cx, -0.026, 0.012], n=30), 0))
        top = st[5]
        sp.sub(Ell(top + v3((0, 0, 0.0018)), (0.0072, 0.0030, 0.0028)), 0.001)
        objs += [sculpt(f"{pre}_heel{d}", hl, M["shoe2"], piv[n], tris=260, h=0.0015), sculpt(f"{pre}_upper{d}", u, M["shoeg"], piv[n], tris=1900, h=0.0015, cavity=0.6, reach=0.003, soft=0.8), sculpt(f"{pre}_strap{d}", sp, M["shoeg"], piv[n], tris=520, h=0.0013, color=lambda P, N: np.full((len(P), 3), 0.82))]
    bake_ao(objs, rays=26, dist=0.03, strength=0.7, tint=(0.42, 0.38, 0.42))


def clogs(M, piv):
    pre = "shoes_clogs"
    objs = []
    for d, n in SIDES:
        cx = d * 0.0575
        objs.append(sole(pre, d, piv[n], M["shoe2"], top=0.0330, grow=0.0050, tread=0, r=0.008, tris=900, extra=lambda s, cx: s.sub(Cone((cx - 0.06, -0.012, -0.004), (cx + 0.06, -0.012, -0.004), 0.0165), 0.005)))
        u = Shape(("add", Ell((cx, -0.052, 0.040), (0.0310, 0.043, 0.0290)), 0))
        u.add(Ell((cx, -0.022, 0.044), (0.0270, 0.034, 0.0290)), 0.02)
        u.cut(plane(0.030), 0.003)
        u.sub(Ell((cx, 0.030, 0.058), (0.0215, 0.052, 0.0340)), 0.004)
        for q in (-1, 0, 1):
            p = u.ray((cx, -0.050 + 0.004 * abs(q), 0.040), (q * 0.0135, 0, 0.026), 0.06, 300)
            u.sub(Ell(p, (0.0030, 0.0125, 0.0050), rot(0, 0, q * 0.32)), 0.001)
        st = [(cx - 0.0275, -0.012, 0.050), (cx - 0.0265, 0.018, 0.053), (cx - 0.015, 0.0425, 0.055), (cx, 0.0485, 0.0555), (cx + 0.015, 0.0425, 0.055), (cx + 0.0265, 0.018, 0.053), (cx + 0.0275, -0.012, 0.050)]
        s = Shape(("add", Sweep(st, 0.0075, 0.0030, up=lambda q: (q - [cx, 0, 0]) * [1, 1, 0], n=34), 0))
        objs += [sculpt(f"{pre}_upper{d}", u, M["shoe"], piv[n], tris=2000, h=0.0016, cavity=0.7, reach=0.003), sculpt(f"{pre}_strap{d}", s, M["shoe"], piv[n], tris=480, h=0.0015, color=lambda P, N: np.full((len(P), 3), 0.86)),
                 sculpt(f"{pre}_foot{d}", Shape(("add", Ell((cx, 0.004, 0.044), (0.0190, 0.036, 0.0190)), 0), ("add", Cone((cx, 0.012, 0.045), (cx, 0.009, 0.082), 0.0195, 0.0220), 0.012)), M["white"], piv[n], tris=360, h=0.0022)]
    bake_ao(objs, rays=26, dist=0.03, strength=0.7, tint=(0.42, 0.42, 0.5))


def slippers(M, piv):
    """Bunny slippers."""
    pre = "shoes_slippers"
    objs = []
    for d, n in SIDES:
        cx = d * 0.0580
        objs.append(sole(pre, d, piv[n], M["shoe2"], top=0.0110, grow=0.0035, tread=0, r=0.004, tris=500))
        u = Shape(("add", Ell((cx, -0.050, 0.032), (0.0335, 0.046, 0.0300)), 0))
        u.add(Ell((cx, 0.004, 0.030), (0.0290, 0.040, 0.0250)), 0.018)
        u.cut(plane(0.0085), 0.003)
        u.add(Torus((cx, 0.012, 0.056), (0.0250, 0.0275), (0.0100, 0.0095), rot(0.16, 0, 0)), 0.006)
        u.warp(lambda dd, x, y, z: (dd - F(0.0012) * np.sin(x * F(430)) * np.sin(y * F(430) + z * F(300)) * np.sin(z * F(430))).astype(F))
        ears, pink = Shape(), Shape()
        for q in (-1, 1):
            b = v3((cx + q * 0.0125, -0.044, 0.056))
            ears.add(Sweep([b, b + v3((q * 0.004, 0.010, 0.030)), b + v3((q * 0.010, 0.024, 0.052))], [0.0095, 0.0125, 0.0060], [0.0050, 0.0052, 0.0034], up=(0, -1, 0.4), n=14), 0)
            pink.add(Sweep([b + v3((0, -0.0040, 0.006)), b + v3((q * 0.004, 0.0062, 0.030)), b + v3((q * 0.009, 0.0205, 0.047))], [0.0050, 0.0075, 0.0030], [0.0022, 0.0022, 0.0016], up=(0, -1, 0.4), n=12), 0)
        eye, nose = Shape(), Shape()
        for q in (-1, 1):
            p = u.ray((cx, -0.050, 0.030), (q * 0.40, -0.62, 0.46), 0.07, 300)
            eye.add(Ell(p, 0.0044))
        p = u.ray((cx, -0.050, 0.030), (0, -0.80, 0.22), 0.07, 300)
        nose.add(Ell(p, (0.0058, 0.0040, 0.0042)))
        pink.ops += nose.ops
        objs += [sculpt(f"{pre}_body{d}", u, M["shoef"], piv[n], tris=2600, h=0.0016, cavity=0.5, reach=0.003), sculpt(f"{pre}_ear{d}", ears, M["shoef"], piv[n], tris=620, h=0.0014)]
        sculpt(f"{pre}_pink{d}", pink, M["pink"], piv[n], tris=420, h=0.0012)
        sculpt(f"{pre}_eye{d}", eye, M["ink"], piv[n], tris=160, h=0.0011)
    bake_ao(objs, rays=26, dist=0.03, strength=0.6, tint=(0.50, 0.46, 0.52))


TOPS = {"tee": tee, "tank": tank, "sweater": sweater, "jersey": jersey}
BOTTOMS = {"joggers": joggers, "cargo": cargo, "bootcut": bootcut, "skinny": skinny, "baggy": baggy, "leggings": leggings, "overalls": overalls, "capri": capri, "flares": flares, "harem": harem, "chinos": chinos, "bikeshorts": bikeshorts, "boardshorts": boardshorts, "cutoffs": cutoffs, "palazzo": palazzo, "skirt": skirt, "pleated": pleated, "kilt": kilt}
SHOES = {"boots": boots, "sandals": sandals, "hightops": hightops, "loafers": loafers, "clogs": clogs, "slippers": slippers}
