"""Bodies: torso, arms with real hands, legs. Clothes are cut from the same shapes, so they always fit."""
import numpy as np

from sdf import Box, Cone, Ell, Shape, Sweep, rot, sculpt, ss, v3

HIP_Z, SHOULDER_Z = 0.36, 0.565
LEG_X, ARM_X = 0.056, 0.125
ELBOW, KNEE = 0.455, 0.205  # joint heights in the rest pose
WRIST = 0.350

# shoulder (arm root x), chest half width/depth, waist half width/depth, hip half width/depth, arm and leg girth, hand size
BODIES = {
    "slim": dict(sh=0.112, cw=0.092, cd=0.064, ww=0.076, wd=0.058, hw=0.088, hd=0.066, arm=0.86, leg=0.90, hand=0.95),
    "regular": dict(sh=0.126, cw=0.107, cd=0.074, ww=0.090, wd=0.067, hw=0.097, hd=0.072, arm=1.0, leg=1.0, hand=1.0),
    "broad": dict(sh=0.150, cw=0.131, cd=0.090, ww=0.106, wd=0.078, hw=0.104, hd=0.078, arm=1.24, leg=1.08, hand=1.1),
    "curvy": dict(sh=0.110, cw=0.093, cd=0.068, ww=0.074, wd=0.060, hw=0.110, hd=0.082, arm=0.88, leg=1.06, hand=0.92),
}


def torso(bn):
    b = BODIES[bn]
    s = Shape()
    s.add(Ell((0, 0.002, 0.515), (b["cw"], b["cd"], 0.080)))
    s.add(Ell((0, 0.002, 0.440), (b["ww"], b["wd"], 0.075)), 0.05)
    s.add(Ell((0, 0.004, 0.372), (b["hw"], b["hd"], 0.058)), 0.05)
    s.both(lambda d: Cone((d * 0.02, 0.012, 0.588), (d * (b["sh"] - 0.012), 0.006, 0.560), 0.034, 0.036 * (0.6 + 0.4 * b["arm"])), 0.04)
    if bn == "curvy":
        s.both(lambda d: Ell((d * 0.040, -0.046, 0.508), (0.038, 0.034, 0.034)), 0.03)
    if bn == "broad":
        s.both(lambda d: Ell((d * 0.052, -0.052, 0.525), (0.052, 0.036, 0.034)), 0.03)
    s.both(lambda d: Ell((d * 0.044, 0.040, 0.368), (0.042, 0.038 + (0.010 if bn == "curvy" else 0), 0.040)), 0.03)
    return s


def arm_pts(bn, d):
    x = BODIES[bn]["sh"]
    return [v3((d * x, 0.004, 0.560)), v3((d * (x + 0.010), 0.006, 0.510)), v3((d * (x + 0.020), 0.006, ELBOW)), v3((d * (x + 0.029), 0.001, 0.400)), v3((d * (x + 0.035), -0.006, WRIST))]


def arm(bn, d, grow=0.0):
    g = BODIES[bn]["arm"]
    r = [0.0365, 0.0335, 0.0290, 0.0275, 0.0205]
    return Sweep(arm_pts(bn, d), [x * g + grow for x in r], up=(0, -1, 0), n=22)


def leg_pts(d):
    return [v3((d * 0.054, 0.002, 0.362)), v3((d * 0.057, -0.002, 0.285)), v3((d * 0.058, -0.004, KNEE)), v3((d * 0.058, 0.004, 0.135)), v3((d * 0.057, 0.008, 0.045))]


def leg_r(bn, ankle=0.023):
    g = BODIES[bn]["leg"]
    return [0.055 * g, 0.049 * g, 0.036 * (0.5 + 0.5 * g), 0.0345 * (0.5 + 0.5 * g), ankle]


def hand(bn, d):
    """Relaxed hand: palm towards the thigh, fingers curled a little, thumb to the front."""
    k = BODIES[bn]["hand"]
    w = arm_pts(bn, d)[-1]
    s = Shape()

    def at(x, y, z):  # x to the outside, in hand units
        return w + v3((d * x, y, z)) * k

    s.add(Cone(at(-0.001, 0, 0.016), at(0.002, -0.002, -0.012), 0.0195 * BODIES[bn]["arm"] ** 0.5, 0.0165))
    s.add(Box(at(0.003, -0.002, -0.027), v3((0.0125, 0.0225, 0.021)) * k, 0.011 * k, rot(0, d * 0.10, 0)), 0.014)
    for i, (y, L, r) in enumerate(((-0.0175, 0.029, 0.0074), (-0.0058, 0.033, 0.0077), (0.0062, 0.031, 0.0074), (0.0172, 0.024, 0.0066))):
        a = at(0.0045, y, -0.044)
        b = a + v3((-d * 0.0045, -0.0006 * (i - 1.5), -L * 0.56)) * k
        c = b + v3((-d * 0.0115, 0, -L * 0.46)) * k
        s.add(Sweep([a, b, c], [r * k, r * 0.98 * k, r * 0.84 * k], up=(0, -1, 0), n=9), 0.0028)
    t0, t1, t2 = at(-0.002, -0.017, -0.014), at(-0.006, -0.0315, -0.030), at(-0.0105, -0.0345, -0.0475)
    s.add(Sweep([t0, t1, t2], [0.0095 * k, 0.0088 * k, 0.0070 * k], up=(d, 0, 0), n=9), 0.007)
    return s


def skin_paint(knee=False):
    def f(P, N):
        C = np.ones((len(P), 3))
        # warmer fingertips and knees
        w = ss(0.305, 0.285, P[:, 2]) * (np.abs(P[:, 0]) > 0.1) * 0.35
        if knee:
            w = 0.28 * np.exp(-((P[:, 2] - KNEE) / 0.022) ** 2) * (N[:, 1] < -0.3)
        return C * (1 - w[:, None] * (1 - np.array([1.0, 0.70, 0.64])[None]))
    return f


def build_body(bn, M, piv):
    pre = f"body_{bn}"
    t = torso(bn)
    t.add(Cone((0, 0.020, 0.57), (0, 0.022, 0.612), 0.046), 0.03)
    # _X parts are left out when a garment hides them (manifest `covers`)
    sculpt(f"{pre}_Xtorso", t, M["skin"], piv["root"], tris=700, h=0.0035)
    for d, a, l in ((-1, "armL", "legL"), (1, "armR", "legR")):
        s = Shape(("add", arm(bn, d), 0))
        s.ops += [("add", p, max(k, 0.004)) for _, p, k in hand(bn, d).ops]
        w = arm_pts(bn, d)[-1]
        cut = w[2] + 0.018
        sculpt(f"{pre}_hand_{a}", s, M["skin"], piv[a], tris=950, h=0.0013, lo=w - v3((0.06, 0.07, 0.10)), hi=w + v3((0.06, 0.07, 0.03)), keep=lambda P, z=cut: P[:, 2] < z, color=skin_paint(), cavity=0.45, reach=0.003, soft=0.8)
        sculpt(f"{pre}_Xarm_{a}", s, M["skin"], piv[a], tris=420, h=0.0020, keep=lambda P, z=cut: P[:, 2] > z - 0.004)
        q = Shape(("add", Sweep(leg_pts(d), leg_r(bn), up=(0, -1, 0), n=22), 0))
        q.add(Ell((d * 0.058, -0.022, KNEE + 0.003), (0.020, 0.018, 0.022)), 0.02)  # kneecap
        q.add(Ell((d * 0.058, 0.018, 0.150), (0.026, 0.024, 0.045)), 0.025)  # calf
        sculpt(f"{pre}_Xleg_{l}", q, M["skin"], piv[l], tris=520, h=0.0022, color=skin_paint(True))
