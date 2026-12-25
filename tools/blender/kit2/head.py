"""Heads: one sculpt per expression and jaw type, with eyes, lids, lips, ears and neck in a single skin surface."""
import math
import os

import numpy as np

from sdf import Cone, Ell, Fn, Shape, Sweep, box_zone, patch, rot, sculpt, v3

NECK_Z = 0.615  # head pivot (nod/turn)

# Face design: one table, so expressions, jaw types and genders stay one family.
#   eye: centre x/z, opening half width/height, how far lids open up/down, iris radius, how proud the ball sits
#   mouth: kind of the resting smile (line, lips, teeth), height, half width, corner lift, lip volume
#   nose: height, ball radii, bridge strength; brow: height over the eye, arch
#   shape: half widths of cheekbones and jaw, jaw height, cheek volume
STYLES = {
    "A": dict(eye=(0.066, 0.793, 0.0405, 0.0420, 0.66, 0.58, 0.0275, 0.0020), mouth=("line", 0.7080, 0.046, 0.0165, 0.0), nose=(0.7535, (0.0135, 0.0115, 0.0110), 0.35), brow=(0.0590, 0.0048), shape=(0.141, 0.091, 0.711, 0.55)),
    "B": dict(eye=(0.063, 0.790, 0.0375, 0.0375, 0.66, 0.60, 0.0250, 0.0015), mouth=("lips", 0.7060, 0.042, 0.0150, 0.55), nose=(0.7490, (0.0150, 0.0135, 0.0120), 0.70), brow=(0.0590, 0.0060), shape=(0.132, 0.076, 0.705, 0.35)),
    "C": dict(eye=(0.068, 0.795, 0.0420, 0.0440, 0.70, 0.60, 0.0290, 0.0020), mouth=("teeth", 0.7090, 0.043, 0.0160, 0.0), nose=(0.7560, (0.0120, 0.0100, 0.0095), 0.0), brow=(0.0630, 0.0070), shape=(0.146, 0.090, 0.716, 0.70)),
}
ST = STYLES[os.environ.get("KIT2_FACE", "A")]
EX, EZ, EW, EH, LID_UP, LID_LOW, IRIS_R, PROUD = ST["eye"]
EYE_R = (EW + 0.0085, 0.034, EH + 0.0085)
IRIS_IN, IRIS_UP = 0.0024, 0.0010  # both irises look a touch inward and up: focused on the viewer, not walleyed
SMILE, MOUTH_Z, MOUTH_W, MOUTH_LIFT, LIPS = ST["mouth"]

# jaw type -> width added at the jaw, chin half width and height, neck radius, brow ridge
JAWS = {
    "soft": dict(jaw=-0.005, chin=0.033, chinz=0.662, neck=0.040, brow=0.0),
    "mid": dict(jaw=0.003, chin=0.044, chinz=0.658, neck=0.046, brow=0.5),
    "strong": dict(jaw=0.012, chin=0.054, chinz=0.653, neck=0.055, brow=1.0),
}
# which jaw each body wears; the shared one covers the rest
JAW_OF = {"slim": "mid", "regular": "mid", "broad": "strong", "curvy": "soft"}


def cranium(j="mid"):
    """Skull, jaw, cheeks and chin without features: hair, hats and glasses are fitted to this."""
    J = JAWS[j]
    wide, jaw, jz, cheek = ST["shape"]
    s = Shape()
    s.add(Ell((0, 0.014, 0.838), (0.166, 0.168, 0.138)))
    s.add(Ell((0, -0.018, 0.774), (wide + J["jaw"] * 0.6, 0.130, 0.098)), 0.07)
    s.add(Ell((0, -0.050, jz), (jaw + J["jaw"], 0.086, 0.058)), 0.06)
    s.add(Ell((0, -0.092, J["chinz"] + 0.018), (J["chin"], 0.036, 0.026)), 0.055)
    s.both(lambda d: Ell((d * 0.074, -0.084, 0.752), (0.036, 0.030 + 0.012 * cheek, 0.032)), 0.06)
    return s



def eye_curves(style, side):
    """Lower and upper lid height over x in -1 (inner corner) .. 1 (outer corner), in eye half-widths."""
    def up(u):
        return {"open": LID_UP, "half": 0.38, "wide": 0.98}[style] * (1 - np.abs(u) ** 2.5) ** 0.62 + 0.10 * u

    def low(u):
        return -{"open": LID_LOW, "half": LID_LOW, "wide": 0.86}[style] * (1 - np.abs(u) ** 2.4) ** 0.7 + 0.10 * u

    return low, up


def opening(style, side, cx):
    """Eye opening: a slot through the lid, x mirrored per side."""
    low, up = eye_curves(style, side)

    def f(x, y, z):
        u = (x - np.float32(cx)) * np.float32(side / EW)
        uc = np.clip(u, -0.999, 0.999)
        w = (z - np.float32(EZ)) / np.float32(EH)
        d = np.maximum(w - up(uc), low(uc) - w) * np.float32(EH) * 0.8
        d = np.maximum(d, (np.abs(u) - 1) * np.float32(EW))
        return np.maximum(d, y - np.float32(-0.105)).astype(np.float32)

    return Fn(f, (cx - EW * 1.3, -0.25, EZ - EH * 1.3), (cx + EW * 1.3, -0.1, EZ + EH * 1.3))


FACES = {
    # eyes per side (L, R), mouth, brows (lift, tilt) per side, blush
    "smile": dict(eyes=("open", "open"), mouth="smile", brows=((0.0, 0.0), (0.0, 0.0)), blush=0.8),
    "cool": dict(eyes=("half", "half"), mouth="smirk", brows=((0.0065, 0.0), (-0.0040, 0.10)), blush=0.35, lashes=0.0),
    "wink": dict(eyes=("open", "happy"), mouth="tongue", brows=((0.004, 0.0), (0.0, 0.0)), blush=0.9),
    "calm": dict(eyes=("closed", "closed"), mouth="small", brows=((-0.003, -0.05), (-0.003, -0.05)), blush=0.6),
    "surprised": dict(eyes=("wide", "wide"), mouth="o", brows=((0.0125, 0.0), (0.0125, 0.0)), blush=0.5),
    "grin": dict(eyes=("happy", "happy"), mouth="open", brows=((0.004, 0.0), (0.004, 0.0)), blush=1.0),
}


def place_eye(base, side):
    """Eyeball centre: sunk so the ball stands a little proud of the face at the opening."""
    y = base.front(side * EX, EZ)
    return v3((side * EX, y + EYE_R[1] - PROUD, EZ))


def build_head(face, jaw, M, parent, tag="", lashes=1.0):
    """face_<face><tag>_* meshes. `M` holds the materials."""
    J, FC = JAWS[jaw], FACES[face]
    lashes = FC.get("lashes", lashes)
    pre = f"face_{face}{tag}"
    base = cranium(jaw)
    s = base.copy()
    # --- brow ridge, eye hollows
    if J["brow"] > 0.6:
        s.both(lambda d: Ell((d * 0.062, -0.128, 0.838), (0.046, 0.028, 0.017)), 0.035)
    s.both(lambda d: Ell((d * 0.054, -0.197, EZ + 0.004), (0.054, 0.032, 0.036)), 0.045, "sub")
    # --- nose: a soft button on a hint of a bridge
    nz, nr, bridge = ST["nose"]
    ny = base.front(0, nz)
    if bridge:
        nb = base.front(0, EZ)
        s.add(Sweep([(0, nb + 0.016, EZ + 0.028), (0, nb + 0.010 - 0.006 * bridge, EZ), (0, ny - 0.003, nz + 0.012)], [0.010, 0.0105, 0.0115], up=(0, -1, 0)), 0.026)
    s.add(Ell((0, ny - 0.0065, nz), nr), 0.012)
    if bridge > 0.5:
        s.both(lambda d: Ell((d * 0.0135, ny - 0.0005, nz - 0.003), (0.0080, 0.0090, 0.0070)), 0.010)
    # --- ears
    for d in (-1, 1):
        ex = d * (0.157 if jaw != "soft" else 0.154)
        R = rot(0.12, 0, d * 0.42)
        c = v3((ex, 0.022, 0.772))
        s.add(Ell(c, (0.013, 0.031, 0.042), R), 0.016)
        s.sub(Ell(c + v3((d * 0.0125, -0.006, 0.004)), (0.0085, 0.019, 0.028), R), 0.006)
        s.add(Sweep([c + v3((d * 0.006, -0.022, -0.004)), c + v3((d * 0.0095, -0.017, 0.030)), c + v3((d * 0.0125, 0.007, 0.041)), c + v3((d * 0.0125, 0.026, 0.024)), c + v3((d * 0.008, 0.021, -0.012)), c + v3((d * 0.003, 0.000, -0.031))], [0.005, 0.0058, 0.0066, 0.0066, 0.006, 0.0098], up=(d, 0, 0)), 0.006)
        s.add(Ell(c + v3((d * 0.007, -0.018, -0.008)), (0.005, 0.0055, 0.009)), 0.006)
    # --- neck
    s.add(Cone((0, 0.022, 0.70), (0, 0.022, 0.578), J["neck"], J["neck"] * 1.06), 0.035)
    # --- eyes: lids bulge over the ball, then the opening is cut
    balls = {}
    for i, d in enumerate((-1, 1)):
        st = FC["eyes"][i]
        c = place_eye(base, d)
        balls[d] = c
        s.add(Ell(c + v3((0, 0, 0.003)), (EYE_R[0] + 0.0040, EYE_R[1] + 0.0040, EYE_R[2] + 0.0010)), 0.022)
        if st in ("open", "half", "wide"):
            s.sub(opening(st, d, c[0]), 0.003)
            # crease above the upper lid
            low, up = eye_curves(st, d)
            pts = []
            for u in np.linspace(-0.92, 1.0, 9):
                x, z = c[0] + d * u * EW * 1.06, EZ + EH * (float(up(np.clip(u, -0.98, 0.98))) + 0.34 - 0.08 * abs(u))
                pts.append((x, s.front(x, z) + 0.0002, z))
            s.sub(Sweep(pts, [0.0010, 0.0017, 0.0018, 0.0016, 0.0008], up=(0, -1, 0)), 0.005)
    # --- mouth
    kind = SMILE if FC["mouth"] == "smile" else "line" if FC["mouth"] in ("smirk", "small") else FC["mouth"]
    big = kind in ("open", "tongue")
    face0 = s.copy()  # the mouth is drawn on the finished face
    my = face0.front(0, MOUTH_Z)

    def mpt(x, z, out=0.0):
        return (x, face0.front(x, z) - out, z)

    W = {"smirk": 0.036, "small": 0.029}.get(FC["mouth"], MOUTH_W)

    def curve(x):
        if FC["mouth"] == "smirk":  # one corner up, the other level
            return 0.0170 * max(0.0, (x / W + 0.45) / 1.45) ** 1.7 - 0.0015
        return (0.0085 if FC["mouth"] == "small" else MOUTH_LIFT) * (abs(x) / W) ** 1.9 - 0.002

    lips, cav, groove = [], None, None
    tint = 0.85 if jaw == "soft" else 0.40
    if kind in ("line", "lips"):
        n = 13
        line = [mpt(x, MOUTH_Z + curve(x), 0.0012) for x in np.linspace(-W, W, n)]
        if LIPS:
            full = LIPS * (1.0 if jaw == "soft" else 0.75)
            lips = [Sweep([mpt(x, MOUTH_Z + curve(x) - 0.0062 * (1 - (abs(x) / (W * 0.82)) ** 2), 0.0012) for x in np.linspace(-W * 0.76, W * 0.76, 7)], [0.0016, 0.0056, 0.0064, 0.0056, 0.0016], [0.0014, 0.0050 * full, 0.0058 * full, 0.0050 * full, 0.0014], up=(0, -1, 0)),
                    Sweep([mpt(x, MOUTH_Z + curve(x) + 0.0036 * (1 - (abs(x) / (W * 0.86)) ** 2), 0.0012) for x in np.linspace(-W * 0.8, W * 0.8, 7)], [0.0014, 0.0036, 0.0040, 0.0036, 0.0014], [0.0014, 0.0038 * full, 0.0042 * full, 0.0038 * full, 0.0014], up=(0, -1, 0))]
        else:  # only a soft lower lip under the line
            lips = [Sweep([mpt(x, MOUTH_Z + curve(x) - 0.0070 * (1 - (abs(x) / (W * 0.62)) ** 2), 0.0002) for x in np.linspace(-W * 0.56, W * 0.56, 7)], [0.0016, 0.0044, 0.0052, 0.0044, 0.0016], [0.0012, 0.0024, 0.0030, 0.0024, 0.0012], up=(0, -1, 0))]
        for l in lips:
            s.add(l, 0.006)
        groove = Sweep(line, [0.0020, 0.0031, 0.0035, 0.0031, 0.0020], [0.0026, 0.0048, 0.0053, 0.0048, 0.0026], up=(0, -1, 0), n=39)
        s.sub(groove, 0.0025)
    else:  # an open smile: a crescent with a flat upper edge
        if kind == "teeth":
            w, top, bot, lift = W, MOUTH_Z + 0.0015, MOUTH_Z - 0.0150, MOUTH_LIFT
        else:
            w, top, bot, lift = 0.046, MOUTH_Z + 0.0080, MOUTH_Z - 0.0275, 0.0105

        if kind == "o":
            ox, oz, zc = 0.0165, 0.0205, MOUTH_Z - 0.009
            w, top, bot, lift = ox, zc + oz, zc - oz, 0.0

            def d2(x, z):
                return ((np.sqrt((x / np.float32(ox)) ** 2 + ((z - np.float32(zc)) / np.float32(oz)) ** 2 + np.float32(1e-9)) - 1) * np.float32(0.017)).astype(np.float32)

            ring = [mpt(ox * 1.04 * math.cos(a), zc + oz * 1.04 * math.sin(a), 0.0004) for a in np.linspace(0, 2 * math.pi, 25)]
        else:
            def d2(x, z):
                u = np.clip(np.abs(x) / np.float32(w), 0, 1)
                hi = np.float32(top) + np.float32(lift) * u ** 2
                lo = np.float32(bot) + np.float32(top - bot + lift) * (1 - np.sqrt(np.maximum(1 - u ** 2.3, 0)))
                return np.maximum(np.maximum(z - hi, lo - z) * 0.85, np.abs(x) - np.float32(w))

            ring = []
            for a in np.linspace(0, 2 * math.pi, 29):
                x = math.copysign(min(1, abs(math.cos(a)) ** 0.9), math.cos(a)) * (w + 0.001)
                u = min(1, abs(x) / w)
                z = top + lift * u * u + 0.0008 if math.sin(a) >= 0 else bot - 0.0008 + (top - bot + lift) * (1 - math.sqrt(max(0, 1 - u ** 2.3)))
                ring.append(mpt(x, z, 0.0004))
        cav = Fn(lambda x, y, z: np.maximum(d2(x, z), np.abs(y - np.float32(my)) - np.float32(0.034)).astype(np.float32), (-w, my - 0.034, bot), (w, my + 0.034, top + lift + 0.002))
        lips = [Sweep(ring, 0.0036, 0.0030, up=(0, -1, 0), n=57)]
        s.add(lips[0], 0.006)
        s.sub(cav, 0.003)
    lipS = Shape(*[("add", l, 0) for l in lips])

    ball = Shape(*[("add", Ell(balls[d], EYE_R), 0) for d in (-1, 1)])

    def paint(P, N):
        C = np.ones((len(P), 3))

        def mul(w, rgb):
            nonlocal C
            C = C * (1 - w[:, None] * (1 - np.array(rgb)[None]))

        def g(c, r):
            q = (P - v3(c)) / v3(r)
            return np.exp(-(q ** 2).sum(1))

        for d in (-1, 1):
            mul(0.72 * FC["blush"] * g((d * 0.092, -0.115, 0.744), (0.026, 0.06, 0.019)), (1.0, 0.60, 0.57))  # rosy cheeks are colour only: no bulge in the surface
            mul(0.5 * g((d * 0.162, 0.018, 0.775), (0.016, 0.03, 0.036)) , (1.0, 0.70, 0.64))
            lid = np.clip(1 - np.abs(ball.at(P) - 0.003) / 0.004, 0, 1) * (np.abs(P[:, 0] - d * EX) < 0.05)
            mul(0.22 * lid * (P[:, 2] > EZ), (0.86, 0.62, 0.58))
        mul(0.40 * g((0, -0.18, nz), (0.02, 0.03, 0.013)), (1.0, 0.72, 0.66))
        L = lipS.at(P)
        mul(np.clip(1.2 - L / 0.0016, 0, 1) * (P[:, 1] < -0.1) * tint, (0.95, 0.56, 0.54))
        front = P[:, 1] < -0.05
        if groove is not None:
            mul(np.clip(1.6 - groove_d(groove, P) / 0.0010, 0, 1) * front, (0.26, 0.08, 0.08))
        else:
            c = cav.ev(*(P.T.astype(np.float32)))
            xs = np.linspace(-0.05, 0.05, 11)
            depth = P[:, 1] - np.interp(P[:, 0], xs, [face0.front(x, MOUTH_Z - 0.008) for x in xs])
            mul(np.clip((depth - 0.0015) / 0.004, 0, 1) * (c < 0.004) * front, (0.26, 0.05, 0.07))
        return C

    zones = [(box_zone((-0.056, -0.3, 0.672), (0.056, -0.07, 0.737)), 1700)]
    for i, d in enumerate((-1, 1)):
        zones.append((box_zone((min(d * 0.112, d * 0.018), -0.3, 0.741), (max(d * 0.112, d * 0.018), -0.07, 0.852)), 1150 if FC["eyes"][i] not in ("happy", "closed") else 300))
    zones += [(box_zone((-0.032, -0.3, 0.725), (0.032, -0.1, 0.80)), 360)]
    zones += [(box_zone((min(d * 0.2, d * 0.147), -0.03, 0.70), (max(d * 0.2, d * 0.147), 0.08, 0.84)), 360) for d in (-1, 1)]
    zones += [(box_zone((-0.2, -0.3, 0.60), (0.2, 0.05, 0.80)), 1500)]  # jaw and cheeks: a smooth outline
    sculpt(f"{pre}_skin", s, M["skin"], parent, tris=1100, h=0.0017, zones=zones, color=paint, soft=0.8)

    # --- eyeballs
    for i, d in enumerate((-1, 1)):
        st, c = FC["eyes"][i], balls[d]
        if st in ("happy", "closed"):
            sgn = 1 if st == "happy" else -1
            pts = []
            for u in np.linspace(-1, 1.12, 9):
                x, z = c[0] + d * u * EW * 0.98, EZ - 0.004 + sgn * EH * 0.46 * (1 - min(1, abs(u)) ** 2) - (0.004 if u > 1 else 0) * sgn
                pts.append((x, s_front(base, c, x, z, 0.0052) - 0.0008, z))
            sculpt(f"{pre}_lash{i}", Shape(("add", Sweep(pts, [0.0018, 0.0042, 0.0048, 0.0042, 0.0016], [0.0014, 0.003, 0.0034, 0.003, 0.0012], up=(0, -1, 0), n=22), 0)), M["ink"], parent, tris=260, h=0.0011)
            continue
        eyeball(pre, i, d, c, st, M, parent, lashes, jaw)
    # --- brows
    for i, d in enumerate((-1, 1)):
        lift, tilt = FC["brows"][i]
        thin = 0.8 if jaw == "soft" else 1.0 if jaw == "mid" else 1.18
        pts = []
        for u in np.linspace(0, 1, 6):
            x = d * (0.030 + 0.070 * u)
            z = EZ + ST["brow"][0] + lift + ST["brow"][1] * math.sin(math.pi * min(1, u * 0.92 + 0.08)) - 0.0060 * u ** 1.6 - tilt * 0.02 * (0.5 - u)
            pts.append((x, base.front(x, z) - 0.0068, z))
        sw = Sweep(pts, [0.0052 * thin, 0.0072 * thin, 0.0070 * thin, 0.0050 * thin, 0.0016], [0.0030, 0.0046, 0.0046, 0.0036, 0.0014], up=(0, -1, 0), n=24, strands=3, depth=0.22)
        sculpt(f"{pre}_brow{i}", Shape(("add", sw, 0)), M["hair"], parent, tris=340, h=0.0012, color=lambda P, N: np.full((len(P), 3), 0.82))
    # --- teeth and tongue
    if cav is not None and kind != "o":
        tw, tz = (0.042, top - 0.0020) if big else (w * 0.93, (top + bot) / 2 + 0.0035)
        th = Sweep([mpt(x, tz + lift * 0.85 * (abs(x) / w) ** 2, -0.0070) for x in np.linspace(-tw, tw, 9)], [0.0035, 0.0078, 0.0085, 0.0078, 0.0035], [0.003, 0.0050, 0.0055, 0.0050, 0.003], up=(0, -1, 0))
        sculpt(f"{pre}_teeth", Shape(("add", th, 0)), M["white"], parent, tris=260, h=0.0016)
        if big:
            tg = Shape(("add", Ell((0, my + 0.014, bot + 0.0015), (0.027, 0.019, 0.0125)), 0))
            if kind == "tongue":  # out over the lower lip
                tg = Shape(("add", Sweep([(0.004, my + 0.016, bot + 0.008), (0.005, my - 0.006, bot + 0.0065), (0.006, my - 0.0125, bot - 0.010)], [0.0165, 0.0170, 0.0145], [0.0075, 0.0068, 0.0060], up=(0, -0.5, 1), n=14), 0))
                tg.sub(Sweep([(0.004, my + 0.004, bot + 0.0150), (0.005, my - 0.010, bot + 0.0120), (0.006, my - 0.0185, bot - 0.006)], 0.0018, up=(0, -0.5, 1), n=12), 0.004)
            sculpt(f"{pre}_tongue", tg, M["tongue"], parent, tris=200, h=0.0018)


def groove_d(sw, P):
    return sw.ev(*(P.T.astype(np.float32)))


def s_front(base, c, x, z, grow=0.0045):
    """Front of the lid bulge or face at (x, z)."""
    y = base.front(x, z)
    r = v3(EYE_R) + grow
    q = 1 - ((x - c[0]) / r[0]) ** 2 - ((z - c[2]) / r[2]) ** 2
    return min(y, c[1] - r[1] * math.sqrt(q)) if q > 0 else y


def eyeball(pre, i, d, c, style, M, parent, lashes, jaw):
    """White with a soft lid shadow, an iris disc with a dark rim and lit lower half, pupil, two lights, lash line."""
    r = v3(EYE_R)

    def on(x, z, out=0.0):
        """Point on the ball at offsets (x, z) from its centre."""
        k = r + out
        q = max(0.0, 1 - (x / k[0]) ** 2 - (z / k[2]) ** 2)
        return c + v3((x, -k[1] * math.sqrt(q), z))

    def sphere(u, v):
        a, rad = u * 2 * math.pi, 0.985 * math.sin(v * math.pi / 2)
        return on(r[0] * rad * math.cos(a), r[2] * rad * math.sin(a))

    low, up = eye_curves(style, d)

    def white(uv, P):
        q = (P - c) / v3((EW, 1, EH))
        top = np.clip((up(np.clip(q[:, 0] * d, -0.98, 0.98)) - q[:, 2]) / 0.55, 0, 1)
        side = np.clip((1.05 - np.abs(q[:, 0])) / 0.45, 0, 1)
        k = (0.62 + 0.38 * top) * (0.8 + 0.2 * side)
        return np.stack([k ** 0.85, k ** 1.0, k ** 0.92], 1)

    patch(f"{pre}_white{i}", sphere, 20, 5, M["white"], parent, wrap=True, color=white)
    ix, iz = -d * IRIS_IN, IRIS_UP
    R0 = IRIS_R if style != "wide" else 0.021

    def disc(rad, out, sx=1.0, sz=1.04, cx=ix, cz=iz):
        def f(u, v):
            a = u * 2 * math.pi
            return on(cx + rad * v * math.cos(a) * sx, cz + rad * v * math.sin(a) * sz, out)
        return f

    def iris(uv, P):
        a, v = uv[:, 0] * 2 * math.pi, uv[:, 1]
        lit = 0.62 + 0.86 * np.clip(-np.sin(a) * 0.9 + 0.1, 0, 1) * np.clip((v - 0.3) / 0.5, 0, 1)
        fib = 1 + 0.08 * np.sin(a * 11) * np.clip((v - 0.4) / 0.3, 0, 1)
        lit = lit * fib
        rim = np.clip((v - 0.80) / 0.14, 0, 1)
        pup = 1 - np.clip((v - 0.44) / 0.07, 0, 1)
        C = np.stack([lit * 1.0, lit * 0.98, lit * 0.94], 1)
        C = C * (1 - 0.78 * rim[:, None])
        return np.clip(C * (1 - 0.97 * pup[:, None]), 0, 1.6) / 1.6

    patch(f"{pre}_iris{i}", disc(R0, 0.0008), 24, 9, M["iris2" if i else "iris"], parent, wrap=True, color=iris)
    patch(f"{pre}_shineA{i}", disc(0.0082, 0.0016, 1.0, 1.12, ix - 0.0085, iz + 0.0105), 16, 2, M["shine"], parent, wrap=True)
    patch(f"{pre}_shineB{i}", disc(0.0044, 0.0016, 1.0, 1.0, ix + 0.0095, iz - 0.0110), 10, 2, M["shine"], parent, wrap=True)
    # upper lash line, thicker to the outside, with a flick
    pts, w = [], []
    n = 11
    flick = 0.010 * lashes
    for k in range(n):
        u = -0.97 + 1.95 * k / (n - 1)
        x, z = d * u * EW, EH * float(up(np.clip(u, -0.985, 0.985)))
        p = on(x, z + 0.0012, 0.0052)
        pts.append(p)
        w.append(0.0011 + 0.0026 * (k / (n - 1)) ** 0.8 * (0.75 + 0.25 * lashes))
    if lashes > 0.3:
        pts.append(pts[-1] + v3((d * flick * 0.9, 0.0015, flick * 0.75)))
        w.append(0.0006)
    sh = Shape(("add", Sweep(pts, w, [x * 0.8 for x in w], up=(0, -1, 0), n=30), 0))
    if lashes > 0.8:  # two separate outer lashes
        for u, L in ((0.80, 0.0095), (0.5, 0.0075)):
            p = on(d * u * EW, EH * float(up(u)) + 0.001, 0.0055)
            sh.add(Sweep([p, p + v3((d * L * 0.45 * u, -0.003, L * 0.6)), p + v3((d * L * 0.95 * u, -0.0035, L))], [0.0022, 0.0015, 0.0005], up=(0, -1, 0)), 0.001)
    sculpt(f"{pre}_lash{i}", sh, M["ink"], parent, tris=300, h=0.0009)
