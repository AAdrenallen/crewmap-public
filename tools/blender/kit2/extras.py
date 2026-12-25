"""Hats, glasses and accessories. One clear idea each, sitting on the head or body they are worn on."""
import math

import numpy as np

from body import torso
from head import EX, EYE_R, EZ, MOUTH_Z, ST, cranium, place_eye
from sdf import Box, Cone, Ell, Fn, Lathe, Prism, Shape, Sweep, Torus, bake_ao, box_zone, catmull, link, mesh_from, patch, rot, sculpt, set_colors, settle, smax, smin, ss, unit, v3
from wear import F, cloth_paint, gau, plane

PI = math.pi
TILT = rot(-0.27, 0, 0)  # hats sit lower at the back
HC = v3((0, 0.012, 0.880))
RX, RY = 0.186, 0.191  # inner size of a hat at the band


def h(p):
    """Hat space (origin at the band, z up out of the head) to sculpt space."""
    return HC + TILT @ v3(p)


def local(x, y, z):
    R = TILT.astype(F)
    px, py, pz = x - F(HC[0]), y - F(HC[1]), z - F(HC[2])
    return px, R[1, 1] * py + R[2, 1] * pz, R[1, 2] * py + R[2, 2] * pz


def hat_fn(f, r=0.36, z0=-0.12, z1=0.40):
    """Field written in hat space f(u, v, w)."""
    return Fn(lambda x, y, z: f(*local(x, y, z)).astype(F), HC - [r, r, -z0 + 0.10], HC + [r, r, z1])


def ering(u, v, ax=RX, ay=RY):
    """Signed distance-like to the elliptic cylinder of the band."""
    return (np.sqrt((u / F(ax)) ** 2 + (v / F(ay)) ** 2 + F(1e-9)) - 1) * F((ax + ay) / 2)


def dome(top, ax=RX, ay=RY, flat=2.0, low=0.0, pinch=None):
    """Rounded crown: superellipsoid of height `top` over the band, open below `low`."""
    def f(u, v, w):
        q = ((np.abs(u) / F(ax)) ** F(2) + (np.abs(v) / F(ay)) ** F(2)) ** F(flat / 2) + (np.maximum(w, 0) / F(top)) ** F(flat)
        d = (np.maximum(q, F(1e-9)) ** F(1 / flat) - 1) * F(min(ax, top) * 0.9)
        if pinch is not None:
            d = d + pinch(u, v, w)
        return smax(d, F(low) - w, 0.005)
    return f


def brim(zs, plan, t=0.0045, inner=0.004):
    """Sheet of thickness t along zs(u, v), inside plan(u, v) < 0, open where the head goes."""
    def f(u, v, w):
        d = np.abs(w - zs(u, v)) - F(t)
        return smax(smax(d, plan(u, v), F(t) * 1.6), -(ering(u, v) + F(inner)), 0.002)
    return f


def panels(n=6, depth=0.0016, z=0.02, off=0.0):
    def f(d, x, y, z_):
        u, v, w = local(x, y, z_)
        a = np.arctan2(v, u) * F(n / 2) + F(off)
        return (d + F(depth) * gau(np.sin(a) * np.sqrt(u * u + v * v), 0.0035) * (w > F(z))).astype(F)
    return f


def hat(name, s, m, piv, tris=3000, h_=0.0026, tag="body", **k):
    return sculpt(f"hat_{name}_{tag}", s, m, piv["head"], tris=tris, h=h_, **k)


def finish(objs, dist=0.05, main=None):
    bake_ao(objs, rays=26, dist=dist, strength=0.75, tint=(0.42, 0.38, 0.46))
    settle(main or objs[:1], 0.6)


def band_of(z0, z1, grow, ax=RX, ay=RY, r=0.002, taper=0.0):
    zm, zh = (z0 + z1) / 2, (z1 - z0) / 2
    return hat_fn(lambda u, v, w: smax(np.abs(ering(u, v, ax, ay) + F(taper) * (w - F(z0))) - F(grow), np.abs(w - F(zm)) - F(zh), r))


# ------------------------------------------------------------------------------------------------ hats


def cap(M, piv, name="cap", back=False):
    sg = 1 if back else -1
    s = Shape(("add", hat_fn(dome(0.128, flat=2.25)), 0))
    s.warp(panels(6, off=0.0))
    if back:  # the adjuster opening shows on the forehead
        s.sub(Ell(h((0, -0.19, 0.012)), (0.052, 0.05, 0.030), TILT), 0.004)
    a = hat(name, s, M["hat"], piv, 3400, color=cloth_paint, cavity=0.5)

    def zs(u, v):
        t = np.clip((v * F(sg) - F(0.10)) / F(0.2), 0, 1)
        return F(0.006) - F(1.55) * u * u - F(0.020) * t
    plan = lambda u, v: (np.sqrt((u / F(0.128)) ** 2 + ((v - F(sg * 0.166)) / F(0.166)) ** 2 + F(1e-9)) - 1) * F(0.13)  # noqa: E731
    b = Shape(("add", hat_fn(brim(zs, plan, 0.0042)), 0))

    def stitch(d, x, y, z):
        u, v, _ = local(x, y, z)
        q = np.sqrt((u / F(0.128)) ** 2 + ((v - F(sg * 0.166)) / F(0.166)) ** 2 + F(1e-9))
        return (d + F(0.0010) * (gau(q - F(0.90), 0.012) + gau(q - F(0.78), 0.012))).astype(F)
    b.warp(stitch)
    c = hat(name, b, M["hat"], piv, 1500, 0.0022, "brim", cavity=0.5, color=lambda P, N: np.full((len(P), 3), 0.94))
    t = Shape(("add", Ell(h((0, 0, 0.130)), (0.0125, 0.0125, 0.0075), TILT), 0))
    ey = Shape()
    top = Shape(("add", hat_fn(dome(0.128, flat=2.25)), 0))
    for i in range(6):
        an = PI / 6 + i * PI / 3
        q = top.ray(h((0, 0, 0.03)), TILT @ v3((math.cos(an), math.sin(an), 0.62)), 0.3, 700)
        ey.add(Torus(q, 0.0050, 0.0018, rot(-0.27 + math.cos(an + PI / 2) * -0.9, math.cos(an) * 0.95, 0)))
    if back:
        ey.add(Sweep([h((-0.052, -0.186, 0.004)), h((0, -0.199, 0.004)), h((0.052, -0.186, 0.004))], 0.0085, 0.0025, up=(0, -1, 0), n=14))
    else:  # a small patch badge
        q = top.front(0, HC[2] + 0.050)
        t.add(Box((0, q - 0.0005, HC[2] + 0.050), (0.024, 0.0030, 0.0165), 0.003, rot(-0.42, 0, 0)), 0)
    d = hat(name, t, M["hat2"], piv, 420, 0.0018, "badge")
    e = hat(name, ey, M["hat2"], piv, 700, 0.0013, "eyelet")
    finish([a, c, d, e], main=[a, c])


def back_cap(M, piv):
    cap(M, piv, "backCap", True)


def bucket(M, piv):
    """Soft crown, floppy stitched brim all round."""
    s = Shape(("add", hat_fn(dome(0.118, 0.182, 0.187, flat=3.6)), 0))

    def skirt(u, v, w):
        e = ering(u, v)
        z = F(0.012) - F(0.95) * np.maximum(e, 0) - F(0.007) * np.sin(np.arctan2(v, u) * 3 + F(0.6))
        return smax(smax(np.abs(w - z) - F(0.0055), e - F(0.066), 0.006), -(e + F(0.006)), 0.002)
    s.add(hat_fn(skirt), 0.010)

    def stitch(d, x, y, z):
        u, v, w = local(x, y, z)
        e = ering(u, v)
        rows = sum(gau(e - F(k), 0.0013) for k in (0.014, 0.027, 0.040, 0.053)) * (w < 0.016)
        return (d + F(0.0013) * rows + F(0.0014) * gau(np.sin(np.arctan2(v, u)) * F(0.15), 0.002) * (w > 0.03)).astype(F)
    s.warp(stitch)
    a = hat("bucket", s, M["hat"], piv, 4600, color=cloth_paint, cavity=0.6)
    b = hat("bucket", Shape(("add", band_of(0.016, 0.040, 0.0055), 0)), M["hat2"], piv, 700, tag="band")
    finish([a, b])


def tuque(M, piv):
    """Stocking cap: plush cuff, long crown flopping to one side, big pom-pom."""
    s = Shape(("add", hat_fn(dome(0.118)), 0))
    s.add(Sweep([h((0, 0.0, 0.070)), h((0.035, 0.030, 0.135)), h((0.120, 0.055, 0.150)), h((0.190, 0.050, 0.095))], [0.120, 0.082, 0.050, 0.024], up=(0, 1, 0), n=26), 0.05)

    def ribs(d, x, y, z):
        u, v, w = local(x, y, z)
        return (d - F(0.0030) * (np.abs(np.cos(np.arctan2(v, u) * 16)) - F(0.6)) * ss(0.16, 0.07, w)).astype(F)
    s.warp(ribs)
    a = hat("tuque", s, M["hat"], piv, 4200, cavity=0.6, reach=0.006)

    def fur(f):
        return lambda d, x, y, z: (d - F(0.0030) * (np.sin(x * F(f)) * np.sin(y * F(f * 1.1) + z * F(90)) + np.sin(z * F(f * 0.9) + x * F(70)) * F(0.7))).astype(F)
    c = Shape(("add", hat_fn(lambda u, v, w: (np.sqrt((ering(u, v) / F(0.0185)) ** 2 + ((w - F(0.014)) / F(0.0270)) ** 2 + F(1e-9)) - 1) * F(0.0185)), 0)).warp(fur(230))
    p = Shape(("add", Ell(h((0.205, 0.048, 0.062)), 0.040), 0)).warp(fur(210))
    b = hat("tuque", c, M["hat2f"], piv, 3400, tag="cuff", cavity=0.5, reach=0.006)
    q = hat("tuque", p, M["hat2f"], piv, 1600, tag="pom", cavity=0.5, reach=0.006)
    finish([a, b, q])


def crown(M, piv):
    """One flared gold band rising into five points with orbs, gems between, a velvet cushion inside."""
    lift = 0.068  # worn on top of the hair

    def wall(u, v, w):
        a = np.arctan2(v, u) + F(PI / 2)
        q = F(1.0) + F(0.42) * (w - F(lift))
        e = ering(u / q, v / q, 0.160, 0.164)
        tip = F(lift + 0.036) + F(0.058) * np.abs(np.cos(a * 2.5)) ** F(2.2)
        return smax(np.abs(e) - F(0.0048), smax(w - tip, F(lift) - w, 0.003), 0.0035)
    s = Shape(("add", hat_fn(wall), 0))
    for z in (lift + 0.004, lift + 0.028):
        s.add(hat_fn(lambda u, v, w, z=z: (np.sqrt((ering(u, v, 0.160 * (1 + 0.42 * (z - lift)), 0.164 * (1 + 0.42 * (z - lift))) / F(0.0078)) ** 2 + ((w - F(z)) / F(0.0050)) ** 2 + F(1e-9)) - 1) * F(0.005)), 0.002)
    a = hat("crown", s, M["gold"], piv, 4600, 0.0022)
    orb, gem = Shape(), Shape()
    for i in range(5):
        an = -PI / 2 + i * 2 * PI / 5
        q = 1 + 0.42 * 0.098
        orb.add(Ell(h((0.160 * q * math.cos(an), 0.164 * q * math.sin(an), lift + 0.100)), 0.0115))
        an += PI / 5
        q = 1 + 0.42 * 0.016
        gem.add(Ell(h((0.166 * q * math.cos(an), 0.170 * q * math.sin(an), lift + 0.016)), (0.0105, 0.0105, 0.0095)))
        gem.add(Ell(h((0.167 * q * math.cos(an + PI / 5), 0.171 * q * math.sin(an + PI / 5), lift + 0.016)), 0.0060))
    b = hat("crown", orb, M["gold"], piv, 700, 0.0020, "orb")
    c = hat("crown", gem, M["hat2g"], piv, 800, 0.0018, "gem")
    v = Shape(("add", hat_fn(lambda u, v, w: smax((np.sqrt((u / F(0.156)) ** 2 + (v / F(0.160)) ** 2 + ((w - F(lift + 0.010)) / F(0.052)) ** 2 + F(1e-9)) - 1) * F(0.06) - F(0.0035) * np.cos(np.arctan2(v, u) * 10), F(lift - 0.012) - w, 0.004)), 0))
    d = hat("crown", v, M["hat"], piv, 1300, tag="velvet", cavity=0.4)
    finish([a, d, b, c], main=[d])


def cowboy(M, piv):
    """Wide brim rolled up at the sides, creased crown."""
    def crease(u, v, w):
        c = F(0.040) * gau(u, 0.040) * ss(0.075, 0.125, w) * ss(0.15, 0.0, np.abs(v))
        side = F(0.024) * gau(np.abs(u) - F(0.105), 0.035) * gau(v + F(0.075), 0.055) * ss(0.055, 0.11, w)
        return c + side
    s = Shape(("add", hat_fn(dome(0.150, 0.180, 0.189, flat=3.0, pinch=crease)), 0))
    zs = lambda u, v: F(0.004) + F(0.95) * np.maximum(np.abs(u) - F(0.14), 0) ** F(1.35) - F(0.30) * np.maximum(np.abs(v) - F(0.17), 0)  # noqa: E731
    plan = lambda u, v: (np.sqrt((u / F(0.310)) ** 2 + (v / F(0.300)) ** 2 + F(1e-9)) - 1) * F(0.30)  # noqa: E731
    s.add(hat_fn(brim(zs, plan, 0.0050, 0.010), r=0.36), 0.006)
    a = hat("cowboy", s, M["hat"], piv, 6000, 0.0028, color=cloth_paint, cavity=0.4)
    b = hat("cowboy", Shape(("add", band_of(0.010, 0.032, 0.0055, 0.184, 0.192, taper=0.05), 0)), M["hat2"], piv, 700, tag="band")
    st = Shape(("add", Prism([(math.sin(i * PI / 5) * (0.0165 if i % 2 == 0 else 0.007), math.cos(i * PI / 5) * (0.0165 if i % 2 == 0 else 0.007) + h((0, -0.2, 0.021))[2]) for i in range(10)], "y", h((0, -0.203, 0.02))[1], h((0, -0.194, 0.02))[1]), 0))
    c = hat("cowboy", st, M["gold"], piv, 200, 0.0014, "star")
    finish([a, b, c])


def top_hat(M, piv):
    s = Shape(("add", hat_fn(lambda u, v, w: smax(ering(u, v, 0.180, 0.185) + F(0.16) * (F(0.10) - np.abs(w - F(0.10))) * F(0.35), np.abs(w - F(0.100)) - F(0.104), 0.010), z1=0.34), 0))
    zs = lambda u, v: F(0.000) + F(0.85) * np.maximum(np.abs(u) - F(0.17), 0) ** F(1.3)  # noqa: E731
    plan = lambda u, v: (np.sqrt((u / F(0.262)) ** 2 + (v / F(0.272)) ** 2 + F(1e-9)) - 1) * F(0.26)  # noqa: E731
    s.add(hat_fn(brim(zs, plan, 0.0055, 0.010)), 0.006)
    a = hat("topHat", s, M["hats"], piv, 4400, 0.0030)
    b = hat("topHat", Shape(("add", band_of(0.008, 0.046, 0.0050, 0.181, 0.186), 0)), M["hat2a"], piv, 800, tag="band")
    finish([a, b])


def spun(name, prof, m, par, seg=48, wave=None, color=None, R=TILT, at=None):
    """Turned strip along a profile [(r, z)] in hat space, with vertex colour(a, t)."""
    A = np.linspace(0, 2 * PI, seg, endpoint=False)
    P, C, faces = [], [], []
    n = len(prof)
    for j, (r, z) in enumerate(prof):
        for a in A:
            k = wave(a, j / (n - 1)) if wave else 0.0
            p = v3(((r + k) * math.cos(a), (r + k) * math.sin(a), z))
            P.append((h(p) if at is None else at(p)))
            C.append(color(a, j / (n - 1)) if color else (1, 1, 1))
    for j in range(n - 1):
        for i in range(seg):
            p, q = j * seg + i, j * seg + (i + 1) % seg
            faces += [(p, q, q + seg), (p, q + seg, p + seg)]
    me = mesh_from(name, np.array(P), faces, m)
    for f in me.polygons:
        f.use_smooth = True
    set_colors(me, C)
    return link(name, me, par)


def PARTY():
    """Base point and axis of the party hat; pack.py measures how high each hair style lifts it."""
    return v3(h((0.036, -0.005, 0.104))), (TILT @ rot(-0.05, 0.24, 0))[:, 2]


def party(M, piv):
    """A cone tipped to one side: spiral stripes, ruffled rim, pompom."""
    T2 = TILT @ rot(-0.05, 0.24, 0)
    o = PARTY()[0]

    def at(p):
        return o + T2 @ v3(p)
    prof = [(0.086 * (1 - t) + 0.003, 0.215 * t) for t in np.linspace(0, 1, 26)]
    a = spun("hat_party_cone", prof, M["hat"], piv["head"], 60, at=at)
    stripe = spun("hat_party_stripe", [(r + 0.0012, z) for r, z in prof], M["hat2a"], piv["head"], 60, at=at)
    me = stripe.data  # keep a spiral of the overlay
    keep = [p for p in me.polygons if ((p.index // 2 % 60) / 60 * 2 + (p.index // 2 // 60) / 25 * 2.2) % 1 < 0.42]
    P = [tuple(v.co) for v in me.vertices]
    me2 = mesh_from("hat_party_spiral", np.array(P), [tuple(p.vertices) for p in keep], M["hat2a"])
    for f in me2.polygons:
        f.use_smooth = True
    import bpy
    bpy.data.objects.remove(stripe)
    link("hat_party_spiral", me2, piv["head"])
    fr = spun("hat_party_frill", [(0.078, 0.004), (0.098, -0.002), (0.112, 0.004), (0.100, 0.007), (0.080, 0.012)], M["hat2a"], piv["head"], 144, wave=lambda a, t: 0.007 * math.cos(a * 18) * math.sin(PI * t), at=at)
    pom = Shape(("add", Ell(at((0, 0, 0.222)), 0.022), 0)).warp(lambda d, x, y, z: (d - F(0.0035) * np.sin(x * F(260)) * np.sin(y * F(260)) * np.sin(z * F(260))).astype(F))
    b = sculpt("hat_party_pom", pom, M["hat2f"], piv["head"], tris=700, h=0.0022)
    finish([a, fr, b])


def chef(M, piv):
    """Tall toque: plain band, sharp pleats, a puffed top that overhangs them."""
    s = Shape(("add", hat_fn(lambda u, v, w: smax(np.abs(ering(u, v)) - F(0.006), np.abs(w - F(0.032)) - F(0.032), 0.004)), 0))
    a = hat("chef", s, M["hat"], piv, 1100, tag="band")

    def puff(u, v, w):
        an = np.arctan2(v, u)
        body = (np.sqrt((u / F(0.196)) ** 2 + (v / F(0.200)) ** 2 + ((w - F(0.150)) / F(0.082)) ** 2 + F(1e-9)) - 1) * F(0.09)
        lobes = F(0.0075) * np.abs(np.cos(an * 7)) + F(0.004) * np.cos(an * 3 + F(1))
        col = smax(ering(u, v, 0.180, 0.185) - F(0.10) * (w - F(0.06)), smax(F(0.055) - w, w - F(0.150), 0.01), 0.01) - F(0.0038) * np.abs(np.cos(an * 18))
        return smin(body - lobes, col, 0.025)
    b = hat("chef", Shape(("add", hat_fn(puff), 0)), M["hat"], piv, 5200, 0.0028, tag="puff", cavity=0.65, reach=0.006)
    finish([b, a], main=[a, b])


def horn(d, base, pts, r):
    s = Shape(("add", Sweep([base, *pts], r, up=(0, 1, 0), n=26), 0))
    return s


def viking(M, piv):
    s = Shape(("add", hat_fn(dome(0.128, flat=2.1)), 0))
    s.add(hat_fn(lambda u, v, w: smax(smax((np.abs(u) - F(0.0125)), np.abs((np.sqrt((u / F(RX)) ** 2 + (v / F(RY)) ** 2 + (np.maximum(w, 0) / F(0.128)) ** 2 + F(1e-9)) - 1) * F(0.13)) - F(0.0075), 0.004), F(0.02) - w, 0.004)), 0.002)
    a = hat("viking", s, M["hatm"], piv, 3400, tag="dome")
    b = Shape(("add", band_of(-0.004, 0.034, 0.0080, r=0.004), 0))
    for i in range(14):
        an = i * 2 * PI / 14
        b.add(Ell(h((0.197 * math.cos(an), 0.202 * math.sin(an), 0.015)), 0.0068), 0.001)
    c = hat("viking", b, M["gold"], piv, 1900, 0.0024, "band")
    hs, tip = Shape(), Shape()
    for d in (-1, 1):
        base = h((d * 0.176, -0.010, 0.052))
        pts = [base + v3((d * 0.048, 0, 0.008)), base + v3((d * 0.098, -0.004, 0.052)), base + v3((d * 0.102, -0.012, 0.128))]
        hs.add(Sweep([base, *pts], [0.034, 0.031, 0.022, 0.003], up=(0, 1, 0), n=26), 0)
        tip.add(Torus(base + v3((d * 0.014, 0, 0.002)), 0.034, 0.0070, rot(0, PI / 2, 0)))
    hs.warp(lambda d, x, y, z: (d + F(0.0012) * (F(0.5) + F(0.5) * np.cos(np.abs(x) * F(330)))).astype(F))
    e = hat("viking", hs, M["bone"], piv, 1900, 0.0022, "horn")
    f = hat("viking", tip, M["hat2"], piv, 700, 0.0020, "ring")
    finish([a, c, e, f])


def pirate(M, piv):
    """Captain's bicorne worn side to side, gold piping, skull badge."""
    s = Shape(("add", hat_fn(dome(0.100)), 0))

    def leaf(sg):
        def f(u, v, w):
            t = np.clip(np.abs(u) / F(0.262), 0, 1)
            top = F(0.150) * (1 - t ** F(2.1)) + F(0.022) + F(0.030) * t ** 4
            low = F(-0.006) + F(0.052) * t ** F(1.6)
            y = F(sg) * (F(0.196) * np.sqrt(np.maximum(1 - (t * F(0.94)) ** 2, F(0.0))) + F(0.010))
            y = y * (1 - F(0.28) * np.clip(w / F(0.16), 0, 1) ** 2)
            return smax(np.abs(v - y) - F(0.0058), np.maximum(np.maximum(w - top, low - w), np.abs(u) - F(0.258)), 0.005)
        return f
    for sg in (-1, 1):
        s.add(hat_fn(leaf(sg)), 0.006)
    a = hat("pirate", s, M["hat"], piv, 5200, 0.0028, color=cloth_paint, cavity=0.3)
    pipe = Shape()
    for sg in (-1, 1):
        pts = []
        for x in np.linspace(-0.256, 0.256, 21):
            t = abs(x) / 0.262
            w = 0.150 * (1 - t ** 2.1) + 0.022 + 0.030 * t ** 4
            y = sg * (0.196 * math.sqrt(max(0, 1 - (t * 0.94) ** 2)) + 0.010) * (1 - 0.28 * min(1, max(0, w / 0.16)) ** 2)
            pts.append(h((x, y, w)))
        pipe.add(Sweep(pts, 0.0062, up=(0, -1, 0), n=60))
    b = hat("pirate", pipe, M["hat2gold"], piv, 1700, 0.0020, "pipe")
    y0 = -0.206 * 0.90
    c0 = h((0, y0 - 0.008, 0.092))
    K = 1.65

    def at(px, py, pz):
        return c0 + TILT @ (v3((px, py, pz)) * K)
    sk = Shape(("add", Ell(c0, v3((0.030, 0.0060, 0.027)) * K, TILT), 0))
    sk.add(Box(at(0, 0, -0.024), v3((0.0165, 0.0050, 0.0115)) * K, 0.006, TILT), 0.006)
    for d in (-1, 1):
        sk.sub(Ell(at(d * 0.0115, -0.006, -0.002), v3((0.0078, 0.008, 0.0088)) * K, TILT), 0.001)
        sk.sub(Box(at(d * 0.0055, -0.005, -0.030), v3((0.0010, 0.004, 0.006)) * K, 0.0004, TILT), 0.0005)
        sk.add(Sweep([at(-d * 0.044, 0.002, -0.052), at(0, 0.001, -0.034), at(d * 0.044, 0.002, -0.016)], 0.0050 * K, 0.0036 * K, up=(0, -1, 0), n=8), 0.001)
        for e in ((-d * 0.044, -0.052), (d * 0.044, -0.016)):
            for k in (-1, 1):
                sk.add(Ell(at(e[0], 0.002, e[1] + k * 0.0052), 0.0062 * K), 0.001)
    c = hat("pirate", sk, M["bone"], piv, 1700, 0.0022, "skull")
    finish([a, b, c])


def hard_hat(M, piv):
    """Smooth moulded shell, thick ridge, short brim with a front peak."""
    s = Shape(("add", hat_fn(dome(0.134, 0.190, 0.196, flat=2.3)), 0))
    s.add(hat_fn(lambda u, v, w: smax(np.abs(u) - F(0.021), smax((np.sqrt((u / F(0.190)) ** 2 + (v / F(0.196)) ** 2 + (np.maximum(w, 0) / F(0.134)) ** 2 + F(1e-9)) - 1) * F(0.15) - F(0.0105), F(0.045) - w, 0.006), 0.010)), 0.006)
    for d in (-1, 1):
        s.add(hat_fn(lambda u, v, w, d=d: smax(np.abs(u - F(d * 0.062)) - F(0.0085), smax((np.sqrt((u / F(0.190)) ** 2 + (v / F(0.196)) ** 2 + (np.maximum(w, 0) / F(0.134)) ** 2 + F(1e-9)) - 1) * F(0.15) - F(0.0050), F(0.065) - w, 0.006), 0.006)), 0.004)
    zs = lambda u, v: F(0.004) - F(0.16) * np.maximum(-v - F(0.15), 0)  # noqa: E731
    plan = lambda u, v: np.minimum((np.sqrt((u / F(0.212)) ** 2 + (v / F(0.218)) ** 2 + F(1e-9)) - 1) * F(0.21), (np.sqrt((u / F(0.150)) ** 2 + ((v + F(0.140)) / F(0.130)) ** 2 + F(1e-9)) - 1) * F(0.14))  # noqa: E731
    s.add(hat_fn(brim(zs, plan, 0.0055, 0.004)), 0.008)
    a = hat("hardHat", s, M["hatg"], piv, 5200)
    q = Shape(("add", hat_fn(dome(0.134, 0.190, 0.196, flat=2.3)), 0))
    y = q.front(0, HC[2] + 0.055)
    b = Shape(("add", Ell((0, y + 0.002, HC[2] + 0.055), (0.024, 0.0070, 0.024), rot(-0.35, 0, 0)), 0))
    c = hat("hardHat", b, M["hat2"], piv, 360, 0.0020, "badge")
    finish([a, c])


def propeller(M, piv):
    """Two-tone panelled beanie, short bill, a big propeller."""
    base = Shape(("add", hat_fn(dome(0.112)), 0))
    base.warp(panels(4, 0.0016, 0.0, PI / 4))
    side = lambda P: np.array([local(*(np.array([p]).T.astype(F)))[0][0] * local(*(np.array([p]).T.astype(F)))[1][0] for p in P])  # noqa: E731
    a = hat("propeller", base, M["hat"], piv, 2200, keep=lambda P: side(P) > -3e-5)
    b = hat("propeller", base, M["hat2a"], piv, 2200, tag="panel", keep=lambda P: side(P) < 3e-5)
    plan = lambda u, v: (np.sqrt((u / F(0.100)) ** 2 + ((v + F(0.150)) / F(0.092)) ** 2 + F(1e-9)) - 1) * F(0.09)  # noqa: E731
    c = hat("propeller", Shape(("add", hat_fn(brim(lambda u, v: F(0.004) - F(1.6) * u * u, plan, 0.0048)), 0)), M["hat"], piv, 900, 0.0022, "bill", color=lambda P, N: np.full((len(P), 3), 0.94))
    st = Shape(("add", Cone(h((0, 0, 0.105)), h((0, 0, 0.158)), 0.0068, 0.0052), 0)).add(Ell(h((0, 0, 0.162)), 0.0125), 0.002).add(Ell(h((0, 0, 0.112)), (0.020, 0.020, 0.008), TILT), 0.002)
    d = hat("propeller", st, M["gold"], piv, 420, 0.0016, "stalk")
    bl = Shape()
    for sg in (-1, 1):
        R = TILT @ rot(0, 0, 0.35) @ rot(sg * 0.42, 0, 0)
        bl.add(Ell(h((0, 0, 0.161)) + TILT @ rot(0, 0, 0.35) @ v3((sg * 0.066, 0, 0)), (0.062, 0.0235, 0.0042), R), 0.002)
    e = hat("propeller", bl, M["hat2g"], piv, 900, 0.0015, "blade")
    finish([a, b, c, d, e], main=[a, c])


def cat_ears(M, piv):
    """Padded band with two rounded ears, pink inside."""
    arc = [h((0.196 * math.cos(t), 0.018, 0.172 * math.sin(t) - 0.03)) for t in np.linspace(0.02, PI - 0.02, 25)]
    b = Shape(("add", Sweep(arc, 0.0125, 0.0100, up=lambda q: q - HC, n=60), 0))
    ears, pink = Shape(), Shape()
    for d in (-1, 1):
        o = h((d * 0.108, 0.018, 0.112))
        out = unit(v3((d * 0.50, 0, 1)))
        sd = v3((out[2], 0, -out[0]))
        tri = [(-0.056, 0.0), (-0.034, 0.074), (0.0, 0.128), (0.034, 0.074), (0.056, 0.0)]
        R = np.stack([sd, v3((0, 1, 0)), out], 1)
        pts = catmull(tri, 15)

        def ear(x, y, z, k=1.0, yo=0.0, t=0.013, o=o, R=R, pts=pts):
            q = [(x - F(o[0])), (y - F(o[1])), (z - F(o[2]))]
            u = R[0, 0] * q[0] + R[2, 0] * q[2]
            w = R[0, 2] * q[0] + R[2, 2] * q[2]
            pr = Prism(pts * k + [0, 0.004 * (1 - k)], "y", 0, 0)
            e = pr.d2(u.astype(F), w.astype(F))
            return smax(e, np.abs(q[1] - F(yo)) - F(t) * (1 - F(3.2) * np.clip(w, 0, 0.1)), 0.012).astype(F)
        ears.add(Fn(ear, o - [0.09, 0.03, 0.03], o + [0.09, 0.03, 0.13]), 0.006)
        ears.sub(Fn(lambda x, y, z, ear=ear: ear(x, y, z, 0.72, -0.016, 0.010), o - [0.09, 0.05, 0.03], o + [0.09, 0.03, 0.13]), 0.004)
        pink.add(Fn(lambda x, y, z, ear=ear: ear(x, y, z, 0.74, -0.0035, 0.0045), o - [0.09, 0.05, 0.03], o + [0.09, 0.03, 0.13]), 0)
    b.ops += [(op, p, max(k, 0.006) if op == "add" else k) for op, p, k in ears.ops]
    a = hat("catEars", b, M["hat"], piv, 3400, 0.0024)
    c = hat("catEars", pink, M["pink"], piv, 700, 0.0022, "inner")
    finish([a, c])


def sombrero(M, piv):
    s = Shape(("add", hat_fn(lambda u, v, w: smax(ering(u, v, 0.182, 0.187) + F(0.62) * np.maximum(w - F(0.02), 0) + F(0.018) * gau(u, 0.05) * ss(0.10, 0.17, w), smax(w - F(0.196), -w, 0.01), 0.030), z1=0.34), 0))
    zs = lambda u, v: F(-0.002) + F(0.075) * np.clip((np.sqrt(u * u + v * v) - F(0.25)) / F(0.13), 0, 1.2) ** 2 + F(0.02) * (np.abs(u) / F(0.37)) ** 2  # noqa: E731
    plan = lambda u, v: (np.sqrt((u / F(0.375)) ** 2 + (v / F(0.350)) ** 2 + F(1e-9)) - 1) * F(0.36)  # noqa: E731
    s.add(hat_fn(brim(zs, plan, 0.0055, 0.010), r=0.42), 0.010)
    s.warp(lambda d, x, y, z: (d + F(0.0010) * (F(0.5) + F(0.5) * np.cos(np.sqrt(local(x, y, z)[0] ** 2 + local(x, y, z)[1] ** 2) * F(520)))).astype(F))
    a = hat("sombrero", s, M["hat"], piv, 6400, 0.0034, color=cloth_paint)
    b = Shape(("add", band_of(0.006, 0.034, 0.0060, 0.182, 0.187), 0))
    n = 34
    rim = []
    for i in range(n * 2 + 1):  # zigzag trim round the brim and pompoms on the edge
        an = i * PI / n
        r = 0.30 if i % 2 else 0.335
        rim.append(h((0.375 / 0.36 * r * math.cos(an), 0.350 / 0.36 * r * math.sin(an), float(zs(np.float32(0.375 / 0.36 * r * math.cos(an)), np.float32(0.350 / 0.36 * r * math.sin(an)))) + 0.0062)))
    b.add(Sweep(rim, 0.0046, 0.0028, up=TILT @ v3((0, 0, 1)), n=n * 4 + 1))
    c = hat("sombrero", b, M["hat2a"], piv, 3000, 0.0024, "trim")
    p = Shape()
    for i in range(22):
        an = i * 2 * PI / 22
        p.add(Ell(h((0.378 * math.cos(an), 0.353 * math.sin(an), float(zs(np.float32(0.375 * math.cos(an)), np.float32(0.350 * math.sin(an)))) - 0.012)), 0.0130))
    d = hat("sombrero", p, M["hat2f"], piv, 1800, 0.0026, "pom")
    finish([a, c, d], 0.07)


def wizard(M, piv):
    """Tall floppy cone with a bent tip, wide brim, moon-and-star pin."""
    s = Shape(("add", Sweep([h((0, 0.0, -0.01)), h((0, 0.005, 0.070)), h((0.010, 0.020, 0.170)), h((0.045, 0.050, 0.255)), h((0.115, 0.075, 0.285))], [0.188, 0.142, 0.082, 0.044, 0.006], up=(0, 1, 0), n=40), 0))
    s.cut(hat_fn(lambda u, v, w: -w, z1=0.5, r=0.5), 0.004)
    s.warp(lambda d, x, y, z: (d - F(0.0060) * np.sin(local(x, y, z)[2] * F(62) + F(0.8) * np.sin(np.arctan2(local(x, y, z)[1], local(x, y, z)[0]) * 2)) * ss(0.03, 0.09, local(x, y, z)[2])).astype(F))
    zs = lambda u, v: F(0.002) - F(0.020) * np.sin(np.arctan2(v, u) * 2 + F(0.5)) * np.clip((np.sqrt(u * u + v * v) - F(0.19)) / F(0.1), 0, 1)  # noqa: E731
    plan = lambda u, v: (np.sqrt((u / F(0.305)) ** 2 + (v / F(0.300)) ** 2 + F(1e-9)) - 1) * F(0.30)  # noqa: E731
    s.add(hat_fn(brim(zs, plan, 0.0052, 0.010), r=0.36), 0.010)
    a = hat("wizard", s, M["hat"], piv, 6000, 0.0030, color=cloth_paint, cavity=0.4, reach=0.008)
    b = Shape(("add", hat_fn(lambda u, v, w: smax(np.abs(ering(u, v, 0.184, 0.189) + F(0.52) * w) - F(0.0075), np.abs(w - F(0.022)) - F(0.0135), 0.003)), 0))
    c = hat("wizard", b, M["hat2a"], piv, 800, tag="band")
    st = Shape()
    body = Shape(*s.ops[:2])
    for x, z, r in ((0.0, 0.108, 0.023), (-0.062, 0.070, 0.014), (0.066, 0.078, 0.0125), (-0.026, 0.165, 0.011)):
        q = h((x, 0, z))
        y = body.front(q[0], q[2], -0.5, 0.2, 900)
        if y is None:
            continue
        st.add(Prism([(q[0] + math.sin(i * PI / 5) * (r if i % 2 == 0 else r * 0.42), q[2] + math.cos(i * PI / 5) * (r if i % 2 == 0 else r * 0.42)) for i in range(10)], "y", y - 0.0065, y + 0.010))
    d = hat("wizard", st, M["gold"], piv, 700, 0.0015, "star")
    e = hat("wizard", Shape(("add", Ell(h((0.120, 0.076, 0.284)), 0.0125), 0)), M["gold"], piv, 200, 0.0018, "tip")
    finish([a, c, d, e])


def beret(M, piv):
    """Soft disc slouching to one side, a stalk on top."""
    T2 = TILT @ rot(0, 0.16, 0)
    s = Shape(("add", Ell(h((0.030, 0.012, 0.058)), (0.226, 0.222, 0.062), T2), 0))
    s.add(hat_fn(lambda u, v, w: smax(ering(u, v) - F(0.002), np.abs(w - F(0.020)) - F(0.024), 0.008)), 0.03)
    s.cut(hat_fn(lambda u, v, w: F(-0.002) - w, z1=0.5, r=0.5), 0.004)
    s.warp(lambda d, x, y, z: (d - F(0.0030) * np.cos(np.arctan2(y - F(0.02), x - F(0.03)) * 5 + F(1)) * ss(0.05, 0.16, np.sqrt((x - F(0.03)) ** 2 + (y - F(0.02)) ** 2))).astype(F))
    a = hat("beret", s, M["hat"], piv, 3400, color=cloth_paint)
    b = hat("beret", Shape(("add", band_of(-0.004, 0.012, 0.0055), 0)), M["hat2"], piv, 700, tag="band")
    q = h((0.034, 0.012, 0.118))
    c = hat("beret", Shape(("add", Sweep([q, q + v3((0.002, 0, 0.016)), q + v3((0.010, 0.004, 0.030))], [0.0075, 0.0055, 0.0050], up=(0, 1, 0), n=9), 0)), M["hat"], piv, 180, 0.0016, "stalk")
    finish([a, b, c], main=[a, c])


def headband(M, piv):
    """Puffy sweatband with a side knot and two tails."""
    c0 = HC + v3((0, 0, 0.012))

    def b(x, y, z):
        px, py, pz = x - F(c0[0]), y - F(c0[1]), z - F(c0[2])
        w = pz - F(-0.10) * py
        e = (np.sqrt((px / F(0.188)) ** 2 + (py / F(0.193)) ** 2 + F(1e-9)) - 1) * F(0.19)
        rib = F(0.0018) * np.abs(np.cos(np.arctan2(py, px) * 30))
        return ((np.sqrt((e / F(0.0125)) ** 2 + (w / F(0.0265)) ** 4 + F(1e-9)) - 1) * F(0.0125) - rib).astype(F)
    s = Shape(("add", Fn(b, c0 - [0.22, 0.23, 0.07], c0 + [0.22, 0.23, 0.07]), 0))
    a = hat("headband", s, M["hat"], piv, 3000, 0.0024, cavity=0.5)
    k = c0 + v3((-0.196, 0.045, -0.004))
    t = Shape(("add", Ell(k, (0.020, 0.024, 0.024)), 0))
    for i, (dy, dz) in enumerate(((0.045, -0.085), (0.085, -0.060))):
        t.add(Sweep([k, k + v3((-0.012, dy * 0.5, dz * 0.45)), k + v3((0.000, dy, dz)), k + v3((-0.010, dy * 1.25, dz * 1.5))], [0.010, 0.018, 0.021, 0.019], [0.006, 0.0050, 0.0042, 0.0035], up=(-1, 0.1, 0), n=18), 0.003)
    c = hat("headband", t, M["hat"], piv, 1100, 0.0022, "knot", color=lambda P, N: np.full((len(P), 3), 0.92))
    finish([a, c], main=[a, c])


HATS = {"cap": cap, "backCap": back_cap, "bucket": bucket, "tuque": tuque, "crown": crown, "cowboy": cowboy, "topHat": top_hat, "party": party, "chef": chef, "viking": viking, "pirate": pirate, "hardHat": hard_hat, "propeller": propeller, "catEars": cat_ears, "sombrero": sombrero, "wizard": wizard, "beret": beret, "headband": headband}


# ------------------------------------------------------------------------------------------------ glasses

GZ = EZ + 0.001


def gy(x):
    """Depth of the lens plane across the face."""
    return -0.187 + 4.0 * abs(x) ** 2.2


def lens(name, i, d, cx, outline, m, par, bulge=0.005, back=0.0, n=40, cz=GZ):
    """Domed lens filling an outline [(x, z)] around (cx, cz)."""
    O = np.asarray(outline)
    N = len(O)

    def f(u, v):
        k = u * N
        a, b = O[int(k) % N], O[(int(k) + 1) % N]
        p = a + (b - a) * (k - int(k))
        x, z = cx + p[0] * v, cz + p[1] * v
        return (x, gy(x) - bulge * (1 - v * v) + back, z)
    return patch(f"glasses_{name}_lens{i}{d}", f, n, 6, m, par, wrap=True, color=lambda uv, P: np.repeat((0.62 + 0.38 * np.clip((P[:, 2] - cz) / 0.03 * 0.5 + 0.5, 0, 1))[:, None], 3, 1))


def rim_path(cx, O, cz=GZ, out=0.0):
    return [(cx + x, gy(cx + x) - out, cz + z) for x, z in [*O, O[0]]]


def temples(s, x0, z0=0.012, r=(0.0070, 0.0060, 0.0050, 0.0046), t=0.0036, drop=0.018):
    for d in (-1, 1):
        s.add(Sweep([(d * x0, gy(x0) + 0.001, GZ + z0), (d * 0.158, -0.095, GZ + z0 + 0.001), (d * 0.176, 0.000, GZ + z0), (d * 0.170, 0.050, GZ + z0 - drop)], list(r), t, up=(d, 0, 0), n=24), 0.003)


def squircle(w, hh, p=2.0, n=40, skew=0.0, drop=0.0):
    out = []
    for i in range(n):
        a = 2 * PI * i / n
        x = math.copysign(abs(math.cos(a)) ** (2 / p), math.cos(a)) * w
        z = math.copysign(abs(math.sin(a)) ** (2 / p), math.sin(a)) * hh
        out.append((x * (1 + skew * z / hh), z + drop * x / w))
    return out


def glasses(name, M, piv, O, rim=0.0055, thick=None, m=None, mlens="lens_clear", bridge=None, x=EX, frame="frame", temple=True, z=GZ, extra=None, pads=False, bulge=0.005, tris=2600, only=(-1, 1)):
    """Pair of glasses from one eye's outline (drawn for the +x eye, mirrored for the other)."""
    par = piv["head"]
    fr = Shape()
    for d in only:
        o = [(d * a, b) for a, b in O]
        lens(name, 0, d, d * x, o, M[mlens], par, bulge, cz=z)
        if rim:
            fr.add(Sweep(rim_path(d * x, o, z), rim, thick or rim, up=(0, -1, 0), n=2 * len(o) + 1), 0.001)
    inner = min(a for a, _ in O)
    b = bridge if bridge is not None else [(0.006, 0.0050)]
    for zz, r in b:
        gx = x + inner
        fr.add(Sweep([(-gx - 0.001, gy(gx), z + zz), (0, gy(0) - 0.004, z + zz + 0.005), (gx + 0.001, gy(gx), z + zz)], r, r * 0.8, up=(0, -1, 0), n=12), 0.003)
    if pads:
        for d in (-1, 1):
            fr.add(Ell((d * (x + inner - 0.003), gy(0) + 0.010, z - 0.012), (0.0026, 0.0040, 0.0070)), 0)
    if temple:
        temples(fr, x + max(a for a, _ in O), 0.010)
    if extra:
        extra(fr)
    a = sculpt(f"glasses_{name}_frame", fr, M[frame], par, tris=tris, h=0.0014)
    bake_ao([a], rays=20, dist=0.03, strength=0.5)
    settle([a])
    return a


def g_round(M, piv):
    glasses("round", M, piv, squircle(0.0345, 0.0345), 0.0024, pads=True, bridge=[(0.008, 0.0024)])


def g_square(M, piv):
    glasses("square", M, piv, squircle(0.0400, 0.0275, 5), 0.0036, bridge=[(0.010, 0.0036)])


def wayfarer(w=0.041, hh=0.0305):
    return squircle(w, hh, 3.6, skew=0.11)


def glint(name, M, par, d, pts, r=0.0024):
    s = Shape(("add", Sweep([(d * EX + x, gy(d * EX + x) - 0.0072, GZ + z) for x, z in pts], [r * 0.4, r, r * 0.4], 0.0010, up=(0, -1, 0), n=10), 0))
    sculpt(f"glasses_{name}_glint{d}", s, M["shine"], par, tris=80, h=0.0009)


def shades(M, piv):
    def brow(fr):
        for d in (-1, 1):
            fr.add(Sweep([(d * 0.022, gy(0.022) - 0.001, GZ + 0.031), (d * 0.066, gy(0.066) - 0.001, GZ + 0.036), (d * 0.116, gy(0.116) - 0.001, GZ + 0.034)], [0.0070, 0.0085, 0.0095], [0.0075, 0.0080, 0.0080], up=(0, -1, 0), n=14), 0.004)
    glasses("shades", M, piv, wayfarer(), 0.0068, 0.0070, mlens="lens_dark", bridge=[(0.016, 0.0070)], extra=brow)
    pins = Shape(*[("add", Ell((d * 0.1145, gy(0.1145) - 0.0085, GZ + 0.030 + k), (0.0022, 0.0016, 0.0022)), 0) for d in (-1, 1) for k in (-0.004, 0.004)])
    sculpt("glasses_shades_pin", pins, M["metal"], piv["head"], tris=160, h=0.0009)
    for d in (-1, 1):
        glint("shades", M, piv["head"], d, [(-0.022, -0.004), (-0.014, 0.010), (-0.002, 0.018)])


def boxed(M, piv):
    """Chunky square rims, small round lenses set deep inside (the joke)."""
    par = piv["head"]
    fr = Shape()
    for d in (-1, 1):
        O = [(d * a, b) for a, b in squircle(0.0400, 0.0380, 6)]
        fr.add(Sweep(rim_path(d * EX, O), 0.0098, 0.0092, up=(0, -1, 0), n=81), 0.004)
        o = [(d * a, b) for a, b in squircle(0.0210, 0.0210)]
        back = Fn(lambda x, y, z, d=d: smax(np.abs(y - F(gy(EX)) - F(0.3) * (np.abs(x) - F(EX))) - F(0.0045), smax(np.maximum(np.abs(x - F(d * EX)), np.abs(z - F(GZ))) - F(0.040), F(0.0210) - np.sqrt((x - F(d * EX)) ** 2 + (z - F(GZ)) ** 2), 0.002), 0.002).astype(F), (d * EX - 0.045, -0.22, GZ - 0.045), (d * EX + 0.045, -0.12, GZ + 0.045))
        fr.add(back, 0.003)
        lens("boxed", 0, d, d * EX, o, M["lens_dark"], par, 0.004, -0.002)
        glint("boxed", M, par, d, [(-0.012, -0.002), (-0.007, 0.006), (0.0, 0.010)], 0.0020)
    fr.add(Sweep([(-0.022, gy(0.022), GZ + 0.012), (0, gy(0) - 0.004, GZ + 0.016), (0.022, gy(0.022), GZ + 0.012)], 0.0080, 0.0070, up=(0, -1, 0), n=10), 0.004)
    temples(fr, 0.108, 0.012, (0.0100, 0.0085, 0.0070, 0.0060), 0.0045)
    a = sculpt("glasses_boxed_frame", fr, M["frame"], par, tris=3000, h=0.0016)
    bake_ao([a], rays=20, dist=0.03, strength=0.5)
    settle([a])


def wire(M, piv):
    """Browline: a bold bar over each lens, nothing below."""
    def bars(fr):
        for d in (-1, 1):
            fr.add(Sweep([(d * 0.026, gy(0.026) - 0.001, GZ + 0.018), (d * 0.044, gy(0.044) - 0.001, GZ + 0.029), (d * 0.075, gy(0.075) - 0.001, GZ + 0.0315), (d * 0.107, gy(0.107) - 0.001, GZ + 0.022)], [0.0045, 0.0068, 0.0070, 0.0060], 0.0050, up=(0, -1, 0), n=18), 0)
    glasses("wire", M, piv, squircle(0.0385, 0.0295, 2.6), 0, bridge=[(0.018, 0.0028)], extra=bars, pads=True)


def aviator(M, piv):
    O = [(x * 0.0410 * (1 + 0.10 * math.sin(a)) + 0.003 * math.sin(a) * -1, 0.0325 * math.sin(a) * (1.18 if math.sin(a) < 0 else 0.92) - 0.0045 * x) for a, x in ((2 * PI * i / 40, math.cos(2 * PI * i / 40)) for i in range(40))]
    glasses("aviator", M, piv, O, 0.0023, mlens="lens_tint", frame="frame", bridge=[(0.008, 0.0021), (0.0215, 0.0021)], pads=True)


def slim(M, piv):
    glasses("slim", M, piv, squircle(0.0400, 0.0185, 2.6, drop=0.002), 0.0034, mlens="lens_tint", bridge=[(0.003, 0.0030)])


def heart(M, piv):
    O = []
    for i in range(48):
        t = 2 * PI * i / 48
        O.append((0.0024 * 16 * math.sin(t) ** 3, 0.00235 * (13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)) + 0.0045))
    glasses("heart", M, piv, O, 0.0052, mlens="lens_pink", bridge=[(0.010, 0.0050)])


def star(M, piv):
    O = []
    for i in range(50):
        t = 2 * PI * i / 50
        k = abs(((i / 5) % 2) - 1)
        O.append(((0.0235 + 0.0225 * k) * math.sin(t), (0.0235 + 0.0225 * k) * math.cos(t)))
    glasses("star", M, piv, O, 0.0048, mlens="lens_amber", bridge=[(0.006, 0.0050)])


def paper3d(M, piv):
    """Folded card: flat frame, thick nose block, one red and one cyan window."""
    par = piv["head"]
    s = Shape(("add", Fn(lambda x, y, z: smax(np.abs(y - (F(-0.187) + F(4.0) * np.abs(x) ** F(2.2))) - F(0.0030), np.maximum(np.abs(x) - F(0.114), np.maximum(z - F(GZ + 0.034), F(GZ - 0.032) - z)), 0.0012).astype(F), (-0.115, -0.2, GZ - 0.035), (0.115, -0.12, GZ + 0.036)), 0))
    for d in (-1, 1):
        s.sub(Box((d * EX, -0.17, GZ), (0.0335, 0.06, 0.0225), 0.002), 0.0008)
        s.add(Fn(lambda x, y, z, d=d: smax(np.abs(x * F(d) - (F(0.114) + F(0.062) * np.sin(np.clip((y + F(0.158)) / F(0.19), 0, 1) * F(PI / 2)))) - F(0.0020), np.maximum(np.maximum(F(-0.158) - y, y - F(0.045)), np.abs(z - F(GZ + 0.012)) - F(0.0125)), 0.001).astype(F), (d * 0.114 - 0.07, -0.16, GZ - 0.003), (d * 0.114 + 0.07, 0.046, GZ + 0.026)), 0.0008)
    s.sub(Ell((0, -0.187, GZ - 0.036), (0.022, 0.06, 0.026)), 0.001)
    a = sculpt("glasses_paper3d_frame", s, M["framep"], par, tris=1700, h=0.0016)
    for d, m in ((-1, "lens_red3d"), (1, "lens_blue3d")):
        lens("paper3d", 0, d, d * EX, [(d * x, z) for x, z in squircle(0.0345, 0.0235, 14)], M[m], par, 0.0, 0.001)
    settle([a])


def monocle(M, piv):
    par = piv["head"]
    O = squircle(0.0345, 0.0345)
    lens("monocle", 0, 1, EX, O, M["lens_clear"], par)
    s = Shape(("add", Sweep(rim_path(EX, O), 0.0044, 0.0050, up=(0, -1, 0), n=81), 0))
    a = sculpt("glasses_monocle_rim", s, M["frameg"], par, tris=900, h=0.0013)
    ch = Shape()
    p0 = v3((EX + 0.030, gy(EX + 0.03) - 0.001, GZ - 0.018))
    pts = catmull([p0, p0 + v3((0.024, 0.020, -0.040)), (0.128, -0.085, 0.690), (0.112, -0.080, 0.620), (0.070, -0.098, 0.575)], 34)
    for i, p in enumerate(pts):
        tg = unit(pts[min(i + 1, 33)] - pts[max(i - 1, 0)])
        ch.add(Sweep([p - tg * 0.0030, p + tg * 0.0030], 0.0021 if i % 2 else 0.0015, up=(0, -1, 0.01), n=3), 0.0004)
    b = sculpt("glasses_monocle_chain", ch, M["gold"], par, tris=1500, h=0.0010)
    settle([a])
    del b


def nerd(M, piv):
    glasses("nerd", M, piv, squircle(0.0390, 0.0335, 4), 0.0074, 0.0066, bridge=[(0.008, 0.0062)])
    t = Shape(("add", Box((0, gy(0) - 0.0035, GZ + 0.0125), (0.0130, 0.0085, 0.0090), 0.0030), 0))
    t.warp(lambda d, x, y, z: (d + F(0.0007) * gau(np.sin(x * F(520) + z * F(90)), 0.25)).astype(F))
    sculpt("glasses_nerd_tape", t, M["white"], piv["head"], tris=300, h=0.0013)
    rv = Shape(*[("add", Ell((d * 0.110, gy(0.110) - 0.0062, GZ + 0.022), (0.0024, 0.0016, 0.0024)), 0) for d in (-1, 1)])
    sculpt("glasses_nerd_rivet", rv, M["metal"], piv["head"], tris=80, h=0.0009)


def strap_round(z, r, t, rx=0.186, ry=0.190, a0=-0.55):
    pts = []
    for a in np.linspace(a0, PI - a0, 25):
        pts.append((math.cos(a) * rx, 0.012 + math.sin(a) * ry, z))
    return Sweep(pts, r, t, up=lambda q: (q - [0, 0.012, 0]) * [1, 1, 0], n=60)


def goggles(M, piv):
    """Padded round cups with side valves on a rubber strap."""
    par = piv["head"]
    fr, pad, val = Shape(), Shape(), Shape()
    for d in (-1, 1):
        c = v3((d * EX, gy(EX) - 0.004, GZ))
        R = rot(PI / 2, 0, d * 0.34)
        fr.add(Torus(c, 0.0405, (0.0072, 0.0100), R), 0.001)
        pad.add(Torus(c + v3((-d * 0.003, 0.0165, 0)), 0.0420, (0.0095, 0.0130), R), 0.002)
        o = [(d * a, b) for a, b in squircle(0.0385, 0.0385)]
        lens("goggles", 0, d, d * EX, o, M["lens_mirror"], par, 0.0105, -0.003)
        q = c + v3((d * 0.043, 0.012, -0.012))
        val.add(Cone(q, q + v3((d * 0.014, -0.004, -0.002)), 0.0092, 0.0080)).sub(Cone(q + v3((d * 0.010, -0.003, 0)), q + v3((d * 0.02, -0.006, 0)), 0.0045))
        glint("goggles", M, par, d, [(-0.024, 0.002), (-0.017, 0.015), (-0.004, 0.024)], 0.0030)
    fr.add(Sweep([(-0.026, gy(0.02) - 0.003, GZ + 0.004), (0, gy(0) - 0.006, GZ + 0.006), (0.026, gy(0.02) - 0.003, GZ + 0.004)], 0.0062, up=(0, -1, 0), n=9), 0.003)
    a = sculpt("glasses_goggles_frame", fr, M["frame"], par, tris=2200, h=0.0017)
    pad.add(strap_round(GZ + 0.004, 0.0125, 0.0038), 0.004)
    b = sculpt("glasses_goggles_strap", pad, M["trimr"], par, tris=2600, h=0.0020)
    c = sculpt("glasses_goggles_valve", val, M["metal"], par, tris=420, h=0.0014)
    bake_ao([a, b, c], rays=20, dist=0.03, strength=0.6)
    settle([a])


def pixel(M, piv):
    """Pixel-art shades: stepped blocks and square glints, no separate lens."""
    s, g = Shape(), Shape()
    u = 0.0098
    grid = ["XXXXXXXXXXXXXXXXXXXXXX", ".XXXXXXXX....XXXXXXXX.", ".XXXXXXXX....XXXXXXXX.", "..XXXXXX......XXXXXX..", "...XXXX........XXXX..."]
    for r, row in enumerate(grid):
        for c, ch in enumerate(row):
            if ch != "X":
                continue
            x, z = (c - 10.5) * u, GZ + 0.024 - r * u
            s.add(Box((x, gy(x) - 0.004, z), (u * 0.505, 0.0062, u * 0.505), 0.0008), 0)
    for d in (-1, 1):
        for c, r in ((-3.0, 1), (-2.0, 2), (-2.0, 1), (0.0, 1)) if d < 0 else ((-3.0, 1), (-2.0, 2), (-2.0, 1), (0.0, 1)):
            x, z = d * 6.0 * u + c * u + (0.5 * u if d > 0 else 0.5 * u), GZ + 0.024 - r * u
            g.add(Box((x, gy(x) - 0.0100, z), (u * 0.5, 0.0012, u * 0.5), 0.0004), 0)
    for d in (-1, 1):
        for i in range(12):
            y = -0.150 + i * 0.0165
            x = d * (0.112 + 0.066 * math.sin(min(1, i / 9) * PI / 2))
            s.add(Box((x, y, GZ + 0.024), (0.0050, 0.0090, u * 0.505), 0.0008), 0)
    a = sculpt("glasses_pixel_frame", s, M["frame"], piv["head"], tris=2600, h=0.0019, soft=0.5)
    sculpt("glasses_pixel_glint", g, M["shine"], piv["head"], tris=300, h=0.0012)
    settle([a])


def steampunk(M, piv):
    """Brass tubes with riveted bezels, amber glass, leather strap."""
    par = piv["head"]
    fr = Shape()
    for d in (-1, 1):
        c = v3((d * EX, gy(EX), GZ))
        ax = unit(v3((d * 0.20, -1, 0.02)))
        fr.add(Cone(c + ax * -0.012, c + ax * 0.026, 0.0400, 0.0365)).sub(Cone(c + ax * -0.03, c + ax * 0.06, 0.0325, 0.0310), 0.001)
        R = rot(PI / 2, 0, d * 0.20)
        fr.add(Torus(c + ax * 0.028, 0.0360, (0.0058, 0.0052), R), 0.001).add(Torus(c + ax * 0.004, 0.0405, (0.0040, 0.0050), R), 0.001)
        e1, e2 = unit(np.cross(ax, (0, 0, 1))), v3((0, 0, 1))
        for i in range(8):
            a = i * PI / 4 + 0.2
            fr.add(Ell(c + ax * 0.0335 + (e1 * math.cos(a) + e2 * math.sin(a)) * 0.0360, 0.0030), 0.0005)
        o = [(d * p, q) for p, q in squircle(0.0330, 0.0330)]
        lens("steampunk", 0, d, d * EX, o, M["lens_amber"], par, 0.004, -0.016)
    fr.add(Sweep([(-0.030, gy(0.02) - 0.008, GZ + 0.004), (0, gy(0) - 0.012, GZ + 0.010), (0.030, gy(0.02) - 0.008, GZ + 0.004)], 0.0055, up=(0, -1, 0), n=9), 0.002)
    a = sculpt("glasses_steampunk_frame", fr, M["frameg"], par, tris=4200, h=0.0016)
    st = Shape(("add", strap_round(GZ + 0.003, 0.0125, 0.0034), 0))
    b = sculpt("glasses_steampunk_strap", st, M["leather"], par, tris=900, h=0.0022)
    bk = Shape()
    for d in (-1, 1):
        bk.add(Torus((d * 0.186, 0.020, GZ + 0.003), (0.0155, 0.0165), 0.0026, rot(0, PI / 2, 0)))
    c = sculpt("glasses_steampunk_buckle", bk, M["gold"], par, tris=420, h=0.0014)
    bake_ao([a, b, c], rays=20, dist=0.03, strength=0.6)
    settle([a])


def cat_eye(M, piv):
    O = []
    for i in range(44):
        a = 2 * PI * i / 44
        x, z = math.cos(a), math.sin(a)
        up = max(0.0, x) ** 2 * max(0.0, z + 0.35) * 0.0185
        O.append((x * 0.0395 + up * 0.55, z * 0.0265 * (1.0 if z > 0 else 0.95) + up))

    def wings(fr):
        for d in (-1, 1):
            fr.add(Sweep([(d * 0.050, gy(0.050) - 0.001, GZ + 0.0275), (d * 0.092, gy(0.092) - 0.001, GZ + 0.0315), (d * 0.121, gy(0.121) - 0.002, GZ + 0.0440)], [0.0055, 0.0085, 0.0030], 0.0060, up=(0, -1, 0), n=14), 0.003)
    glasses("catEye", M, piv, O, 0.0055, mlens="lens_clear", bridge=[(0.010, 0.0048)], extra=wings)
    gm = Shape(*[("add", Ell((d * 0.108 + d * k * 0.0055, gy(0.108) - 0.0075, GZ + 0.0350 + k * 0.0026), 0.0022), 0) for d in (-1, 1) for k in (-1, 0, 1)])
    sculpt("glasses_catEye_gem", gm, M["metal"], piv["head"], tris=260, h=0.0009)


def cyber(M, piv):
    """Scouter: an ear unit, a boom and one tinted pane over the left eye."""
    par = piv["head"]
    e = v3((0.186, 0.006, 0.785))
    s = Shape(("add", Box(e, (0.0145, 0.030, 0.038), 0.012), 0))
    s.add(Cone(e + v3((0.010, 0, 0.004)), e + v3((0.020, 0, 0.004)), 0.0200, 0.0175), 0.004)
    s.warp(lambda d, x, y, z: (d + F(0.0012) * gau(z - F(e[2] - 0.016), 0.0014)).astype(F))
    s.add(Sweep([e + v3((0.002, -0.026, 0.014)), (0.182, -0.085, GZ + 0.030), (0.140, -0.152, GZ + 0.034), (0.112, gy(0.112) - 0.004, GZ + 0.033)], [0.0085, 0.0070, 0.0062, 0.0055], up=(0, 0, 1), n=22), 0.004)
    s.add(Sweep([(0.020, gy(0.02) - 0.004, GZ + 0.035), (0.066, gy(0.066) - 0.005, GZ + 0.038), (0.118, gy(0.118) - 0.004, GZ + 0.033)], 0.0050, 0.0044, up=(0, -1, 0), n=14), 0.003)
    a = sculpt("glasses_cyber_unit", s, M["frame"], par, tris=2200, h=0.0018)
    O = [(-0.046, 0.034), (0.050, 0.031), (0.050, -0.006), (0.034, -0.029), (-0.030, -0.029), (-0.046, -0.010)]
    pts = []
    for i in range(6):
        p, q = v3((*O[i], 0)), v3((*O[(i + 1) % 6], 0))
        pts += [tuple((p + (q - p) * t)[:2]) for t in np.linspace(0, 1, 7)[:-1]]
    lens("cyber", 0, 1, EX, pts, M["lens_scout"], par, 0.002, -0.003, 72)
    led = Shape(("add", Ell(e + v3((0.020, 0, 0.004)), (0.0045, 0.0085, 0.0085)), 0))
    led.add(Box(e + v3((0.0135, -0.012, -0.024)), (0.002, 0.010, 0.0022), 0.001))
    sculpt("glasses_cyber_led", led, M["lens_neon"], par, tris=220, h=0.0014)
    rd = Shape()
    for z, x0, x1 in ((0.018, 0.034, 0.060), (0.010, 0.034, 0.050), (-0.016, 0.078, 0.100)):
        rd.add(Sweep([(x0, gy(x0) - 0.0062, GZ + z), (x1, gy(x1) - 0.0062, GZ + z)], 0.0012, 0.0006, up=(0, -1, 0), n=3))
    rd.add(Torus((EX + 0.012, gy(EX) - 0.006, GZ - 0.004), 0.0090, 0.0009, rot(PI / 2, 0, 0.3)))
    sculpt("glasses_cyber_hud", rd, M["hud"], par, tris=300, h=0.0008)
    settle([a])


GLASSES = {"round": g_round, "square": g_square, "shades": shades, "boxed": boxed, "wire": wire, "aviator": aviator, "slim": slim, "cyber": cyber, "heart": heart, "star": star, "paper3d": paper3d, "monocle": monocle, "nerd": nerd, "goggles": goggles, "pixel": pixel, "steampunk": steampunk, "catEye": cat_eye}


# ------------------------------------------------------------------------------------------------ accessories


def outer(bn, room=0.026):
    """Surface just above the thickest top."""
    s = torso(bn)
    return s.warp(lambda d, x, y, z: (d - F(room) - F(0.004) * gau(z - 0.415, 0.03)).astype(F))


def on_body(T, a, z, out=0.0, o=(0, 0.004)):
    """Point on the outer surface at angle a (0 = front, + = character's left) and height z."""
    q = T.ray((o[0], o[1], z), (math.sin(a), -math.cos(a), 0), 0.3, 700)
    n = unit(v3((math.sin(a), -math.cos(a), 0)))
    return q + n * out


JAWS = (("mid", "slim-regular"), ("strong", "broad"), ("soft", "curvy"))


def face_field(j):
    """Face surface for paint and hair on the face: also clears the raised cheeks of a grin."""
    s = cranium(j)
    s.both(lambda d: Ell((d * 0.066, s.front(d * 0.066, MOUTH_Z + 0.022) + 0.004, MOUTH_Z + 0.022), (0.022, 0.012, 0.018)), 0.03)
    for d in (-1, 1):  # lids swell over the eyes and lift the skin below them
        s.add(Ell(place_eye(cranium(j), d) + v3((0, 0, 0.003)), (EYE_R[0] + 0.0040, EYE_R[1] + 0.0040, EYE_R[2] + 0.0010)), 0.022)
    b = ST["nose"][2]
    if b:
        y0, y1 = s.front(0, EZ), s.front(0, ST["nose"][0])
        s.add(Sweep([(0, y0 + 0.016, EZ + 0.028), (0, y0 + 0.010 - 0.006 * b, EZ), (0, y1 - 0.003, ST["nose"][0] + 0.012)], [0.010, 0.0105, 0.0115], up=(0, -1, 0)), 0.026)
    return s


def on_face(name, M, piv, m, region, thick=0.0016, tris=300, lo=(-0.15, -0.22, 0.64), hi=(0.15, -0.02, 0.90), h_=0.0013, color=None, r=0.0008):
    for j, bodies in JAWS:
        s = face_field(j)
        nz, nr, _ = ST["nose"]
        s.add(Ell((0, s.front(0, nz) - 0.0065, nz), nr), 0.012)
        f = s.copy()
        s.warp(lambda d, x, y, z: smax(d - F(thick), region(x, y, z), r).astype(F))
        sculpt(f"acc_{name}_B{bodies}_paint", s, m, piv["head"], tris=tris, h=h_, lo=lo, hi=hi, color=color, keep=lambda P, f=f: f.at(P) > 0.0004)


def backpack(bn, M, piv):
    pre = f"acc_backpack_B{bn}"
    T = outer(bn)
    yb = float(on_body(T, PI, 0.470)[1])
    c = v3((0, yb + 0.046, 0.455))
    b = Shape(("add", Box(c, (0.092, 0.050, 0.102), 0.040), 0))
    b.add(Box(c + v3((0, 0.044, -0.034)), (0.068, 0.026, 0.050), 0.020), 0.006)
    b.warp(lambda d, x, y, z: (d + F(0.0018) * gau(z - F(c[2] + 0.050), 0.0016) - F(0.003) * np.sin(x * F(60)) * np.cos(z * F(50))).astype(F))
    a = sculpt(f"{pre}_bag", b, M["extra"], piv["root"], tris=3000, h=0.0028, color=cloth_paint, cavity=0.5)
    fl = Shape(("add", Box(c + v3((0, 0.004, 0.030)), (0.094, 0.0525, 0.076), 0.041), 0))
    fl.cut(Fn(lambda x, y, z: (F(c[2] + 0.046) - F(0.55) * np.maximum(y - F(c[1]), 0) + F(2.2) * x * x * (y > c[1]) - z).astype(F), (-1, -1, 0), (1, 1, 1)), 0.003)
    f = sculpt(f"{pre}_flap", fl, M["extra2"], piv["root"], tris=1300, h=0.0026, color=cloth_paint)
    z = Shape(("add", Sweep([c + v3((x, 0.0705 - 1.2 * x * x, -0.010)) for x in np.linspace(-0.056, 0.056, 7)], 0.0024, up=(0, 1, 0), n=20), 0))
    z.add(Sweep([c + v3((0.052, 0.068, -0.010)), c + v3((0.056, 0.074, -0.026))], [0.0032, 0.0040], 0.0018, up=(0, 1, 0), n=4))
    zz = sculpt(f"{pre}_zip", z, M["metal"], piv["root"], tris=360, h=0.0014)
    lp = Shape(("add", Sweep([c + v3((-0.022, -0.004, 0.098)), c + v3((-0.016, -0.004, 0.120)), c + v3((0.016, -0.004, 0.120)), c + v3((0.022, -0.004, 0.098))], 0.0062, 0.0036, up=(0, 1, 0), n=18), 0))
    for d in (-1, 1):  # padded straps over the shoulders
        x = d * 0.068 if bn != "broad" else d * 0.080
        front = [(x * 1.02, T.front(x * 1.02, zz_) - 0.001, zz_) for zz_ in (0.425, 0.470, 0.515, 0.550)]
        top = T.ray((x, 0.004, 0.50), (0, -0.25, 1), 0.3, 700), T.ray((x, 0.004, 0.50), (0, 0.35, 1), 0.3, 700)
        back = [(x * 0.95, c[1] - 0.046, 0.540)]
        lp.add(Sweep([(x * 1.12, T.front(x * 1.12, 0.395) + 0.004, 0.395), *front, *top, *back], [0.0090, 0.0125, 0.0145, 0.0155, 0.0155, 0.0155, 0.0150, 0.0135], 0.0066, up=lambda q, x=x: q - [x, 0.004, 0.46], n=44), 0)
        lp.add(Sweep([(x * 1.12, T.front(x * 1.12, 0.395) + 0.004, 0.395), on_body(T, d * 1.35, 0.385), (d * 0.080, c[1] - 0.030, 0.380)], 0.0060, 0.0030, up=lambda q: (q - [0, 0.004, 0]) * [1, 1, 0], n=22), 0.002)
    s = sculpt(f"{pre}_strap", lp, M["webbing"], piv["root"], tris=2200, h=0.0022, cavity=0.3)
    bake_ao([a, f, s, zz], rays=24, dist=0.06, strength=0.7)
    settle([a])


def scarf(bn, M, piv):
    pre = f"acc_scarf_B{bn}"
    T = outer(bn)
    s = Shape()
    for z, r, t, w in ((0.590, 0.076, 0.0205, 0.0), (0.617, 0.068, 0.0195, 0.7)):
        pts = [(math.sin(a) * r, 0.012 - math.cos(a) * r * 1.02, z - 0.013 * math.cos(a + 0.2) - 0.005 * math.sin(2 * a + w)) for a in np.linspace(0, 2 * PI, 21)]
        s.add(Sweep(pts, t, t * 0.95, up=(0, 0, 1), n=52), 0.004)
    ends = []
    for x, z1, sg in ((0.034, 0.435, 1), (0.062, 0.500, 1)):
        p = [(x * 0.7, -0.088, 0.585), *[(x + 0.004 * k, T.front(x, z) - 0.0045 - 0.004 * (1 - k), z) for k, z in zip((0, 0.5, 1), np.linspace(0.548, z1, 3))]]
        s.add(Sweep(p, [0.020, 0.0235, 0.0245, 0.0245], [0.0095, 0.0080, 0.0070, 0.0065], up=(0, -1, 0), n=24), 0.004)
        ends.append(p[-1])
        del sg

    def ribs(d, x, y, z):
        a = np.arctan2(y - F(0.012), x)
        ring = z > 0.566
        return (d - F(0.0022) * np.where(ring, np.abs(np.cos(a * 22)), np.abs(np.cos(x * F(520))))).astype(F)
    s.warp(ribs)

    def bands(P, N):
        C = np.ones((len(P), 3))
        for e in ends:
            k = (np.abs(P[:, 0] - e[0]) < 0.030) & (P[:, 1] < -0.02) & (np.abs(P[:, 2] - e[2] - 0.026) < 0.0075)
            C[k] *= 0.45
        return C
    a = sculpt(f"{pre}_wool", s, M["extra"], piv["root"], tris=5200, h=0.0024, color=bands, cavity=0.7, reach=0.005)
    f = Shape()
    for e in ends:
        for i in range(8):
            q = v3(e) + v3(((i - 3.5) * 0.0058, 0, 0.002))
            f.add(Sweep([q, q + v3((0, -0.001, -0.012)), q + v3((0.002 * math.sin(i * 2), 0, -0.026))], [0.0026, 0.0027, 0.0014], up=(0, -1, 0), n=6))
    b = sculpt(f"{pre}_fringe", f, M["extra"], piv["root"], tris=900, h=0.0014)
    bake_ao([a, b], rays=24, dist=0.05, strength=0.7)
    settle([a, b])


def headphones(M, piv):
    pre = "acc_headphones"
    arc = [(0.186 * math.cos(t), 0.012, 0.792 + 0.216 * math.sin(t)) for t in np.linspace(0.02, PI - 0.02, 21)]
    b = Shape(("add", Sweep(arc, 0.0155, 0.0080, up=lambda q: q - [0, 0.012, 0.80], n=60), 0))
    cu, pad, mt = Shape(), Shape(), Shape()
    cu.add(Sweep(arc[5:16], 0.0135, 0.0085, up=lambda q: q - [0, 0.012, 0.80], n=30), 0)
    cu.warp(lambda d, x, y, z: (d + F(0.0012) * gau(np.sin(x * F(95)), 0.12)).astype(F))
    cu2 = Shape()
    for d in (-1, 1):
        c = v3((d * 0.190, 0.012, 0.776))
        cu2.add(Lathe(c, [(0, -0.012), (0.044, -0.012), (0.046, 0.004), (0.036, 0.018), (0, 0.021)], 0.004, rot(0, d * PI / 2, 0)), 0)
        pad.add(Torus(c - v3((d * 0.018, 0, 0)), 0.0325, (0.0145, 0.0125), rot(0, PI / 2, 0)), 0.002)
        mt.add(Lathe(c, [(0, 0.0200), (0.0190, 0.0190), (0.0200, 0.0232), (0, 0.0245)], 0.0015, rot(0, d * PI / 2, 0)), 0)
        mt.add(Cone((d * 0.1905, 0.012, 0.815), (d * 0.1875, 0.012, 0.850), 0.0065))
    a = sculpt(f"{pre}_band", b, M["extrag"], piv["head"], tris=1300, h=0.0020)
    c1 = sculpt(f"{pre}_cushion", Shape(("add", Sweep([v3(p) - v3((0, 0, 0.0085)) for p in arc[5:16]], 0.0135, 0.0075, up=lambda q: q - [0, 0.012, 0.80], n=30), 0)), M["webbing"], piv["head"], tris=500, h=0.0022)
    c2 = sculpt(f"{pre}_cup", cu2, M["extrag"], piv["head"], tris=1700, h=0.0021)
    c3 = sculpt(f"{pre}_pad", pad, M["webbing"], piv["head"], tris=1300, h=0.0022)
    c4 = sculpt(f"{pre}_disc", mt, M["extra2"], piv["head"], tris=700, h=0.0016)
    bake_ao([a, c1, c2, c3, c4], rays=22, dist=0.04, strength=0.6)
    settle([a, c2])


def loop_on(T, z_back, z_front, n=48, out=0.002, p=1.6):
    """Necklace line lying on the chest: high at the nape, low in front."""
    pts = []
    for i in range(n):
        a = 2 * PI * i / n
        k = (0.5 + 0.5 * math.cos(a)) ** p
        z = z_back + (z_front - z_back) * k
        r = 0.060 + 0.020 * k
        q = v3((math.sin(a) * r, 0.012 - math.cos(a) * r, z))
        y = T.front(q[0], q[2]) if k > 0.30 else None
        if y is not None and y < q[1]:
            q[1] = y - out
        elif k <= 0.30:
            q = v3((math.sin(a) * 0.080, 0.014 - math.cos(a) * 0.080, z))
        pts.append(q)
    P = np.array(pts)
    for _ in range(3):
        P = (np.roll(P, 1, 0) + P * 2 + np.roll(P, -1, 0)) / 4
    return P


def chain(bn, M, piv):
    pre = f"acc_chain_B{bn}"
    P = loop_on(outer(bn), 0.622, 0.500)
    s = Shape()
    n = 44
    Q = catmull([*P, P[0]], n + 1)[:-1]
    for i in range(n):
        tg = unit(Q[(i + 1) % n] - Q[i - 1])
        nm = unit((Q[i] - v3((0, 0.012, Q[i][2]))) * [1, 1, 0])
        sd = np.cross(tg, nm)
        A, B = (sd, nm) if i % 2 else (nm, sd)
        R = np.stack([tg, A, B], 1)
        s.add(Torus(Q[i], (0.0074, 0.0052), 0.0024, R), 0)
    m = Q[0] + v3((0, -0.004, -0.021))
    s.add(Torus(m, 0.0165, (0.0034, 0.0042), rot(PI / 2 + 0.1, 0, 0)), 0)
    a = sculpt(f"{pre}_links", s, M["extra2gold"], piv["root"], tris=7000, h=0.0014)
    c = Shape(("add", Ell(m, (0.0155, 0.0052, 0.0155)), 0))
    b = sculpt(f"{pre}_medal", c, M["extrag"], piv["root"], tris=300, h=0.0016)
    del a, b


def pearls(bn, M, piv):
    P = loop_on(outer(bn), 0.622, 0.545, p=1.3)
    Q = catmull([*P, P[0]], 38)[:-1]
    s = Shape()
    for i, q in enumerate(Q):
        k = 0.5 + 0.5 * math.cos(2 * PI * i / len(Q))
        s.add(Ell(q, 0.0068 + 0.0040 * k), 0)
    s.add(Ell(Q[0] + v3((0, -0.003, -0.021)), (0.0088, 0.0082, 0.0112)), 0)
    a = sculpt(f"acc_pearls_B{bn}_beads", s, M["extrap"], piv["root"], tris=4200, h=0.0017)
    bake_ao([a], rays=20, dist=0.02, strength=0.6)
    settle([a])


def cape(bn, M, piv):
    """Tall flared collar, a full drape with deep folds to the calves, gold clasps."""
    pre = f"acc_cape_B{bn}"
    T = outer(bn, 0.030)
    cols, rows = 97, 22
    P, C = [], []
    span = 1.95
    for j in range(rows):
        t = j / (rows - 1)
        z = 0.585 - 0.475 * t
        for i in range(cols):
            a = PI + (i / (cols - 1) - 0.5) * 2 * span * (1 - 0.30 * t ** 0.7) * (1 if t > 0.12 else 0.55 + 0.45 * t / 0.12)
            zz = min(z, 0.560)
            q = T.ray((0, 0.004, max(zz, 0.40)), (math.sin(a), -math.cos(a), 0), 0.3, 300) - v3((0, 0.004, 0))
            r0 = math.hypot(q[0], q[1])
            if z > 0.545:
                r0 = min(r0, 0.078 + (0.585 - z) * 1.9)
            f = math.cos((a - PI) * 7.2)
            r = r0 + 0.004 + 0.085 * t ** 1.25 + 0.0155 * f * ss(0.06, 0.5, t)
            P.append((math.sin(a) * r, 0.004 - math.cos(a) * r, z + 0.006 * f * t))
            C.append([0.80 + 0.20 * (0.5 + 0.5 * f)] * 3)
    P = np.array(P)
    G = P.reshape(rows, cols, 3)
    N = np.cross(np.gradient(G, axis=1), np.gradient(G, axis=0)).reshape(-1, 3)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
    if (N * (P - [0, 0.004, 0]))[:, :2].sum() < 0:
        N = -N
    inner = P - N * 0.0045
    V = np.vstack([P, inner])
    off = rows * cols
    faces = []
    for j in range(rows - 1):
        for i in range(cols - 1):
            a, b = j * cols + i, j * cols + i + 1
            q = [(a, b, b + cols), (a, b + cols, a + cols)]
            faces += q + [(x + off, z_ + off, y + off) for x, y, z_ in q]
    edge = [j * cols for j in range(rows)] + [(rows - 1) * cols + i for i in range(1, cols)] + [j * cols + cols - 1 for j in range(rows - 2, -1, -1)] + [i for i in range(cols - 2, 0, -1)]
    for a, b in zip(edge, edge[1:] + edge[:1]):
        faces += [(a, b, b + off), (a, b + off, a + off)]
    n0 = np.cross(V[faces[0][1]] - V[faces[0][0]], V[faces[0][2]] - V[faces[0][0]])
    if n0 @ N[faces[0][0]] < 0:
        faces = [f[::-1] for f in faces]
    me = mesh_from(f"{pre}_drape", V, faces, M["extra"])
    for f in me.polygons:
        f.use_smooth = True
    set_colors(me, np.vstack([C, np.array(C) * 0.55]))
    a = link(f"{pre}_drape", me, piv["root"])

    def collar(x, y, z):
        an = np.arctan2(x, -(y - F(0.012)))
        k = np.abs(an) / F(PI)
        r = F(0.074) + F(0.62) * np.clip(z - F(0.585), 0, 0.2)
        rad = np.sqrt(x * x + (y - F(0.012)) ** 2)
        top = F(0.640) + F(0.085) * gau(k - F(0.44), 0.16) + F(0.030) * ss(0.4, 1.0, k)
        return smax(np.abs(rad - r) - F(0.0042), np.maximum(np.maximum(z - top, F(0.572) - z), (F(0.20) - k) * F(0.2)), 0.004).astype(F)
    c = Shape(("add", Fn(collar, (-0.2, -0.2, 0.56), (0.2, 0.2, 0.76)), 0))
    b = sculpt(f"{pre}_collar", c, M["extra"], piv["root"], tris=2000, h=0.0024)
    cl = Shape()
    for d in (-1, 1):
        cl.add(Ell(on_body(T, d * 0.62, 0.556, 0.004), (0.0150, 0.0085, 0.0150)))
    pts = [on_body(T, x, 0.552 - 0.012 * math.cos(x * 2.5), 0.003) for x in np.linspace(-0.6, 0.6, 9)]
    cl.add(Sweep(pts, 0.0028, up=(0, -1, 0), n=30))
    e = sculpt(f"{pre}_clasp", cl, M["extra2gold"], piv["root"], tris=700, h=0.0018)
    bake_ao([a, b, e], rays=22, dist=0.07, strength=0.6)
    settle([a, b])


def earrings(M, piv):
    """Hoops with a gem; `_Xhair` hangs in front of hair that covers the ears."""
    for tag, at, R in (("H", (0.1685, 0.012, 0.738), 0.0235), ("Xhair", (0.1930, -0.062, 0.712), 0.0265)):
        g, s = Shape(), Shape()
        for d in (-1, 1):
            c = v3((d * at[0], at[1], at[2]))
            s.add(Ell(c + v3((d * 0.004, 0, 0)), 0.0070))
            lo = c + v3((d * 0.003, 0, -0.0065 - R))
            g.add(Torus(lo, R, 0.0034, rot(0, PI / 2, 0 if tag == "H" else -d * 0.75)))
            s.add(Ell(lo, (0.0052, 0.0072, 0.0095)))
            g.add(Cone(c + v3((d * 0.003, 0, -0.008)), lo + v3((0, 0, 0.008)), 0.0014))
        sculpt(f"acc_earrings_{tag}_hoop", g, M["extra2gold"], piv["head"], tris=1300, h=0.0013)
        sculpt(f"acc_earrings_{tag}_gem", s, M["extrag"], piv["head"], tris=520, h=0.0013)


def bandana(bn, M, piv):
    pre = f"acc_bandana_B{bn}"
    T = outer(bn, 0.022)

    def tri(x, y, z):
        top = F(0.602) - F(0.35) * np.abs(x)
        low = F(0.470) + F(0.98) * np.abs(x)
        return np.maximum(np.maximum(z - top, low - z), y + F(0.02))
    s = T.copy()
    s.warp(lambda d, x, y, z: smax(smax(d - F(0.0062) - F(0.0030) * np.cos(np.abs(x) * F(150) + z * F(70)), -(d - F(0.0010)), 0.001), tri(x, y, z), 0.003).astype(F))
    s.add(Sweep([(math.sin(a) * 0.071, 0.012 - math.cos(a) * 0.073, 0.600 - 0.008 * math.cos(a)) for a in np.linspace(0, 2 * PI, 21)], 0.0125, 0.0095, up=(0, 0, 1), n=52), 0.006)
    k = v3((0.0, 0.092, 0.603))
    s.add(Ell(k, (0.016, 0.012, 0.013)), 0.003)
    for d in (-1, 1):
        s.add(Sweep([k, k + v3((d * 0.020, 0.010, -0.018)), k + v3((d * 0.030, 0.010, -0.050))], [0.007, 0.014, 0.004], [0.005, 0.004, 0.003], up=(0, 1, 0), n=12), 0.002)

    def border(P, N):
        e = tri(*[P[:, i].astype(F) for i in range(3)])
        k = (e > -0.0095) & (P[:, 1] < -0.02) & (P[:, 2] < 0.585)
        C = np.where(k[:, None], 0.55, 1.0)
        dots = (np.sin(P[:, 0] * 260) * np.sin(P[:, 2] * 260) > 0.72) & ~k & (P[:, 1] < -0.02) & (P[:, 2] < 0.58)
        return np.repeat(np.where(dots[:, None], 0.62, C), 3, 1)
    a = sculpt(f"{pre}_cloth", s, M["extra"], piv["root"], tris=4200, h=0.0022, color=border, cavity=0.4)
    bake_ao([a], rays=22, dist=0.05, strength=0.6)
    settle([a], 0.7)


def mask(M, piv):
    """Pleated face mask with ear loops."""
    for j, bodies in JAWS:
        s = face_field(j)
        nz, nr, _ = ST["nose"]
        s.add(Ell((0, s.front(0, nz) - 0.0065, nz), nr), 0.02)
        s.add(Ell((0, -0.140, 0.705), (0.055, 0.040, 0.045)), 0.03)
        f = s.copy()
        reg = Prism(catmull([(0, 0.772), (0.050, 0.758), (0.098, 0.742), (0.104, 0.700), (0.070, 0.660), (0, 0.647), (-0.070, 0.660), (-0.104, 0.700), (-0.098, 0.742), (-0.050, 0.758), (0, 0.772)], 50)[:-1], "y", -1, 1)

        def cloth(d, x, y, z):
            q = sum(gau(z - F(z0) - F(0.12) * np.abs(x), 0.0028) for z0 in (0.690, 0.710, 0.730))
            return smax(smax(d - F(0.0065) + F(0.0022) * q, -(d - F(0.0020)), 0.001), np.maximum(reg.d2(x, z), y + F(0.03)), 0.003).astype(F)
        s.warp(cloth)
        a = sculpt(f"acc_mask_B{bodies}_cloth", s, M["extra"], piv["head"], tris=2200, h=0.0020, cavity=0.5, keep=lambda P, f=f: f.at(P) > 0.003, color=lambda P, N: np.where((reg.d2(P[:, 0].astype(F), P[:, 2].astype(F)) > -0.007)[:, None], 0.80, 1.0) * np.ones((1, 3)))
        lp = Shape()
        for d in (-1, 1):
            for z0, z1 in ((0.744, 0.800), (0.700, 0.742)):
                p0 = f.ray((0, 0, z0), (d * 0.104, -abs(f.front(d * 0.10, z0) or 0.09), 0), 0.3, 500)
                lp.add(Sweep([p0, (d * 0.160, -0.040, (z0 + z1) / 2), (d * 0.176, 0.020, z1), (d * 0.166, 0.050, 0.772)], 0.0022, up=(d, 0, 0), n=20))
        sculpt(f"acc_mask_B{bodies}_loop", lp, M["white"], piv["head"], tris=700, h=0.0013)
        settle([a])


def makeup(name, M, piv, field, box, h=0.0016, soft=0.0010, strength=1.0, tone=None, mat="extra", tag="paint", out=0.0020):
    """
    Make-up as a fine sheet over the skin: opaque where field(x, z) < 0, fading out over `soft` (0..1 fields: pass the
    opacity itself with soft=None). Faces carry it as per-vertex opacity, so edges stay clean at any size.
    """
    x0, z0, x1, z1 = box
    nx, nz = int((x1 - x0) / h) + 1, int((z1 - z0) / h) + 1
    X, Z = np.meshgrid(np.linspace(x0, x1, nx), np.linspace(z0, z1, nz))
    x, z = X.ravel(), Z.ravel()
    A = field(x, z)
    A = np.clip(A, 0, 1) if soft is None else ss(soft, -soft, A)
    q = np.arange(nx * nz).reshape(nz, nx)
    F4 = np.stack([q[:-1, :-1], q[:-1, 1:], q[1:, 1:], q[1:, :-1]], -1).reshape(-1, 4)
    F4 = F4[A[F4].max(1) > 0.01]
    used = np.unique(F4)
    idx = np.full(len(A), -1)
    idx[used] = np.arange(len(used))
    F4, x, z, A = idx[F4], x[used], z[used], A[used] * strength
    for jaw, bodies in JAWS:
        s = face_field(jaw)
        nose, nr, _ = ST["nose"]
        s.add(Ell((0, s.front(0, nose) - 0.0065, nose), nr), 0.012)
        P = np.column_stack([x, np.zeros(len(x)), z])
        lo, hi = np.full(len(x), -0.26), np.full(len(x), -0.02)
        for y in np.linspace(-0.26, -0.02, 97):  # first crossing from the front, then bisect
            d = s.at(np.column_stack([x, np.full(len(x), y), z]))
            hit = (d < 0) & (hi == -0.02)
            hi[hit] = y
            lo[hit] = y - 0.0025
        for _ in range(9):
            mid = (lo + hi) / 2
            inside = s.at(np.column_stack([x, mid, z])) < 0
            hi, lo = np.where(inside, mid, hi), np.where(inside, lo, mid)
        P[:, 1] = hi
        N = s.normal(P)
        P += N * out
        me = mesh_from(f"acc_{name}_B{bodies}_{tag}", P, [tuple(f) for f in F4], M[mat])
        for f in me.polygons:
            f.use_smooth = True
        from sdf import set_colors, set_normals
        k = np.ones((len(P), 3)) if tone is None else tone(x, z)
        set_colors(me, np.column_stack([k, A]))
        set_normals(me, N)
        link(me.name, me, piv["head"])


def face_paint(M, piv):
    """Two sweeping strokes on each cheek and one down the nose, with round brush ends."""
    def f(x, z):
        ax = np.abs(x)

        def stroke(x0, x1, zc, w):
            t = np.clip((ax - x0) / (x1 - x0), 0, 1)
            px = x0 + (x1 - x0) * t
            return np.hypot(ax - px, z - (zc - 0.10 * (px - 0.07) + 10 * (px - 0.08) ** 2 * 0.15)) - w * (1 - 0.62 * t ** 1.5)
        nose = np.hypot(x, z - np.clip(z, 0.782, 0.828)) - 0.0062
        return np.minimum(np.minimum(stroke(0.052, 0.112, 0.753, 0.0056), stroke(0.056, 0.104, 0.735, 0.0046)), nose)
    makeup("facePaint", M, piv, f, (-0.122, 0.722, 0.122, 0.838), soft=0.0011, strength=0.96)


def freckles(M, piv):
    """Round spots of three sizes over the cheeks and the bridge of the nose, spaced so none run together."""
    import random
    r = random.Random(11)
    dots = [(0.0, 0.7775, 0.0023), (-0.016, 0.7745, 0.0020), (0.017, 0.7750, 0.0021)]
    while len(dots) < 23:
        d = 1 if len(dots) % 2 else -1
        a, b = r.uniform(-1, 1), r.uniform(-1, 1)
        if a * a + b * b > 1:
            continue
        p = (d * (0.073 + 0.030 * a), 0.7510 + 0.0150 * b, r.choice((0.0019, 0.0024, 0.0029)))
        if all(math.hypot(p[0] - q[0], p[1] - q[1]) > 0.0098 for q in dots):
            dots.append(p)

    def f(x, z):
        return np.min([np.hypot(x - a, z - b) - q for a, b, q in dots], axis=0)
    makeup("freckles", M, piv, f, (-0.110, 0.730, 0.110, 0.784), h=0.0012, soft=0.0010, strength=0.80)


def blush(M, piv):
    """Powder: strongest in the middle of the cheek, gone at the edge."""
    def f(x, z):
        q = np.sqrt(((np.abs(x) - 0.088) / 0.034) ** 2 + ((z - 0.747) / 0.021) ** 2)
        return ss(1.0, 0.15, q)
    makeup("blush", M, piv, f, (-0.126, 0.724, 0.126, 0.770), h=0.0024, soft=None, strength=0.72)


def scar(M, piv):
    """One old cut from the brow to the cheek, broken at the eye, crossed by four short stitches."""
    at = lambda z: 0.0640 + 0.010 * np.sin((z - 0.79) * 20)  # noqa: E731

    def f(x, z):
        up, dn = np.clip((0.902 - z) / 0.030, 0.15, 1), np.clip((z - 0.722) / 0.030, 0.15, 1)
        return np.maximum(np.abs(x - at(z)) - 0.0042 * np.minimum(up, dn), np.maximum(np.maximum(z - 0.902, 0.722 - z), 0.032 - np.abs(z - 0.800)))

    def stitches(x, z):
        return np.min([np.hypot(np.maximum(np.abs(x - at(c)) - 0.0080, 0), z - c - 0.22 * (x - at(c))) - 0.0017 for c in (0.886, 0.866, 0.754, 0.738)], axis=0)

    def tone(x, z):  # paler ridge along the middle of the cut
        k = np.exp(-((x - at(z)) / 0.0013) ** 2)
        return np.clip(0.72 + 0.28 * k, 0, 1)[:, None] * np.ones((1, 3))
    makeup("scar", M, piv, f, (0.040, 0.716, 0.092, 0.908), h=0.0011, soft=0.0009, strength=0.90, tone=tone)
    makeup("scar", M, piv, stitches, (0.040, 0.716, 0.092, 0.908), h=0.0011, soft=0.0009, strength=0.90, mat="extra2ink", tag="stitch", out=0.0026)


def whisker(j, inside, thick, strands=300):
    """Hair on the face: grows out of the skin inside a region, combed down."""
    s = face_field(j)
    f = s.copy()

    def g(d, x, y, z):
        t = thick(x, y, z)
        comb = F(0.0016) * (np.cos(np.arctan2(x, -y + F(0.02)) * F(74) + F(9) * z) + F(0.6) * np.cos(np.arctan2(x, -y + F(0.02)) * F(41) - z * F(60)))
        return smax(d - t + comb, inside(x, y, z), 0.006).astype(F)
    s.warp(g)
    return s, f


def mouth_gap(x, z, w=0.050, up=0.0165, lo=0.032):
    zc = F(MOUTH_Z - 0.004)
    q = np.sqrt((x / F(w)) ** 2 + ((z - zc) / np.where(z > zc, F(up), F(lo))) ** 2 + F(1e-9))
    return (q - 1) * F(0.02)


def stache(sag=0.010, w=0.050, r=0.0135, curl=False):
    s = Shape()
    y0 = -0.176
    z0 = 0.7335
    for d in (-1, 1):
        if curl:
            pts = [(d * 0.004, y0 - 0.001, z0 - 0.002), (d * 0.026, y0 + 0.003, z0 - 0.0045), (d * 0.054, y0 + 0.018, z0 - 0.006), (d * 0.086, y0 + 0.040, z0 + 0.004), (d * 0.100, y0 + 0.046, z0 + 0.024), (d * 0.088, y0 + 0.038, z0 + 0.034), (d * 0.079, y0 + 0.034, z0 + 0.024)]
            rr = [0.0075, 0.0105, 0.0078, 0.0050, 0.0038, 0.0032, 0.0022]
            s.add(Sweep(pts, rr, [q * 0.85 for q in rr], up=(0, -1, 0), n=40, strands=4, depth=0.16), 0.003)
        else:
            pts = [(d * 0.003, y0, z0), (d * w * 0.45, y0 + 0.004, z0 - 0.002), (d * w * 0.85, y0 + 0.014, z0 - sag), (d * w * 1.05, y0 + 0.024, z0 - sag * 2.3)]
            s.add(Sweep(pts, [r * 0.75, r, r * 0.86, 0.003], [r * 0.62, r * 0.80, r * 0.62, 0.003], up=(0, -1, 0.1), n=24, strands=6, depth=0.22), 0.004)
    return s


def beard(M, piv):
    for j, bodies in JAWS:
        def inside(x, y, z):
            ax = np.abs(x)
            line = np.where(ax > 0.10, F(0.80), F(0.722) + F(9.5) * np.clip(ax - F(0.045), 0, 0.06) ** 2 * F(2.2))  # clean cheek line up to the sideburn
            back = y - F(0.005) + F(0.45) * (F(0.72) - z)
            return np.maximum(np.maximum(z - line, back), -mouth_gap(x, z))
        s, f = whisker(j, inside, lambda x, y, z: F(0.0045) + F(0.0075) * ss(0.775, 0.715, z) + F(0.018) * ss(0.72, 0.665, z) + F(0.006) * gau(x, 0.05))
        s.add(Ell((0, -0.118, 0.655), (0.052, 0.036, 0.032)), 0.02)
        m = stache(0.012, 0.050, 0.0130)
        s.ops += [(op, p, max(k, 0.004)) for op, p, k in m.ops]
        a = sculpt(f"acc_beard_B{bodies}_hair", s, M["extrah"], piv["head"], tris=5600, h=0.0020, cavity=0.7, reach=0.004, lo=(-0.19, -0.23, 0.60), hi=(0.19, 0.05, 0.82), keep=lambda P, f=f: f.at(P) > 0.0004)
        bake_ao([a], rays=22, dist=0.04, strength=0.6)
        settle([a])


def goatee(M, piv):
    for j, bodies in JAWS:
        def inside(x, y, z):
            ax = np.abs(x)
            chin = np.maximum(ax - F(0.034) + F(0.9) * np.clip(F(0.668) - z, 0, 1), z - F(0.688))
            ring = np.maximum(np.maximum(mouth_gap(x, z, 0.062, 0.030, 0.046), -mouth_gap(x, z, 0.051, 0.0175, 0.033)), z - F(0.735))
            return np.maximum(np.minimum(chin, ring), y + F(0.05))
        s, f = whisker(j, inside, lambda x, y, z: F(0.0070) + F(0.016) * ss(0.690, 0.655, z) * gau(x, 0.03))
        c = cranium(j)
        yc = c.front(0, 0.668)
        s.add(Sweep([(0, yc + 0.004, 0.672), (0, yc - 0.004, 0.650), (0, yc - 0.004, 0.622)], [0.026, 0.0200, 0.003], [0.016, 0.0150, 0.003], up=(0, -1, 0), n=14, strands=6, depth=0.2), 0.008)
        a = sculpt(f"acc_goatee_B{bodies}_hair", s, M["extrah"], piv["head"], tris=2800, h=0.0017, cavity=0.6, reach=0.004, lo=(-0.09, -0.23, 0.60), hi=(0.09, -0.03, 0.76), keep=lambda P, f=f: f.at(P) > 0.0004)
        settle([a])


def moustache(M, piv):
    a = sculpt("acc_moustache_hair", stache(0.013, 0.056, 0.0165), M["extrah"], piv["head"], tris=1700, h=0.0015, cavity=0.7, reach=0.004)
    settle([a])


def handlebar(M, piv):
    a = sculpt("acc_handlebar_hair", stache(curl=True), M["extrah"], piv["head"], tris=1700, h=0.0014, cavity=0.6, reach=0.003)
    settle([a])


def bow_tie(bn, M, piv):
    T = outer(bn, 0.018)
    c = v3((0, T.front(0, 0.568) - 0.012, 0.568))
    s = Shape()
    for d in (-1, 1):
        def loop(x, y, z, d=d):
            u = (x - F(c[0])) * F(d)
            t = np.clip(u / F(0.058), 0, 1)
            hh = F(0.0095) + F(0.0215) * t ** F(0.8)
            th = F(0.0060) + F(0.0085) * np.sin(t * F(PI)) + F(0.0022) * np.cos((z - F(c[2])) / hh * F(6)) * (1 - t)
            e = np.sqrt(((z - F(c[2])) / hh) ** 4 + ((y - F(c[1])) / th) ** 2 + F(1e-9))
            return smax((e - 1) * F(0.008), np.maximum(u - F(0.058), -u), 0.006).astype(F)
        s.add(Fn(loop, (c[0] - 0.066, c[1] - 0.025, c[2] - 0.035), (c[0] + 0.066, c[1] + 0.025, c[2] + 0.035)), 0.002)
    k = Shape(("add", Box(c + v3((0, -0.003, 0)), (0.0105, 0.0125, 0.0125), 0.006), 0))
    k.add(Sweep([(math.sin(a) * 0.066, 0.012 - math.cos(a) * 0.070, 0.588 - 0.012 * math.cos(a)) for a in np.linspace(0.12, 2 * PI - 0.12, 21)], 0.0072, 0.0038, up=(0, 0.01, 1), n=50), 0.002)
    a = sculpt(f"acc_bowTie_B{bn}_loops", s, M["extra"], piv["root"], tris=1500, h=0.0017, color=lambda P, N: np.repeat((0.60 + 0.40 * ss(0.006, 0.034, np.abs(P[:, 0])))[:, None], 3, 1), cavity=0.4)
    b = sculpt(f"acc_bowTie_B{bn}_knot", k, M["extra"], piv["root"], tris=900, h=0.0017, color=lambda P, N: np.full((len(P), 3), 0.88))
    settle([a, b])


def tie(bn, M, piv):
    T = outer(bn, 0.0235)
    s = Shape()
    ys = lambda x, z: T.front(x, z)  # noqa: E731
    P = [(0, ys(0, z) - 0.0015, z) for z in (0.548, 0.510, 0.460, 0.405, 0.372)]
    s.add(Sweep(P, [0.0110, 0.0165, 0.0220, 0.0275, 0.0040], [0.0050, 0.0050, 0.0050, 0.0048, 0.0030], up=(0, -1, 0), n=40), 0)
    k = Shape(("add", Prism([(-0.0185, 0.578), (0.0185, 0.578), (0.0110, 0.546), (-0.0110, 0.546)], "y", ys(0, 0.560) - 0.012, ys(0, 0.560) + 0.006, 0.004), 0))
    k.add(Sweep([(math.sin(a) * 0.066, 0.012 - math.cos(a) * 0.070, 0.592 - 0.014 * math.cos(a)) for a in np.linspace(0.16, 2 * PI - 0.16, 21)], 0.0085, 0.0038, up=(0, 0.01, 1), n=50), 0.002)

    def stripes(P_, N):
        k_ = ((P_[:, 2] - P_[:, 0] * 0.9) * 38) % 1 < 0.36
        return np.where(k_[:, None], 0.52, 1.0) * np.ones((1, 3))
    a = sculpt(f"acc_tie_B{bn}_blade", s, M["extra"], piv["root"], tris=2600, h=0.0016, color=stripes)
    b = sculpt(f"acc_tie_B{bn}_knot", k, M["extra"], piv["root"], tris=800, h=0.0017)
    settle([a, b], 0.75)


def wings(bn, M, piv):
    """Feathered wings swept out behind the shoulders."""
    pre = f"acc_wings_B{bn}"
    T = outer(bn)
    yb = float(on_body(T, PI, 0.510)[1])
    s, cv = Shape(), Shape()
    for d in (-1, 1):
        o = v3((d * 0.030, yb + 0.006, 0.510))
        arm_ = catmull([o, o + v3((d * 0.075, 0.030, 0.085)), o + v3((d * 0.165, 0.045, 0.135)), o + v3((d * 0.250, 0.040, 0.110))], 20)
        s.add(Sweep(arm_, [0.018, 0.022, 0.019, 0.010], [0.013, 0.015, 0.012, 0.007], up=(0, 1, 0), n=30), 0)
        for i in range(8):  # primaries
            t = i / 7
            b = arm_[int(5 + 14 * t)]
            an = -1.25 + 1.00 * t
            L = 0.135 + 0.075 * t
            q = v3((d * math.cos(an), 0.10 + 0.10 * (1 - t), math.sin(an)))
            s.add(Sweep([b, b + q * L * 0.55 + v3((0, 0.012, 0)), b + q * L + v3((0, 0.002 + 0.0022 * i, -0.010))], [0.016, 0.0265, 0.0175], [0.0050, 0.0050, 0.0035], up=(0, 1, 0), n=16, strands=2, depth=0.25), 0.0015)
        for i in range(8):  # coverts
            t = i / 7
            b = arm_[int(3 + 15 * t)] + v3((0, 0.007, 0))
            an = -1.35 + 0.95 * t
            q = v3((d * math.cos(an), 0.16, math.sin(an)))
            cv.add(Sweep([b, b + q * 0.045, b + q * 0.080], [0.012, 0.0195, 0.0125], [0.0050, 0.0048, 0.0035], up=(0, 1, 0), n=11, strands=2, depth=0.2), 0.0015)
    a = sculpt(f"{pre}_feather", s, M["extra"], piv["root"], tris=5600, h=0.0026, color=lambda P, N: np.full((len(P), 3), 0.86), cavity=0.6, reach=0.005)
    b = sculpt(f"{pre}_covert", cv, M["extra"], piv["root"], tris=2400, h=0.0022, cavity=0.5, reach=0.004)
    bake_ao([a, b], rays=22, dist=0.05, strength=0.6)
    settle([a, b])


def halo(M, piv):
    c = v3((0, 0.030, 1.075))
    R = rot(0.24, 0, 0)
    a = sculpt("acc_halo_ring", Shape(("add", Torus(c, (0.105, 0.105), (0.0165, 0.0130), R), 0)), M["extral"], piv["head"], tris=1500, h=0.0022)
    b = sculpt("acc_halo_glow", Shape(("add", Torus(c, 0.0905, (0.0050, 0.0075), R), 0)), M["extra2glow"], piv["head"], tris=700, h=0.0018)
    del a, b


def antennae(M, piv):
    s, b = Shape(), Shape()
    for d in (-1, 1):
        o = v3((d * 0.050, -0.060, 0.955))
        p = [o, o + v3((d * 0.018, -0.022, 0.070)), o + v3((d * 0.048, -0.060, 0.125)), o + v3((d * 0.074, -0.095, 0.138))]
        s.add(Sweep(p, [0.0088, 0.0068, 0.0056, 0.0050], up=(0, 1, 0), n=26), 0)
        b.add(Ell(p[-1], 0.0265))
    s.warp(lambda dd, x, y, z: (dd + F(0.0010) * (F(0.5) + F(0.5) * np.cos(z * F(420)))).astype(F))
    s.add(Sweep([(0.187 * math.cos(t), -0.050, 0.835 + 0.158 * math.sin(t)) for t in np.linspace(0.35, PI - 0.35, 15)], 0.0062, 0.0045, up=lambda q: q - [0, -0.05, 0.83], n=40), 0.004)
    a = sculpt("acc_antennae_stalk", s, M["extra"], piv["head"], tris=1500, h=0.0018)
    sculpt("acc_antennae_bobble", b, M["extra2g"], piv["head"], tris=700, h=0.0028)
    settle([a])


def tail(bn, M, piv):
    """Devil tail curling out past the hip."""
    T = outer(bn, 0.022)
    o = v3((0.0, float(on_body(T, PI, 0.392)[1]) - 0.004, 0.388))
    p = [o, o + v3((0.050, 0.075, -0.045)), o + v3((0.165, 0.072, -0.070)), o + v3((0.238, 0.030, 0.010)), o + v3((0.232, 0.004, 0.085))]
    s = Shape(("add", Sweep(p, [0.0205, 0.0165, 0.0135, 0.0110, 0.0090], up=(0, 1, 0.01), n=46), 0))
    e = p[-1]
    sp = Prism(catmull([(e[0], e[2] - 0.010), (e[0] + 0.036, e[2] - 0.004), (e[0] + 0.018, e[2] + 0.030), (e[0], e[2] + 0.066), (e[0] - 0.018, e[2] + 0.030), (e[0] - 0.036, e[2] - 0.004), (e[0], e[2] - 0.010)], 36)[:-1], "y", e[1] - 0.0095, e[1] + 0.0095, 0.007)
    s.add(sp, 0.006)
    a = sculpt(f"acc_tail_B{bn}_tail", s, M["extrag"], piv["root"], tris=1800, h=0.0024)
    settle([a])


def eye_patch(M, piv):
    s = Shape()
    pts = catmull([(EX - 0.046, 0.826), (EX, 0.838), (EX + 0.044, 0.826), (EX + 0.040, 0.782), (EX, 0.746), (EX - 0.040, 0.782), (EX - 0.046, 0.826)], 40)[:-1]
    pr = Prism(pts, "y", -1, 1)

    def f(x, y, z):
        r = np.sqrt((x - F(EX)) ** 2 + (z - F(EZ)) ** 2)
        surf = F(-0.188) + F(5.5) * r * r + F(4.0) * np.abs(x) ** F(2.2) * F(0.4)
        return smax(np.abs(y - surf) - F(0.0042), pr.d2(x, z), 0.003).astype(F)
    s.add(Fn(f, (EX - 0.05, -0.21, 0.74), (EX + 0.05, -0.12, 0.845)), 0)
    s.warp(lambda d, x, y, z: (d + F(0.0010) * gau(pr.d2(x, z) + F(0.006), 0.0011) * (y < -0.12)).astype(F))
    a = sculpt("acc_eyePatch_shield", s, M["extra"], piv["head"], tris=1300, h=0.0017)
    c = cranium("mid")
    st = Shape()
    q = lambda v, o=0.004: c.ray((0, 0.012, 0.830), v, 0.3, 600) + unit(v3(v)) * o  # noqa: E731
    st.add(Sweep([(EX - 0.040, -0.172, 0.824), q((-0.02, -1, 0.22)), q((-0.55, -0.85, 0.40)), q((-1, -0.1, 0.35)), q((-0.7, 0.8, 0.10)), q((0, 1, -0.05))], 0.0052, 0.0020, up=lambda p: p - v3((0, 0.012, 0.83)), n=50))
    st.add(Sweep([(EX + 0.040, -0.150, 0.822), q((0.85, -0.70, 0.02)), q((1, -0.05, 0.06), 0.008), q((0.7, 0.8, 0.0)), q((0, 1, -0.05))], 0.0052, 0.0020, up=lambda p: p - v3((0, 0.012, 0.83)), n=40))
    b = sculpt("acc_eyePatch_strap", st, M["extra2dark"], piv["head"], tris=1500, h=0.0016)
    settle([a])
    del b


def horns(M, piv):
    s = Shape()
    for d in (-1, 1):
        o = cranium("mid").ray((0, 0.012, 0.838), (d * 0.52, -0.62, 0.62), 0.3, 600)
        s.add(Sweep([o - v3((d * 0.006, -0.008, 0.010)), o + v3((d * 0.026, -0.012, 0.030)), o + v3((d * 0.056, 0.006, 0.070)), o + v3((d * 0.052, 0.034, 0.118))], [0.0275, 0.0230, 0.0150, 0.0020], up=(0, 1, 0), n=30), 0)
    s.warp(lambda dd, x, y, z: (dd + F(0.0026) * np.abs(np.sin((z + np.abs(x) * F(0.6)) * F(165))) * ss(1.03, 0.95, z)).astype(F))
    a = sculpt("acc_horns_horn", s, M["extrag"], piv["head"], tris=2000, h=0.0019, cavity=0.5)
    settle([a])


# fitted ones take (body, M, piv), the rest (M, piv)
FIT_ACC = {"backpack": backpack, "scarf": scarf, "chain": chain, "pearls": pearls, "cape": cape, "bandana": bandana, "bowTie": bow_tie, "tie": tie, "wings": wings, "tail": tail}
ACC = {"headphones": headphones, "earrings": earrings, "mask": mask, "facePaint": face_paint, "freckles": freckles, "blush": blush, "scar": scar, "beard": beard, "goatee": goatee, "moustache": moustache, "handlebar": handlebar, "halo": halo, "antennae": antennae, "eyePatch": eye_patch, "horns": horns}
_ = (box_zone, plane)
