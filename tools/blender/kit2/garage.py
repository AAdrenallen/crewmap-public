"""
Twelve more rides. The cars share a surfacing toolkit (Car: shell, real openings, glass, cabin) but nothing visible:
each has its own proportions, face, roof and joke. The others are designed one by one.
"""
import math

import numpy as np

from rides import F, SIDE, gau, pose, sit, steering, wheel
from common import empty
from sdf import Box, Cone, Ell, Fn, Lathe, Prism, Shape, Sweep, Torus, bake_ao, catmull, link, mesh_from, patch, rot, sculpt, set_colors, smax, smin, ss, unit, v3

PI = math.pi
AO = dict(rays=28, dist=0.40, strength=0.85, tint=(0.38, 0.37, 0.43))


def col(v):
    return lambda P, N: np.full((len(P), 3), v)


class Car:
    """
    Car body from a side profile [(y, z)]: plan taper, tumblehome, arches, a hollow cabin with cut windows, and glass.
    openings(x, y, z) < 0 is where the shell is cut; panes(...) < 0 is where glass goes.
    """

    def __init__(self, model, M, W, profile, taper, wheels, belt=0.95, hips=(), floor=0.24, edge=0.10, room=None, n=70, well=0.065):
        self.model, self.M, self.par, self.pre = model, M, empty(f"car_{model}"), f"car_{model}"
        self.W, self.taper, self.belt, self.objs = W, taper, belt, []
        self.wy0, self.wy1, self.wr, self.wx, self.ww = wheels
        P = np.array(catmull(profile, n)) if n else np.array(profile)
        self.y0, self.y1, self.z1 = P[:, 0].min(), P[:, 0].max(), P[:, 1].max()
        body = Prism(P, "x", -W, W, edge)
        self.outer = Shape(("add", Fn(lambda x, y, z: body.ev(x / taper(y, z), y, z) * F(0.93), (-W * 1.05, self.y0 - 0.03, floor), (W * 1.05, self.y1 + 0.03, self.z1 + 0.03)), 0))
        for y, x, r in hips:
            self.outer.both(lambda d, y=y, x=x, r=r: Ell((d * x, y, r[3] if len(r) > 3 else 0.50), r[:3]), 0.10)
        self.outer.cut(Box((0, 0, floor + 2), (4, 4, 2)), 0.05)
        self.floor, self.room_box = floor, room or (-0.7, 1.2, 0.46)
        self.openings = self.panes = None
        self.grooves = []
        self.lo, self.hi = (-W * 1.12, self.y0 - 0.06, floor - 0.02), (W * 1.12, self.y1 + 0.08, self.z1 + 0.06)
        self.well = well

    def ev(self, x, y, z):
        d = None
        for op, p, k in self.outer.ops:
            e = p.ev(x, y, z)
            d = e if d is None else (smax(d, e, k) if op == "int" else smax(d, -e, k) if op == "sub" else smin(d, e, k))
        return d

    def room(self, x, y, z):
        a, b, f = self.room_box
        return smax(smax(self.ev(x, y, z) + F(0.055), F(f) - z, 0.08), np.maximum(F(a) - y, y - F(b)), 0.10)

    def skin(self, d, y, z):
        return self.outer.ray((0, y, z), (d, 0, 0), self.W * 1.5, 900)

    def nose(self, x, z):
        return self.outer.front(x, z, self.y0 - 0.2, 0.2, 900)

    def rear(self, x, z):
        q = self.outer.ray((x, 0, z), (0, 1, 0), 2.6, 1400)
        return float(q[1])

    def top(self, x, y, z=0.5):
        return float(self.outer.ray((x, y, z), (0, 0, 1), 2.0, 1200)[2])

    def add(self, tag, s, mat, tris, h, **k):
        o = sculpt(f"{self.pre}_{tag}", s, self.M[mat], self.par, tris=tris, h=h, **k)
        self.objs.append(o)
        return o

    def shell(self, tris=6500, h=0.0165, split=None, upper="gloss", sill=None, inner="cabin", cut_k=0.022):
        car = Shape(("add", Fn(self.ev, self.lo, self.hi), 0))
        for d in (-1, 1):
            for y in (self.wy0, self.wy1):
                R = self.wr + self.well
                car.sub(Lathe((d * (self.wx + 0.35), y, self.wr + 0.01), [(0, -0.58), (R, -0.58), (R, 0.60), (0, 0.60)], 0.0, SIDE), 0.025)

        def shut(dd, x, y, z):
            if self.openings is not None:
                dd = smax(dd, -self.room(x, y, z), 0.02)
                dd = smax(dd, -self.openings(x, y, z), cut_k)
            for g in self.grooves:
                dd = dd + g(x, y, z)
            return dd.astype(F)
        car.warp(shut)
        self.car = car
        rm = lambda P: self.room(*[P[:, i].astype(F) for i in range(3)])  # noqa: E731

        def part(lo_f, hi_f, grow=0.0):
            s = car.copy()
            return s.warp(lambda d, x, y, z: smax(smax(d - F(grow), lo_f(x, y) - z, 0.006), z - hi_f(x, y), 0.006).astype(F))
        big = lambda x, y: F(9.0)  # noqa: E731
        lo_paint = (lambda x, y: F(sill)) if sill else (lambda x, y: F(-9))
        keep = (lambda P: rm(P) > 0.012) if self.openings is not None else None
        self.add("body", part(lo_paint, (lambda x, y: split(x, y) + F(0.004)) if split else big), "paint", tris, h, lo=self.lo, hi=self.hi, keep=keep, cavity=0.5, reach=0.018, soft=0.9)
        if split:
            self.add("upper", part(split, big, 0.003), upper, int(tris * 0.5), h, lo=self.lo, hi=self.hi)
        if sill:
            self.add("clad", part(lambda x, y: F(-9), lambda x, y: F(sill + 0.005), 0.006), "trim", 1300, h * 1.2, lo=self.lo, hi=self.hi)
        if self.openings is not None and inner:
            self.add("inner", car, inner, 1400, h * 1.3, lo=self.lo, hi=self.hi, keep=lambda P: (rm(P) < 0.034) & (P[:, 2] < self.belt + 0.04))

    def glass(self, tris=1500, depth=0.028, z0=None, h=0.013, screen=None):
        """screen = (y, z): the windscreen ends there; behind it the roof is open over the driver."""
        f = self.panes or self.openings
        if screen:
            panes = f
            f = lambda x, y, z: np.maximum(panes(x, y, z), np.minimum(np.minimum(y - F(screen[0]), F(0.55) - y), z - F(screen[1])))  # noqa: E731
        g = Shape(("add", Fn(lambda x, y, z: smax(np.abs(self.ev(x, y, z) + F(depth)) - F(0.010), f(x, y, z) - F(0.034), 0.004), self.lo, self.hi), 0))
        lo = v3(self.lo)
        lo[2] = z0 or self.belt - 0.05
        return sculpt(f"{self.pre}_glass", g, self.M["glass"], self.par, tris=tris, h=h, lo=lo, hi=self.hi, keep=lambda P: self.ev(*[P[:, i].astype(F) for i in range(3)]) > -(depth + 0.002))

    def lines(self, paths, r=0.0085, mat="trim", tris=1100, tag="shut"):
        """Shut lines and trims as fine inlays on the skin."""
        s = Shape()
        for d, pts in paths:
            s.add(Sweep([self.skin(d, y, z) + v3((d * r * 0.25, 0, 0)) for y, z in pts], r, r * 0.6, up=(d, 0, 0), n=5 * len(pts)))
        return self.add(tag, s, mat, tris, 0.0052 if r < 0.012 else 0.009)

    def wells(self):
        s = Shape()
        for d in (-1, 1):
            for y in (self.wy0, self.wy1):
                R = self.wr
                s.add(Lathe((d * (self.wx - 0.14), y, R + 0.01), [(0, -0.10), (R + self.well + 0.01, -0.10), (R + self.well + 0.01, 0.12), (R + self.well - 0.015, 0.12), (R + self.well - 0.015, -0.07), (0, -0.07)], 0.0, SIDE if d > 0 else rot(0, -PI / 2, 0)))
        s.cut(Box((0, 0, self.floor + 1.03), (4, 4, 1.0)))
        self.add("wells", s, "trim", 900, 0.016)

    def wheels(self, **k):
        for d in (-1, 1):
            for y, n in ((self.wy0, "f"), (self.wy1, "r")):
                self.objs += wheel(f"{self.pre}_w{n}{d}", self.M, self.par, d * self.wx, y, self.wr, self.ww, d, **k)

    def seats(self, xs=(-0.30, 0.30), y=0.18, z=0.53, w=0.21, mat="accent_seat", bench=None, h=0.30, tris=1300):
        s = Shape()
        for x in xs:
            s.add(Box((x, y, z), (w, 0.24, 0.085), 0.07), 0)
            s.add(Box((x, y + 0.27, z + h), (w * 0.94, 0.070, h), 0.065, rot(-0.18, 0, 0)), 0.05)
            s.add(Box((x, y + 0.36, z + h * 2 + 0.05), (w * 0.5, 0.045, 0.070), 0.04, rot(-0.18, 0, 0)), 0.02)
        if bench:
            s.add(Box((0, bench, z + 0.20), (0.54, 0.09, 0.24), 0.07, rot(-0.2, 0, 0)), 0)
        self.add("seats", s, mat, tris, 0.018, cavity=0.4, reach=0.02)

    def dash(self, y, z, w=0.60):
        self.add("dash", Shape(("add", Box((0, y, z), (w, 0.12, 0.09), 0.07), 0)), "cabin", 300, 0.018)

    def lamp(self, tag, pts, r, mat="light", ring=None, squash=0.35, ry=None):
        """Round lamps standing on the surface; pts = [(x, y, z, yaw)]."""
        s, g = Shape(), Shape()
        for x, y, z, a in pts:
            R = rot(PI / 2, 0, a)
            s.add(Ell((x, y, z), (r, r if ry is None else ry, r * squash), R))
            if ring:
                g.add(Torus((x, y - 0.002, z), (r * 1.04, (r if ry is None else ry) * 1.04), r * 0.17, R))
        self.add(tag, s, mat, 200 * len(pts), r / 7)
        if ring:
            self.add(tag + "ring", g, ring, 320 * len(pts), r / 9)

    def done(self):
        bake_ao(self.objs, **AO)


def quad(pts, n=36):
    """Rounded window outline."""
    return catmull([*pts, pts[0]], n)[:-1]


def driver(scale, seat, rider, hands, legs=(-1.50, 0.05), knee=(0.30, 0.30), head=(-0.12, 0.0), lean=0.0, feet=(None, None)):
    return sit({"scale": scale, "seat": list(seat), "rider": rider, "pose": pose(legs=legs, knee=knee, head=head, lean=lean)}, hands=hands, feet=feet)


# ------------------------------------------------------------------------------------------------ cars


def compact(M):
    """A smiling little city bubble from another decade: round all over, chrome bumpers, canvas roof rolled back."""
    prof = [(-1.30, 0.28), (-1.37, 0.46), (-1.34, 0.66), (-1.20, 0.82), (-0.92, 0.91), (-0.66, 0.97), (-0.52, 1.12), (-0.30, 1.42), (0.00, 1.60), (0.38, 1.62), (0.74, 1.50), (1.02, 1.24), (1.22, 0.94), (1.32, 0.68), (1.30, 0.42), (1.22, 0.28)]
    tp = lambda y, z: (1 - F(0.24) * np.clip(-(y + F(0.45)) / F(0.92), 0, 1) ** 2 - F(0.24) * np.clip((y - F(0.45)) / F(0.87), 0, 1) ** 2) * (1 - F(0.26) * np.clip((z - F(0.92)) / F(0.7), 0, 1.1) ** 1.3)  # noqa: E731
    c = Car("compact", M, 0.80, prof, tp, (-0.84, 0.84, 0.31, 0.68, 0.22), belt=0.93, hips=[(-0.84, 0.60, (0.22, 0.46, 0.36)), (0.84, 0.60, (0.22, 0.46, 0.36))], edge=0.20, room=(-0.60, 0.92, 0.44))
    front = Prism(quad([(-0.60, -0.70), (0, -0.78), (0.60, -0.70), (0.50, 0.02), (0, 0.02), (-0.50, 0.02)]), "z", 0.985, 1.9)
    roof = Prism(quad([(-0.44, -0.10), (0.44, -0.10), (0.54, 0.30), (0.50, 0.68), (-0.50, 0.68), (-0.54, 0.30)]), "z", 1.2, 2.0)
    rear = Prism(quad([(-0.32, 0.92), (0.32, 0.92), (0.38, 1.14), (-0.38, 1.14)]), "z", 1.05, 1.45)
    sides = [Prism(quad([(-0.44, 1.01), (0.20, 1.00), (0.20, 1.44), (-0.16, 1.42)]), "x", -2, 2), Prism(quad([(0.32, 1.00), (0.80, 1.02), (0.78, 1.24), (0.32, 1.43)]), "x", -2, 2)]
    c.panes = lambda x, y, z: np.minimum(np.minimum(front.ev(x, y, z), rear.ev(x, y, z)), np.minimum(sides[0].d2(y, z), sides[1].d2(y, z)))
    c.openings = lambda x, y, z: np.minimum(c.panes(x, y, z), roof.ev(x, y, z))
    split = lambda x, y: F(0.60) + F(0.10) * ss(-1.0, 1.0, y)  # noqa: E731
    c.shell(split=None, tris=6800)
    c.glass(screen=(-0.24, 1.44))
    c.wells()
    # cream lower two-tone band under a chrome strip
    strip = [(-1.18, 0.62), (-0.80, 0.665), (-0.30, 0.69), (0.30, 0.70), (0.80, 0.70), (1.14, 0.68)]
    c.lines([(d, strip) for d in (-1, 1)], 0.017, "chrome", 700, "strip")
    c.lines([(d, [(-0.50, 0.94), (-0.52, 0.66), (-0.42, 0.42), (0.10, 0.38), (0.26, 0.48), (0.28, 0.94)]) for d in (-1, 1)])
    c.lamp("eyes", [(d * 0.40, c.nose(d * 0.40, 0.70) - 0.012, 0.70, d * 0.42) for d in (-1, 1)], 0.120, ring="chrome")
    c.lamp("park", [(d * 0.44, c.nose(d * 0.44, 0.50) - 0.004, 0.50, d * 0.5) for d in (-1, 1)], 0.040, "amber", ring="chrome")
    c.lamp("tail", [(d * 0.46, c.rear(d * 0.46, 0.68) + 0.006, 0.68, PI + d * -0.5) for d in (-1, 1)], 0.062, "tail", ring="chrome")
    s = Shape()  # the smile: two slats, and bumpers with overriders
    for z, w in ((0.555, 0.20), (0.505, 0.15)):
        s.add(Sweep([(x, c.nose(x, z + 0.10 * (x / w) ** 2 * 0.35) - 0.004, z + 0.035 * (x / w) ** 2) for x in np.linspace(-w, w, 7)], 0.013, up=(0, 0, 1), n=20))
    for yy, sg in ((c.y0 - 0.055, -1), (c.y1 + 0.055, 1)):
        s.add(Sweep([(-0.60, yy - sg * 0.30, 0.38), (-0.44, yy - sg * 0.07, 0.38), (0, yy, 0.38), (0.44, yy - sg * 0.07, 0.38), (0.60, yy - sg * 0.30, 0.38)], 0.045, 0.026, up=(0, sg, 0), n=30))
        for d in (-1, 1):
            s.add(Sweep([(d * 0.24, yy + sg * 0.012, 0.32), (d * 0.24, yy + sg * 0.030, 0.40), (d * 0.24, yy + sg * 0.004, 0.48)], 0.026, up=(0, sg, 0), n=8))
    for d in (-1, 1):  # mirrors and handles
        q = c.skin(d, -0.44, 0.98)
        s.add(Cone(q, q + v3((d * 0.07, -0.02, 0.05)), 0.012)).add(Ell(q + v3((d * 0.09, -0.02, 0.065)), (0.018, 0.012, 0.055), None)).add(Torus(q + v3((d * 0.09, -0.02, 0.07)), 0.048, 0.016, rot(PI / 2, 0, 0)))
        s.add(Box(c.skin(d, 0.14, 0.82), (0.018, 0.075, 0.014), 0.012))
    c.add("chrome", s, "chrome", 2600, 0.0115)
    cv = Shape()  # canvas roof rolled up behind the opening, lip spoiler
    for k, (y, z, r) in enumerate(((0.70, 0.050, 0.060), (0.79, 0.030, 0.050))):
        cv.add(Sweep([(x, y, c.top(x, y) + z - 0.02) for x in np.linspace(-0.42, 0.42, 7)], r, up=(0, 0, 1), n=18), 0.02)
    cv.warp(lambda d, x, y, z: (d + F(0.006) * np.sin(x * F(34)) * np.cos(y * F(40))).astype(F))
    c.add("canvas", cv, "accent", 900, 0.014)
    lip = Shape(("add", Sweep([(x, 1.02 - 0.10 * (x / 0.5) ** 2, c.top(x, 1.02) + 0.018) for x in np.linspace(-0.40, 0.40, 7)], 0.060, 0.012, up=(0, 0.6, 1), n=16), 0))
    c.add("lip", lip, "paint", 300, 0.010)
    c.add("plate", Shape(("add", Box((0, c.rear(0, 0.56) + 0.006, 0.56), (0.15, 0.012, 0.042), 0.010), 0)), "accent", 120, 0.010)
    c.seats(xs=(-0.27, 0.20), y=0.16, z=0.50, w=0.20, bench=None, h=0.26)
    c.dash(-0.52, 0.86, 0.50)
    c.objs.append(steering(c.pre, M, c.par, (0.20, -0.33, 0.96), 0.145, 1.0))
    c.wheels(rim="accent", spokes=0, hub="chrome")
    c.done()
    del split
    return driver(0.355, (0.20, 0.13, 0.62), 0.60, ((0.07, -0.275, 1.00), (0.33, -0.275, 1.00)))


def suv(M):
    """An upright expedition truck: flat screen, bull bar, snorkel, roof rack with a light bar, spare wheel on the door."""
    prof = [(-1.52, 0.44), (-1.56, 0.60), (-1.55, 0.98), (-1.48, 1.07), (-0.80, 1.13), (-0.70, 1.20), (-0.56, 1.72), (-0.48, 1.80), (0.6, 1.84), (1.34, 1.81), (1.44, 1.72), (1.50, 1.10), (1.52, 0.60), (1.48, 0.44)]
    tp = lambda y, z: (1 - F(0.05) * np.clip(-(y + F(0.9)) / F(0.65), 0, 1) ** 2) * (1 - F(0.10) * np.clip((z - F(1.10)) / F(0.74), 0, 1))  # noqa: E731
    c = Car("suv", M, 0.80, prof, tp, (-0.96, 0.98, 0.44, 0.74, 0.30), belt=1.13, floor=0.40, edge=0.09, n=0, room=(-0.68, 1.36, 0.62), well=0.08)
    front = Prism([(-0.66, -0.86), (0.66, -0.86), (0.62, -0.30), (-0.62, -0.30)], "z", 1.20, 2.1, 0.02)
    roof = Prism(quad([(-0.60, -0.40), (0.60, -0.40), (0.62, 0.58), (-0.62, 0.58)], 24), "z", 1.5, 2.2)
    sides = [Prism(quad(q, 28), "x", -2, 2) for q in ([(-0.56, 1.21), (0.02, 1.21), (0.02, 1.71), (-0.44, 1.71)], [(0.14, 1.21), (0.66, 1.21), (0.66, 1.71), (0.14, 1.71)], [(0.80, 1.23), (1.32, 1.23), (1.30, 1.69), (0.80, 1.71)])]
    rear = Prism([(-0.52, 1.24), (0.52, 1.24), (0.50, 1.68), (-0.50, 1.68)], "y", 1.2, 1.7, 0.02)

    def panes(x, y, z):
        d = np.minimum(front.ev(x, y, z), rear.ev(x, y, z))
        for s in sides:
            d = np.minimum(d, s.d2(y, z))
        return d
    c.panes = panes
    c.openings = lambda x, y, z: np.minimum(panes(x, y, z), roof.ev(x, y, z))
    c.grooves = [lambda x, y, z: F(0.030) * ss(0.44, 0.40, np.abs(x)) * (y < -0.85) * (z > 1.02) * F(-1)]
    c.shell(tris=6200, split=lambda x, y: F(1.755) + 0 * y, upper="accent", sill=0.575)
    c.glass(z0=1.12, screen=(-0.52, 1.72))
    c.wells()
    c.lines([(d, p) for d in (-1, 1) for p in ([(-0.66, 1.14), (-0.66, 0.62), (0.08, 0.60), (0.08, 1.74)], [(0.08, 0.60), (0.60, 0.62), (0.70, 0.80), (0.73, 1.74)])])
    ar = Shape()  # square-shouldered arch flares and steps
    for d in (-1, 1):
        for y in (c.wy0, c.wy1):
            ar.add(Sweep([(d * 0.835, y + 0.545 * math.cos(a) * (abs(math.cos(a)) ** -0.25 if abs(math.cos(a)) > 0.02 else 1), 0.45 + 0.545 * max(0, math.sin(a)) ** 0.75) for a in np.linspace(0.02, PI - 0.02, 13)], 0.055, 0.060, up=(d, 0, 0), n=36), 0.02)
        ar.add(Sweep([(d * 0.87, -0.42, 0.47), (d * 0.90, 0, 0.46), (d * 0.87, 0.44, 0.47)], 0.070, 0.024, up=(0, 0, 1), n=12), 0.02)
    c.add("arches", ar, "trim", 2200, 0.015)
    g = Shape(("add", Box((0, c.y0 - 0.002, 0.82), (0.46, 0.030, 0.145), 0.05), 0))
    for z in (0.755, 0.885):  # two broad intakes across, winch plate between them
        g.sub(Box((0, c.y0 - 0.04, z), (0.36, 0.030, 0.034), 0.03), 0.004)
    c.add("grille", g, "gloss", 900, 0.012)
    ey, eb = Shape(), Shape()  # square lamps in deep frames
    for d in (-1, 1):
        ey.add(Box((d * 0.585, c.y0 - 0.030, 0.825), (0.088, 0.024, 0.098), 0.045))
        eb.add(Box((d * 0.585, c.y0 - 0.006, 0.825), (0.112, 0.030, 0.124), 0.055))
    c.add("eyes", ey, "light", 420, 0.0125)
    c.add("eyebox", eb, "gloss", 320, 0.0145)
    c.lamp("park", [(d * 0.69, c.y0 + 0.004, 0.99, 0) for d in (-1, 1)], 0.040, "amber")
    b = Shape()  # bull bar, rack, light bar, ladder
    for x in (-0.30, 0.30):
        b.add(Sweep([(x, -1.52, 0.50), (x, -1.76, 0.56), (x, -1.76, 0.98), (x, -1.66, 1.06)], 0.030, up=(1, 0, 0), n=18))
    b.add(Sweep([(-0.74, -1.58, 0.70), (-0.62, -1.74, 0.70), (0, -1.77, 0.70), (0.62, -1.74, 0.70), (0.74, -1.58, 0.70)], 0.030, up=(0, 0, 1), n=26)).add(Sweep([(-0.30, -1.76, 0.95), (0, -1.77, 0.96), (0.30, -1.76, 0.95)], 0.028, up=(0, 0, 1), n=9))
    for x in (-0.60, 0.60):
        b.add(Sweep([(x, 0.66, 1.85), (x, 0.68, 1.95), (x, 0.92, 1.965), (x, 1.24, 1.95), (x, 1.27, 1.85)], 0.024, up=(1, 0, 0), n=24))
    for y in np.linspace(0.76, 1.22, 4):
        b.add(Cone((-0.60, y, 1.945), (0.60, y, 1.945), 0.018))
    b.add(Cone((-0.60, 0.68, 1.945), (0.60, 0.68, 1.945), 0.020))
    c.add("rack", b, "trim", 3000, 0.0115)
    lb = Shape(("add", Box((0, 0.64, 1.985), (0.50, 0.050, 0.055), 0.035), 0))
    c.add("barcase", lb, "gloss", 260, 0.014)
    c.lamp("bar", [(x, 0.592, 1.985, 0) for x in (-0.36, -0.12, 0.12, 0.36)], 0.044, "light", squash=0.4)
    lug = Shape(("add", Box((-0.26, 0.98, 2.045), (0.26, 0.21, 0.095), 0.045), 0))  # luggage under a strap
    lug.add(Box((0.30, 0.97, 2.025), (0.20, 0.23, 0.075), 0.07), 0)
    c.add("luggage", lug, "accent_seat", 700, 0.018, cavity=0.4, reach=0.02)
    sn = Shape(("add", Sweep([(0.80, -0.98, 1.02), (0.86, -0.80, 1.10), (0.84, -0.66, 1.40), (0.80, -0.56, 1.86), (0.80, -0.62, 1.93)], 0.040, up=(1, 0, 0), n=24), 0))
    c.add("snorkel", sn, "trim", 500, 0.014)
    c.objs += wheel(c.pre + "_spare", M, c.par, 0, 0, 0.36, 0.24, 1, hub="accent")
    for o in c.objs[-4:]:  # lay the spare against the back door
        P = np.array([v.co for v in o.data.vertices])
        Q = np.column_stack([P[:, 1], P[:, 0] + 1.66, P[:, 2] + 0.60])
        o.data.vertices.foreach_set("co", Q.astype(np.float32).ravel())
        from sdf import normals_of, set_normals
        N = normals_of(o.data)
        o.data.flip_normals()
        set_normals(o.data, np.column_stack([N[:, 1], N[:, 0], N[:, 2]]))
    c.lamp("tail", [(d * 0.68, c.rear(d * 0.6, 0.86) + 0.004, 0.86, PI) for d in (-1, 1)], 0.050, "tail", ry=0.085)
    mi = Shape()
    for d in (-1, 1):
        mi.add(Box((d * 0.93, -0.60, 1.30), (0.060, 0.030, 0.090), 0.028)).add(Cone((d * 0.76, -0.58, 1.24), (d * 0.90, -0.59, 1.27), 0.020))
        mi.add(Box(c.skin(d, -0.04, 1.03), (0.018, 0.075, 0.017), 0.014)).add(Box(c.skin(d, 0.60, 1.03), (0.018, 0.075, 0.017), 0.014))
    c.add("mirror", mi, "trim", 600, 0.0125)
    c.seats(xs=(-0.30, 0.20), y=0.10, z=0.70, bench=0.95)
    c.dash(-0.55, 1.10)
    c.objs.append(steering(c.pre, M, c.par, (0.20, -0.36, 1.10), 0.155, 0.95))
    c.wheels(tread=16, spokes=6, hub="trim")
    c.done()
    return driver(0.315, (0.20, 0.02, 0.71), 0.62, ((0.06, -0.32, 1.14), (0.34, -0.32, 1.14)))


def sports(M):
    """A low mid-engine wedge: scooped flanks, targa top, a wing on struts and a ribbed engine lid."""
    prof = [(-1.70, 0.20), (-1.80, 0.31), (-1.74, 0.42), (-1.30, 0.58), (-0.78, 0.70), (-0.52, 0.80), (-0.10, 1.10), (0.12, 1.18), (0.50, 1.17), (0.80, 1.06), (1.24, 0.92), (1.56, 0.86), (1.66, 0.70), (1.62, 0.40), (1.54, 0.22)]
    tp = lambda y, z: (1 - F(0.13) * np.clip(-(y + F(1.0)) / F(0.8), 0, 1) ** 2 - F(0.13) * gau(y + F(0.10), 0.45) * ss(0.25, 0.7, z)) * (1 - F(0.40) * np.clip((z - F(0.74)) / F(0.45), 0, 1.1))  # noqa: E731
    c = Car("sports", M, 0.92, prof, tp, (-1.12, 1.04, 0.35, 0.80, 0.30), belt=0.79, floor=0.17, edge=0.10, hips=[(-1.12, 0.77, (0.19, 0.56, 0.33, 0.50)), (1.04, 0.80, (0.20, 0.58, 0.44, 0.44))], room=(-0.62, 0.62, 0.34), well=0.045)
    front = Prism(quad([(-0.62, -0.66), (0, -0.74), (0.62, -0.66), (0.46, -0.06), (0, -0.08), (-0.46, -0.06)]), "z", 0.795, 1.6)
    roof = Prism(quad([(-0.46, -0.14), (0.46, -0.14), (0.42, 0.50), (-0.42, 0.50)], 24), "z", 0.95, 1.6)
    sides = Prism(quad([(-0.48, 0.835), (0.44, 0.835), (0.42, 1.00), (0.12, 1.11), (-0.12, 1.06)]), "x", -2, 2)
    c.panes = lambda x, y, z: np.minimum(front.ev(x, y, z), sides.d2(y, z))
    c.openings = lambda x, y, z: np.minimum(c.panes(x, y, z), roof.ev(x, y, z))
    scoop = Prism(quad([(-0.20, 0.52), (0.62, 0.74), (0.66, 0.46), (0.30, 0.38)], 28), "x", -2, 2)
    c.grooves = [lambda x, y, z: F(0.075) * ss(0.02, -0.08, scoop.d2(y, z)) * ss(-0.25, 0.55, y) * (np.abs(x) > 0.4), lambda x, y, z: F(0.018) * gau(np.abs(x) - F(0.30) - F(0.10) * (y + F(1.7)), 0.03) * (y < -0.6) * (z > 0.45)]
    c.shell(tris=7600, split=lambda x, y: F(9) + 0 * y, sill=0.245)
    bpy_drop(c, "upper")
    c.glass(z0=0.74)
    c.wells()
    c.lines([(d, [(-0.52, 0.80), (-0.56, 0.52), (-0.44, 0.30), (0.16, 0.30), (0.40, 0.62), (0.44, 0.84)]) for d in (-1, 1)])
    dk = Shape()  # black: intakes, louvres, splitter, diffuser, wing struts
    for d in (-1, 1):
        dk.add(Box((d * 0.52, c.nose(d * 0.52, 0.34) + 0.050, 0.335), (0.17, 0.06, 0.055), 0.03, rot(0, 0, d * 0.25)))
        q = c.skin(d, 0.52, 0.56)
        dk.add(Box(q + v3((-d * 0.035, 0, 0)), (0.035, 0.10, 0.12), 0.03, rot(0, 0, d * 0.35)))
        dk.add(Box((d * 0.44, 1.42, 1.03), (0.022, 0.075, 0.15), 0.014, rot(-0.25, 0, 0)))
    for i, y in enumerate((0.66, 0.78, 0.90, 1.02, 1.14)):
        dk.add(Box((0, y, c.top(0, y) + 0.004), (0.33 - 0.015 * i, 0.030, 0.016), 0.010, rot(0.35, 0, 0)))
    dk.add(Box((0, c.y0 + 0.10, 0.195), (0.74, 0.20, 0.016), 0.014))
    dk.add(Box((0, 1.60, 0.33), (0.56, 0.06, 0.075), 0.03))
    for x in (-0.36, -0.18, 0.18, 0.36):
        dk.add(Box((x, 1.66, 0.28), (0.010, 0.08, 0.07), 0.006))
    c.add("black", dk, "gloss", 3000, 0.0125)
    w = Shape(("add", Sweep([(-0.86, 1.46, 1.175), (0, 1.47, 1.19), (0.86, 1.46, 1.175)], 0.135, 0.018, up=(0, -0.20, 1), n=16), 0))
    for d in (-1, 1):
        w.add(Box((d * 0.865, 1.47, 1.165), (0.014, 0.16, 0.075), 0.012), 0.004)
    c.add("wing", w, "paint", 900, 0.0125)
    st = Shape()  # stripe over the nose
    for d in (-1, 1):
        st.add(Sweep([(d * 0.115, y, c.top(d * 0.115, y, 0.3) + 0.001) for y in (-1.62, -1.40, -1.15, -0.95, -0.76)], 0.062, 0.006, up=(0, 0, 1), n=24))
    c.add("stripe", st, "accent", 700, 0.0085)
    c.lamp("eyes", [(d * 0.56, c.nose(d * 0.56, 0.475) + 0.012, 0.475, d * 0.45) for d in (-1, 1)], 0.150, "light", ry=0.034, ring="gloss")
    tl = Shape()
    for d in (-1, 1):
        for k in (0.34, 0.56):
            tl.add(Torus((d * k, c.rear(d * k, 0.66) + 0.004, 0.66), 0.062, 0.018, rot(PI / 2, 0, 0)))
    c.add("tail", tl, "tail", 1000, 0.009)
    ex = Shape()
    for x in (-0.13, -0.045, 0.045, 0.13):
        ex.add(Cone((x, 1.56, 0.44), (x, 1.72, 0.445), 0.036, 0.039)).sub(Cone((x, 1.68, 0.445), (x, 1.80, 0.45), 0.027))
    c.add("exhaust", ex, "chrome", 700, 0.0085)
    mi = Shape()
    for d in (-1, 1):
        mi.add(Ell((d * 0.92, -0.36, 0.90), (0.080, 0.050, 0.038), rot(0, 0, d * 0.2))).add(Cone((d * 0.72, -0.34, 0.83), (d * 0.88, -0.35, 0.89), 0.015))
    c.add("mirror", mi, "paint", 400, 0.011)
    c.seats(xs=(-0.27, 0.22), y=0.09, z=0.36, w=0.19, h=0.22, tris=900)
    c.dash(-0.46, 0.72, 0.52)
    c.objs.append(steering(c.pre, M, c.par, (0.22, -0.32, 0.80), 0.125, 1.15))
    c.wheels(spokes=10, tread=26, hub="paint")
    c.done()
    return driver(0.325, (0.22, 0.12, 0.49), 0.62, ((0.10, -0.28, 0.83), (0.34, -0.28, 0.83)), legs=(-1.46, 0.05), knee=(0.45, 0.45), lean=-0.12)


def bpy_drop(c, tag):
    import bpy
    for o in [o for o in c.objs if o.name.endswith("_" + tag)]:
        c.objs.remove(o)
        bpy.data.objects.remove(o)


def van(M):
    """A surf camper of our own: one panoramic screen, paint that dives towards the tail, tall lamps, timber grille, boards on top."""
    prof = [(-1.52, 0.34), (-1.62, 0.50), (-1.63, 0.78), (-1.57, 0.98), (-1.45, 1.13), (-1.22, 1.62), (-1.06, 1.79), (-0.80, 1.87), (0.8, 1.88), (1.36, 1.84), (1.50, 1.70), (1.57, 1.10), (1.57, 0.52), (1.50, 0.34)]
    tp = lambda y, z: (1 - F(0.10) * np.clip(-(y + F(1.0)) / F(0.6), 0, 1) ** 2 - F(0.05) * np.clip((y - F(1.0)) / F(0.6), 0, 1) ** 2) * (1 - F(0.13) * np.clip((z - F(1.05)) / F(0.85), 0, 1) ** 1.3)  # noqa: E731
    c = Car("van", M, 0.80, prof, tp, (-0.98, 0.98, 0.33, 0.70, 0.24), belt=1.10, floor=0.30, edge=0.16, room=(-1.42, 1.36, 0.50))
    front = Prism(quad([(-0.68, -1.75), (0.68, -1.75), (0.60, -1.00), (-0.60, -1.00)], 24), "z", 1.20, 2.1)
    roof = Prism(quad([(-0.56, -1.10), (0.56, -1.10), (0.56, 0.06), (-0.56, 0.06)], 24), "z", 1.5, 2.2)
    sides = [Prism(quad(q, 28), "x", -2, 2) for q in ([(-1.24, 1.20), (-0.62, 1.20), (-0.62, 1.66), (-1.06, 1.66)], [(-0.48, 1.20), (0.10, 1.20), (0.10, 1.66), (-0.48, 1.66)], [(0.24, 1.20), (0.78, 1.20), (0.78, 1.66), (0.24, 1.66)], [(0.92, 1.20), (1.38, 1.20), (1.32, 1.64), (0.92, 1.66)])]
    rear = Prism([(-0.50, 1.24), (0.50, 1.24), (0.46, 1.64), (-0.46, 1.64)], "y", 1.2, 1.8, 0.03)

    def panes(x, y, z):
        d = np.minimum(front.ev(x, y, z), rear.ev(x, y, z))
        for s in sides:
            d = np.minimum(d, s.d2(y, z))
        return d
    c.panes = panes
    c.openings = lambda x, y, z: np.minimum(panes(x, y, z), roof.ev(x, y, z))
    # the lower colour is high at the nose and sweeps down to the rear bumper
    sweep = lambda y: F(1.075) - F(0.36) * ss(-0.95, 1.15, y)  # noqa: E731
    c.shell(tris=6800, split=lambda x, y: sweep(y) + 0 * x, upper="accent")
    c.glass(z0=1.08, tris=2000, screen=(-1.18, 1.70))
    c.wells()
    s = Shape()
    for d in (-1, 1):
        s.add(Sweep([c.skin(d, y, float(sweep(np.float32(y)))) for y in np.linspace(-1.36, 1.46, 15)], 0.019, 0.010, up=(d, 0, 0), n=56))
    for yy, sg in ((c.y0 - 0.04, -1), (c.y1 + 0.04, 1)):
        s.add(Sweep([(-0.76, yy - sg * 0.24, 0.42), (-0.58, yy - sg * 0.02, 0.42), (0, yy + sg * 0.03, 0.42), (0.58, yy - sg * 0.02, 0.42), (0.76, yy - sg * 0.24, 0.42)], 0.060, 0.026, up=(0, sg, 0), n=30))
    for d in (-1, 1):
        q = c.skin(d, -1.16, 1.22)
        s.add(Sweep([q, q + v3((d * 0.10, -0.04, 0.02)), q + v3((d * 0.13, -0.05, 0.10))], 0.011, up=(0, 1, 0), n=10)).add(Ell(q + v3((d * 0.14, -0.05, 0.17)), (0.060, 0.018, 0.080)))
        s.add(Box(c.skin(d, -0.68, 1.02), (0.018, 0.070, 0.014), 0.012)).add(Box(c.skin(d, 0.02, 1.02), (0.018, 0.070, 0.014), 0.012))
    c.add("chrome", s, "chrome", 3600, 0.0115)
    c.lines([(d, p) for d in (-1, 1) for p in ([(-1.16, 1.16), (-1.20, 0.84), (-0.56, 0.80), (-0.55, 1.70)], [(-0.55, 0.46), (0.17, 0.46), (0.17, 1.70)])], tris=1500)
    c.lamp("eyes", [(d * 0.545, c.nose(d * 0.545, 0.76) - 0.010, 0.76, d * 0.30) for d in (-1, 1)], 0.078, ry=0.150, ring="chrome", squash=0.42)
    c.lamp("park", [(d * 0.36, c.nose(d * 0.36, 0.565) - 0.006, 0.565, d * 0.1) for d in (-1, 1)], 0.060, "amber", ry=0.022)
    gr = Shape(("add", Box((0, c.nose(0, 0.76) + 0.012, 0.76), (0.375, 0.030, 0.120), 0.09), 0))
    c.add("grille", gr, "gloss", 300, 0.015)
    sl = Shape(*[("add", Sweep([(x, c.nose(x, z) - 0.022, z) for x in np.linspace(-w, w, 7)], 0.021, 0.014, up=(0, 0, 1), n=18), 0) for z, w in ((0.695, 0.315), (0.760, 0.345), (0.825, 0.315))])
    c.add("slats", sl, "accent_wood", 700, 0.0095)
    c.lamp("tail", [(d * 0.66, c.rear(d * 0.66, 0.84) + 0.002, 0.84, PI) for d in (-1, 1)], 0.044, "tail", ry=0.085, ring="chrome")
    pod = Shape(("add", Box((0, 0.74, 1.975), (0.50, 0.60, 0.110), 0.06), 0))
    pod.warp(lambda d, x, y, z: (d + F(0.012) * gau(np.sin(y * F(15)), 0.35) * (z < 2.03)).astype(F))
    c.add("pod", pod, "accent_seat", 700, 0.018)
    lid = Shape(("add", Box((0, 0.74, 2.075), (0.55, 0.65, 0.045), 0.04), 0))
    c.add("lid", lid, "accent", 420, 0.016)
    brd = Shape()
    pal = Shape()
    for x, y, tgt, L in ((-0.21, 0.72, brd, 0.92), (0.21, 0.80, pal, 0.84)):
        def board(X, Y, Z, x=x, y=y, L=L):
            t = np.clip((Y - F(y)) / F(L), -1, 1)
            w = F(0.150) * np.maximum(1 - np.abs(t) ** F(2.4), 0) ** F(0.55) * (1 - F(0.12) * t)
            zc = F(2.150) + F(0.075) * np.maximum(-t, 0) ** 2.5
            return smax(np.abs(Z - zc) - F(0.020), np.maximum(np.abs(X - F(x)) - w, np.abs(Y - F(y)) - F(L)), 0.016).astype(F)
        tgt.add(Fn(board, (x - 0.17, y - L - 0.02, 2.10), (x + 0.17, y + L + 0.02, 2.26)))
    c.add("board", brd, "paint", 900, 0.012, color=lambda P, N: np.where((np.abs(P[:, 0] + 0.21) < 0.014)[:, None], 0.35, 1.0) * np.ones((1, 3)))
    c.add("board2", pal, "mustard", 900, 0.012, color=lambda P, N: np.where((np.abs(P[:, 0] - 0.21) < 0.014)[:, None], 0.35, 1.0) * np.ones((1, 3)))
    stp = Shape(*[("add", Sweep([(-0.42, y, 2.12), (-0.21, y, 2.180), (0, y, 2.172), (0.21, y, 2.180), (0.42, y, 2.12)], 0.022, 0.006, up=(0, 0, 1), n=18), 0) for y in (0.32, 1.14)])
    c.add("strap", stp, "trim", 360, 0.010)
    c.seats(y=-0.48, z=0.66, bench=0.30, xs=(-0.30, 0.20))
    cu = Shape()  # curtains in the back windows
    for d in (-1, 1):
        for y in (0.30, 0.74, 0.98, 1.30):
            q = c.skin(d, y, 1.42)
            cu.add(Box(q - v3((d * 0.075, 0, 0)), (0.012, 0.060, 0.24), 0.01))
    cu.warp(lambda d, x, y, z: (d + F(0.008) * np.sin(y * F(120))).astype(F))
    c.add("curtain", cu, "accent_seat", 900, 0.013)
    c.dash(-1.20, 1.06, 0.56)
    c.objs.append(steering(c.pre, M, c.par, (0.20, -0.97, 1.05), 0.165, 0.62))
    c.wheels(rim="accent", spokes=0, hub="chrome")
    c.done()
    return driver(0.310, (0.20, -0.58, 0.62), 0.62, ((0.06, -0.90, 1.08), (0.34, -0.90, 1.08)))


def pickup(M):
    """A working truck: big square grille, open bed with a ribbed liner, roll bar with spotlights, dog-friendly crate."""
    prof = [(-1.66, 0.42), (-1.71, 0.58), (-1.70, 0.96), (-1.62, 1.07), (-0.90, 1.12), (-0.76, 1.20), (-0.50, 1.62), (-0.36, 1.70), (0.26, 1.71), (0.40, 1.62), (0.52, 1.10), (1.72, 1.08), (1.76, 0.98), (1.76, 0.56), (1.72, 0.42)]
    tp = lambda y, z: (1 - F(0.05) * np.clip(-(y + F(1.1)) / F(0.6), 0, 1) ** 2) * (1 - F(0.16) * np.clip((z - F(1.10)) / F(0.62), 0, 1))  # noqa: E731
    c = Car("pickup", M, 0.82, prof, tp, (-1.12, 1.10, 0.40, 0.76, 0.28), belt=1.12, floor=0.38, edge=0.09, n=0, room=(-0.74, 0.40, 0.60), hips=[(-1.12, 0.72, (0.18, 0.52, 0.34, 0.60)), (1.10, 0.72, (0.18, 0.54, 0.34, 0.60))], well=0.07)
    c.outer.sub(Box((0, 1.13, 1.10), (0.64, 0.545, 0.36), 0.03), 0.02)
    front = Prism([(-0.68, -0.98), (0.68, -0.98), (0.58, -0.24), (-0.58, -0.24)], "z", 1.20, 2.0, 0.02)
    roof = Prism(quad([(-0.52, -0.28), (0.52, -0.28), (0.52, 0.25), (-0.52, 0.25)], 24), "z", 1.45, 2.0)
    side = Prism(quad([(-0.62, 1.19), (0.32, 1.19), (0.22, 1.60), (-0.38, 1.60)], 30), "x", -2, 2)
    rear = Prism([(-0.52, 1.22), (0.52, 1.22), (0.48, 1.58), (-0.48, 1.58)], "y", 0.2, 0.7, 0.02)
    c.panes = lambda x, y, z: np.minimum(np.minimum(front.ev(x, y, z), rear.ev(x, y, z)), side.d2(y, z))
    c.openings = lambda x, y, z: np.minimum(c.panes(x, y, z), roof.ev(x, y, z))
    c.shell(tris=7200, sill=0.54)
    c.glass(z0=1.12, screen=(-0.42, 1.62))
    c.wells()
    c.lines([(d, p) for d in (-1, 1) for p in ([(-0.74, 1.12), (-0.74, 0.60), (0.40, 0.58), (0.42, 1.12)], [(0.54, 0.60), (0.55, 1.06)])])
    g = Shape(("add", Box((0, c.y0 - 0.010, 0.79), (0.52, 0.035, 0.165), 0.04), 0))
    for z in (0.71, 0.79, 0.87):
        g.sub(Box((0, c.y0 - 0.05, z), (0.46, 0.030, 0.024), 0.015), 0.004)
    g.add(Box((0, c.y0 - 0.035, 0.79), (0.045, 0.020, 0.165), 0.015), 0.004)
    b = Shape()
    b.add(Sweep([(-0.82, -1.52, 0.50), (-0.66, -1.74, 0.50), (0, -1.79, 0.50), (0.66, -1.74, 0.50), (0.82, -1.52, 0.50)], 0.075, 0.035, up=(0, -1, 0), n=30))
    b.add(Sweep([(-0.78, 1.70, 0.52), (-0.60, 1.82, 0.52), (0.60, 1.82, 0.52), (0.78, 1.70, 0.52)], 0.070, 0.035, up=(0, 1, 0), n=26))
    for d in (-1, 1):  # roll bar
        b.add(Sweep([(d * 0.58, 0.66, 1.05), (d * 0.57, 0.64, 1.62), (d * 0.48, 0.64, 1.80), (0, 0.64, 1.83)], 0.036, up=(0, 1, 0), n=26)).add(Cone((d * 0.57, 0.66, 1.52), (d * 0.60, 1.30, 1.08), 0.030))
        b.add(Box(c.skin(d, 0.28, 1.03), (0.018, 0.075, 0.016), 0.014))
    b.ops += [("add", p, k) if op == "add" else (op, p, k) for op, p, k in g.ops]
    c.add("chrome", b, "chrome", 5200, 0.0125)
    c.add("grille", Shape(("add", Box((0, c.y0 + 0.012, 0.79), (0.50, 0.020, 0.150), 0.01), 0)), "gloss", 160, 0.016)
    c.lamp("eyes", [(d * 0.655, c.y0 - 0.006, 0.80, d * 0.05) for d in (-1, 1)], 0.090, "light", ry=0.130, ring="chrome")
    c.lamp("spots", [(d * 0.30, 0.575, 1.93, 0) for d in (-1, 1)], 0.095, "light", ring="chrome", squash=0.5)
    c.lamp("tail", [(d * 0.735, 1.766, 0.80, PI) for d in (-1, 1)], 0.042, "tail", ry=0.130, ring="chrome")
    li = Shape(("add", Box((0, 1.13, 0.775), (0.625, 0.53, 0.030), 0.01), 0))
    li.warp(lambda d, x, y, z: (d - F(0.014) * ss(-0.2, 0.4, np.cos(x * F(42))) * (z > 0.78)).astype(F))
    c.add("liner", li, "trim", 1400, 0.011)
    cr = Shape(("add", Box((-0.24, 1.02, 0.965), (0.25, 0.25, 0.160), 0.015), 0))
    cr.sub(Box((-0.24, 1.02, 1.05), (0.215, 0.215, 0.20), 0.01), 0.004)
    cr.warp(lambda d, x, y, z: (d + F(0.020) * gau(np.sin((z - F(0.81)) * F(29)), 0.22)).astype(F))
    c.add("crate", cr, "accent_wood", 1500, 0.012)
    ap = Shape()
    for i in range(16):
        ap.add(Ell((-0.24 + 0.13 * math.cos(i * 2.4) * (0.4 + 0.6 * ((i * 7) % 5) / 4), 1.02 + 0.13 * math.sin(i * 2.4) * (0.4 + 0.6 * ((i * 7) % 5) / 4), 1.095 + 0.028 * (i % 3)), 0.066))
    c.add("oranges", ap, "amber", 1400, 0.012)
    c.objs += wheel(c.pre + "_spare", M, c.par, 0.36, 1.22, 0.30, 0.20, 1, hub="accent")
    for o in c.objs[-4:]:  # flat in the bed
        from sdf import normals_of, set_normals
        P = np.array([v.co for v in o.data.vertices])
        N = normals_of(o.data)
        R = rot(0, -PI / 2 + 0.25, 0)
        o.data.vertices.foreach_set("co", ((P - [0.36, 1.22, 0.30]) @ R.T + [0.34, 1.24, 0.955]).astype(np.float32).ravel())
        set_normals(o.data, N @ R.T)
    mi = Shape()
    for d in (-1, 1):
        mi.add(Box((d * 0.95, -0.66, 1.28), (0.060, 0.030, 0.085), 0.028)).add(Cone((d * 0.78, -0.64, 1.22), (d * 0.92, -0.65, 1.25), 0.018))
    c.add("mirror", mi, "chrome", 400, 0.0125)
    c.seats(xs=(-0.30, 0.20), y=-0.02, z=0.70, bench=None)
    c.dash(-0.62, 1.08)
    c.objs.append(steering(c.pre, M, c.par, (0.20, -0.44, 1.07), 0.155, 0.95))
    c.wheels(tread=18, spokes=6, hub="chrome")
    c.done()
    return driver(0.305, (0.20, -0.10, 0.69), 0.62, ((0.06, -0.40, 1.11), (0.34, -0.40, 1.11)))


def convertible(M):
    """A long-nosed classic roadster: flowing wings, wire wheels, chrome everywhere, tan leather and a folded top."""
    prof = [(-1.58, 0.30), (-1.66, 0.46), (-1.62, 0.66), (-1.44, 0.78), (-0.90, 0.86), (-0.30, 0.88), (0.30, 0.86), (0.80, 0.88), (1.20, 0.84), (1.52, 0.68), (1.62, 0.52), (1.58, 0.34)]
    tp = lambda y, z: 1 - F(0.34) * np.clip(-(y + F(0.55)) / F(1.1), 0, 1) ** 1.6 - F(0.26) * np.clip((y - F(0.70)) / F(0.92), 0, 1) ** 2  # noqa: E731
    c = Car("convertible", M, 0.78, prof, tp, (-1.06, 1.00, 0.34, 0.72, 0.17), belt=0.86, floor=0.27, edge=0.16, hips=[(-1.06, 0.68, (0.17, 0.58, 0.36, 0.48)), (1.00, 0.66, (0.19, 0.62, 0.40, 0.48))], room=None, well=0.05)
    pit = Shape(("add", Box((0, 0.30, 0.92), (0.56, 0.50, 0.42), 0.12), 0))
    c.outer.sub(pit.ops[0][1], 0.05)
    c.shell(tris=7400)
    c.wells()
    c.lines([(d, [(-0.14, 0.86), (-0.16, 0.56), (0.0, 0.42), (0.52, 0.42), (0.66, 0.60), (0.66, 0.86)]) for d in (-1, 1)])
    s = Shape()
    # oval grille with bars, bumpers, spear along the side, screen frame, luggage rack
    yg = c.nose(0, 0.52)
    s.add(Torus((0, yg - 0.010, 0.52), (0.255, 0.150), 0.024, rot(PI / 2 - 0.12, 0, 0)))
    for x in np.linspace(-0.19, 0.19, 8):
        hh = 0.140 * math.sqrt(max(0, 1 - (x / 0.25) ** 2))
        s.add(Cone((x, yg + 0.000, 0.52 - hh), (x, yg - 0.004, 0.52 + hh), 0.0085))
    for yy, sg in ((c.y0 - 0.055, -1), (c.y1 + 0.055, 1)):
        s.add(Sweep([(-0.62, yy - sg * 0.24, 0.36), (-0.42, yy - sg * 0.04, 0.36), (0, yy + sg * 0.01, 0.36), (0.42, yy - sg * 0.04, 0.36), (0.62, yy - sg * 0.24, 0.36)], 0.040, 0.022, up=(0, sg, 0), n=30))
        for d in (-1, 1):
            s.add(Ell((d * 0.24, yy + sg * 0.026, 0.38), (0.030, 0.026, 0.062)))
    for d in (-1, 1):
        s.add(Sweep([c.skin(d, y, 0.62 + 0.03 * math.sin(y * 1.6)) for y in np.linspace(-0.72, 0.58, 7)], [0.006, 0.015, 0.018, 0.015, 0.005], 0.008, up=(d, 0, 0), n=30))
        q = c.skin(d, -0.20, 0.83)
        s.add(Cone(q, q + v3((d * 0.055, 0, 0.06)), 0.010)).add(Torus(q + v3((d * 0.075, 0, 0.085)), 0.045, 0.012, rot(PI / 2, 0, 0))).add(Ell(q + v3((d * 0.075, 0, 0.085)), (0.044, 0.008, 0.044)))
        s.add(Sweep([(d * 0.30, 0.96, 0.895), (d * 0.30, 1.05, 0.945), (d * 0.28, 1.36, 0.860)], 0.012, up=(0, 0, 1), n=12))
    for y in (1.02, 1.14, 1.26):
        s.add(Cone((-0.30, y, 0.945 - (y - 1.05) * 0.20), (0.30, y, 0.945 - (y - 1.05) * 0.20), 0.010))
    s.add(Sweep([(0, y, c.top(0, y, 0.4) + 0.004) for y in np.linspace(-1.46, -0.42, 7)], 0.012, 0.009, up=(0, 0, 1), n=16))
    fr = [(-0.60, -0.23, 0.86), (-0.57, -0.13, 1.06), (-0.50, -0.09, 1.155), (0, -0.10, 1.185), (0.50, -0.09, 1.155), (0.57, -0.13, 1.06), (0.60, -0.23, 0.86)]
    s.add(Sweep(fr, 0.018, up=(0, -1, 0), n=44))
    c.add("chrome", s, "chrome", 6800, 0.0105)
    T = catmull(fr, 41)

    def pane(u, v):
        p = T[int(round(u * 40))]
        b = v3((p[0], -0.24 + 0.0 * p[2], 0.87))
        return b * (1 - v) + p * v
    patch(f"{c.pre}_screen", pane, 21, 5, M["glass"], c.par)
    c.lamp("eyes", [(d * 0.47, c.nose(d * 0.47, 0.70) - 0.020, 0.70, d * 0.18) for d in (-1, 1)], 0.105, ring="chrome")
    c.lamp("tail", [(d * 0.44, c.rear(d * 0.44, 0.60) + 0.004, 0.60, PI) for d in (-1, 1)], 0.036, "tail", ry=0.060, ring="chrome")
    tub = Shape(("add", Box((0, 0.30, 0.62), (0.545, 0.485, 0.24), 0.10), 0))
    tub.sub(Box((0, 0.30, 0.72), (0.505, 0.445, 0.27), 0.08), 0.02)
    c.add("tub", tub, "cabin", 700, 0.018)
    pad = Shape()  # leather rim round the cockpit and the folded top
    pad.add(Sweep([(-0.56, -0.12, 0.878), (-0.57, 0.40, 0.878), (-0.50, 0.76, 0.895), (0, 0.82, 0.905), (0.50, 0.76, 0.895), (0.57, 0.40, 0.878), (0.56, -0.12, 0.878)], 0.030, 0.022, up=(0, 0, 1), n=50))
    c.add("rim", pad, "accent_seat", 900, 0.012)
    top = Shape()
    for k, (y, z, r) in enumerate(((0.86, 0.945, 0.058), (0.93, 0.925, 0.050), (0.88, 0.990, 0.042))):
        top.add(Sweep([(-0.50, y - 0.14, z - 0.02), (-0.40, y, z), (0.40, y, z), (0.50, y - 0.14, z - 0.02)], r, up=(0, 0, 1), n=24), 0.012)
    c.add("top", top, "accent_trim", 1100, 0.013, cavity=0.5, reach=0.02)
    c.seats(xs=(-0.27, 0.27), y=0.26, z=0.52, w=0.22, h=0.20)
    c.dash(-0.16, 0.80, 0.50)
    c.objs.append(steering(c.pre, M, c.par, (0.27, -0.02, 0.885), 0.150, 1.12))
    c.wheels(rim="chrome", spokes=16, thin=True, tread=26, offset=0.05)
    c.done()
    return driver(0.335, (0.27, 0.28, 0.65), 0.64, ((0.14, 0.02, 0.92), (0.40, 0.02, 0.92)), legs=(-1.42, 0.05), knee=(0.5, 0.5), lean=-0.05)


# ------------------------------------------------------------------------------------------------ the odd ones (scale 1: avatar-sized units)


def skateboard(M):
    """Popsicle deck with real concave and kicks, grip tape, a printed underside and fat wheels."""
    par, pre = empty("car_skateboard"), "car_skateboard"
    L, W, Z = 0.43, 0.108, 0.098
    objs = []

    def deck(t, grow=0.0, dz=0.0):
        def f(x, y, z):
            e = np.maximum(np.abs(y) - F(L - W), 0)
            plan = np.sqrt(e * e + x * x) - F(W + grow)
            kick = F(0.30) * np.maximum(np.abs(y) - F(0.285), 0) ** F(1.25)
            zc = F(Z + dz) + kick * F(1.6) + F(1.15) * x * x * ss(0.40, 0.26, np.abs(y))
            return smax(np.abs(z - zc) - F(t), plan, 0.004).astype(F)
        return Fn(f, (-0.125, -0.45, 0.07), (0.125, 0.45, 0.19))
    ply = lambda P, N: np.where((np.abs(N[:, 2]) < 0.6)[:, None], 0.72 + 0.28 * (np.sin(P[:, 2] * 1500)[:, None] > 0), 1.0) * np.ones((1, 3))  # noqa: E731
    objs.append(sculpt(f"{pre}_deck", Shape(("add", deck(0.0065), 0)), M["wood"], par, tris=3400, h=0.0040, color=ply))
    objs.append(sculpt(f"{pre}_grip", Shape(("add", deck(0.0022, -0.004, 0.0072), 0)), M["trim"], par, tris=1800, h=0.0040, keep=lambda P: P[:, 2] > 0.085))
    bolt = Prism([(0.030, 0.17), (-0.045, 0.02), (-0.006, 0.02), (-0.030, -0.17), (0.045, -0.02), (0.006, -0.02)], "z", -1, 1)
    art = Shape(("add", deck(0.0030, -0.006, 0.0085), 0)).warp(lambda d, x, y, z: smax(d, bolt.d2(x, y), 0.001).astype(F))
    objs.append(sculpt(f"{pre}_bolt", art, M["accent"], par, tris=500, h=0.0034))
    tr, wh, bt = Shape(), Shape(), Shape()
    for sg in (-1, 1):
        y = sg * 0.245
        tr.add(Box((0, y, 0.0875), (0.034, 0.045, 0.0045), 0.003)).add(Cone((0, y - sg * 0.010, 0.082), (0, y, 0.050), 0.018, 0.015), 0.008)
        tr.add(Sweep([(-0.082, y, 0.036), (-0.045, y, 0.044), (0, y, 0.052), (0.045, y, 0.044), (0.082, y, 0.036)], [0.0085, 0.012, 0.018, 0.012, 0.0085], up=(0, 1, 0), n=20), 0.006).add(Cone((-0.110, y, 0.036), (0.110, y, 0.036), 0.0055))
        for d in (-1, 1):
            wh.add(Lathe((d * 0.092, y, 0.036), [(0.012, -0.018), (0.028, -0.020), (0.0355, -0.012), (0.036, 0.010), (0.029, 0.020), (0.012, 0.016)], 0.002, SIDE if d > 0 else rot(0, -PI / 2, 0)))
            bt.add(Cone((d * 0.094, y, 0.036), (d * 0.114, y, 0.036), 0.0100, 0.0070))
            for k in (-0.024, 0.024):
                bt.add(Ell((d * 0.020, y + k, 0.1085 + 1.15 * 0.0004), (0.0050, 0.0050, 0.0022)))
    objs += [sculpt(f"{pre}_truck", tr, M["chrome"], par, tris=1800, h=0.0040), sculpt(f"{pre}_wheel", wh, M["urethane"], par, tris=2200, h=0.0034), sculpt(f"{pre}_bearing", bt, M["rim"], par, tris=700, h=0.0026)]
    bake_ao(objs, rays=26, dist=0.06, strength=0.8, tint=(0.40, 0.38, 0.42))
    R = {"scale": 1.0, "seat": [0, 0, 0.392], "rider": 0.80, "pose": pose(yaw=PI / 2, arms=(0.10, 1.05), elbow=(-0.55, -0.35), head=(-0.08, -0.75), lean=0.10)}
    return sit(R, feet=((0.0, -0.215, 0.148), (0.0, 0.175, 0.148)))


def scooter(M):
    """A tidy electric kick scooter: battery deck, lit stem, folding clamp, fenders."""
    par, pre = empty("car_scooter"), "car_scooter"
    FY, RY, R = -0.36, 0.33, 0.082
    objs = []
    b = Shape(("add", Box((0, 0.00, 0.098), (0.066, 0.225, 0.022), 0.016), 0))
    b.add(Sweep([(0, -0.215, 0.100), (0, -0.265, 0.128), (0, -0.300, 0.200)], [0.045, 0.030, 0.026], [0.018, 0.024, 0.026], up=(0, -0.5, 1), n=14), 0.02)
    b.add(Sweep([(0, -0.292, 0.170), (0, -0.262, 0.420), (0, -0.236, 0.640)], 0.0215, up=(0, -1, 0), n=16), 0.012)
    for y, sg in ((FY, -1), (RY, 1)):
        b.add(Fn(lambda x, yy, z, y=y: smax(np.abs(np.sqrt((yy - F(y)) ** 2 + (z - F(R)) ** 2) - F(R + 0.014)) - F(0.0050), np.maximum(np.abs(x) - F(0.026), F(R + 0.035) - z + F(0.5) * np.abs(yy - F(y))), 0.005).astype(F), (-0.03, y - 0.11, R), (0.03, y + 0.11, R + 0.11)), 0.004)
    b.add(Sweep([(0, 0.215, 0.105), (0, 0.262, 0.150), (0, RY - 0.02, R + 0.096)], 0.018, 0.010, up=(0, -0.5, 1), n=10), 0.008)
    objs.append(sculpt(f"{pre}_frame", b, M["paint"], par, tris=5200, h=0.0042))
    k = Shape(("add", Box((0, 0.005, 0.1215), (0.056, 0.205, 0.0035), 0.003), 0))
    k.warp(lambda d, x, y, z: (d + F(0.0014) * gau(np.sin(y * F(90) + np.abs(x) * F(60)), 0.3)).astype(F))
    for d in (-1, 1):
        k.add(Cone((d * 0.078, -0.226, 0.640), (d * 0.142, -0.214, 0.634), 0.0170))
    k.add(Box((0, -0.285, 0.262), (0.030, 0.030, 0.030), 0.010, rot(0.10, 0, 0)), 0.002)
    objs.append(sculpt(f"{pre}_grip", k, M["accent_trim"], par, tris=2000, h=0.0034))
    c = Shape(("add", Sweep([(-0.082, -0.226, 0.640), (0, -0.238, 0.648), (0.082, -0.226, 0.640)], 0.0110, up=(0, 0, 1), n=12), 0))
    for d in (-1, 1):
        c.add(Sweep([(d * 0.020, -0.305, 0.178), (d * 0.034, -0.340, 0.130), (d * 0.034, FY, R)], [0.012, 0.011, 0.012], up=(1, 0, 0), n=12), 0.004)
        c.add(Cone((d * 0.032, 0.245, 0.095), (d * 0.032, RY, R), 0.0105))
        c.add(Sweep([(d * 0.082, -0.232, 0.650), (d * 0.112, -0.262, 0.650), (d * 0.136, -0.258, 0.646)], 0.0045, up=(0, 0, 1), n=9))
    objs.append(sculpt(f"{pre}_chrome", c, M["accent_chrome"], par, tris=2600, h=0.0034))
    li = Shape(("add", Ell((0, -0.277, 0.560), (0.0165, 0.012, 0.026)), 0))
    objs.append(sculpt(f"{pre}_light", li, M["light"], par, tris=240, h=0.0030))
    gl = Shape(("add", Sweep([(0, -0.308, 0.230), (0, -0.286, 0.400), (0, -0.264, 0.520)], 0.0050, 0.0030, up=(0, -1, 0), n=12), 0))
    for d in (-1, 1):
        gl.add(Sweep([(d * 0.0665, -0.18, 0.098), (d * 0.0665, 0.18, 0.098)], 0.0050, 0.0022, up=(d, 0, 0), n=6))
    objs.append(sculpt(f"{pre}_glow", gl, M["accent_glow"], par, tris=500, h=0.0022))
    objs.append(sculpt(f"{pre}_tail", Shape(("add", Ell((0, RY + 0.075, R + 0.060), (0.018, 0.008, 0.011)), 0)), M["tail"], par, tris=120, h=0.0024))
    sc = Shape(("add", Box((0, -0.238, 0.668), (0.024, 0.030, 0.0085), 0.006, rot(0.45, 0, 0)), 0))
    objs.append(sculpt(f"{pre}_screen", sc, M["gloss"], par, tris=160, h=0.0030))
    for y, n in ((FY, "f"), (RY, "r")):
        objs += wheel(f"{pre}_w{n}", M, par, 0, y, R, 0.040, 1, rim="rim", spokes=6, tread=24, hub="paint")
        objs += wheel(f"{pre}_v{n}", M, par, 0, y, R, 0.040, -1, rim="rim", spokes=6, tread=24, hub="paint")[1:]
    bake_ao(objs, rays=26, dist=0.07, strength=0.8, tint=(0.40, 0.38, 0.42))
    R_ = {"scale": 1.0, "seat": [0, -0.015, 0.424], "rider": 0.75, "pose": pose(lean=0.24, head=(-0.24, 0.0), elbow=(-0.3, -0.3))}
    return sit(R_, hands=((-0.112, -0.215, 0.650), (0.112, -0.215, 0.650)), feet=((-0.020, -0.075, 0.172), (0.022, 0.130, 0.172)))


def rocket(M):
    """A tin-toy rocket: riveted panels, portholes, four swept fins, a fat bell with a live flame, and a saddle."""
    par, pre = empty("car_rocket"), "car_rocket"
    zc = 0.30
    R90 = rot(PI / 2, 0, 0)  # lathe z -> -y (nose forward)
    prof = [(0, -0.44), (0.070, -0.44), (0.108, -0.36), (0.138, -0.20), (0.146, 0.0), (0.138, 0.18), (0.112, 0.34), (0.070, 0.46), (0.026, 0.535), (0, 0.55)]
    P = [(r, z) for r, z in catmull(prof, 60)]
    P = [(max(0, r), z) for r, z in P]
    objs = []
    body = Lathe((0, 0, zc), P, 0.0, R90)
    s = Shape(("add", body, 0))
    s.sub(Ell((0, 0.060, zc + 0.185), (0.075, 0.115, 0.070)), 0.02)

    def tin(d, x, y, z):
        a = np.arctan2(z - F(zc), x)
        g = sum(gau(y - F(k), 0.0020) for k in (-0.245, 0.225))
        rv = sum(gau(np.abs(y - F(k)) - F(0.012), 0.0032) for k in (-0.245, 0.225)) * ss(0.85, 0.97, np.cos(a * 26))
        return (d + F(0.0026) * g - F(0.0030) * rv).astype(F)
    s.warp(tin)
    # nose cone and tail ring in the second colour, body in the first
    objs.append(sculpt(f"{pre}_hull", s, M["paint"], par, tris=6500, h=0.0058, keep=lambda Q: (Q[:, 1] > -0.262) & (Q[:, 1] < 0.40)))
    objs.append(sculpt(f"{pre}_nose", s, M["accent"], par, tris=2000, h=0.0058, keep=lambda Q: Q[:, 1] <= -0.256))
    f = Shape()
    for a in (0.72, PI - 0.72, -0.72, PI + 0.72):
        ax = v3((math.cos(a), 0, math.sin(a)))
        n = v3((-math.sin(a), 0, math.cos(a)))
        L = 1.0 if math.sin(a) > 0 else 0.80
        poly = catmull([(0.090, -0.10), (0.170 * L + 0.02, -0.27), (0.262 * L, -0.475), (0.215 * L, -0.500), (0.150 * L, -0.420), (0.075, -0.40)], 34)

        def fin(x, y, z, ax=ax, n=n, poly=poly):
            u = x * F(ax[0]) + (z - F(zc)) * F(ax[2])
            w = x * F(n[0]) + (z - F(zc)) * F(n[2])
            return smax(Prism(poly, "y", 0, 0).d2(u.astype(F), (-y).astype(F)), np.abs(w) - F(0.0125) + F(0.022) * np.clip(u - F(0.13), 0, 0.2), 0.008).astype(F)
        f.add(Fn(fin, (-0.30, 0.06, zc - 0.30), (0.30, 0.54, zc + 0.30)), 0.010)
    objs.append(sculpt(f"{pre}_fin", f, M["accent"], par, tris=3400, h=0.0056))
    b = Shape(("add", Lathe((0, 0, zc), [(0.050, -0.420), (0.070, -0.425), (0.082, -0.470), (0.112, -0.545), (0.102, -0.549), (0.072, -0.480), (0.050, -0.450)], 0.002, R90), 0))
    b.add(Torus((0, 0.436, zc), 0.082, 0.012, R90))
    b.add(Cone((0, -0.540, zc), (0, -0.625, zc), 0.0090, 0.0045)).add(Ell((0, -0.632, zc), 0.0135))
    for d in (-1, 1):
        for y in (-0.155, 0.150):
            q = body_ray(s, zc, y, d)
            b.add(Torus(q, 0.040, 0.0090, rot(0, PI / 2 - d * 0.0, 0)))
    objs.append(sculpt(f"{pre}_chrome", b, M["chrome"], par, tris=3600, h=0.0046))
    g = Shape()
    for d in (-1, 1):
        for y in (-0.155, 0.150):
            g.add(Ell(body_ray(s, zc, y, d), (0.0085, 0.036, 0.036)))
    objs.append(sculpt(f"{pre}_port", g, M["lamp"], par, tris=700, h=0.0050))
    fl, co = Shape(), Shape()
    fl.add(Sweep([(0, 0.485, zc), (0, 0.585, zc), (0, 0.700, zc + 0.004), (0, 0.820, zc)], [0.066, 0.088, 0.054, 0.006], up=(0, 0, 1), n=20))
    fl.warp(lambda d, x, y, z: (d - F(0.013) * np.cos(np.arctan2(z - F(zc), x) * 5 + y * F(20)) * ss(0.50, 0.60, y)).astype(F))
    co.add(Sweep([(0, 0.480, zc), (0, 0.570, zc), (0, 0.680, zc)], [0.050, 0.058, 0.008], up=(0, 0, 1), n=14))
    hot = lambda P_, N: np.stack([np.ones(len(P_)), 1 - 0.62 * ss(0.56, 0.80, P_[:, 1]), 1 - 0.85 * ss(0.50, 0.70, P_[:, 1])], 1)  # noqa: E731
    sculpt(f"{pre}_flame", fl, M["flame"], par, tris=1700, h=0.0058, color=hot)
    st = Shape(("add", Sweep([(0, -0.050, zc + 0.122), (0, 0.050, zc + 0.128), (0, 0.140, zc + 0.142), (0, 0.170, zc + 0.180)], [0.050, 0.066, 0.062, 0.040], [0.016, 0.020, 0.020, 0.012], up=(0, -0.25, 1), n=20), 0))
    objs.append(sculpt(f"{pre}_saddle", st, M["accent_seat"], par, tris=900, h=0.0050, cavity=0.3))
    hd = Shape(("add", Sweep([(-0.085, -0.115, zc + 0.170), (-0.045, -0.150, zc + 0.200), (0.045, -0.150, zc + 0.200), (0.085, -0.115, zc + 0.170)], 0.0095, up=(0, 0, 1), n=18), 0)).add(Cone((0, -0.150, zc + 0.200), (0, -0.165, zc + 0.120), 0.0110))
    objs.append(sculpt(f"{pre}_bar", hd, M["trim"], par, tris=700, h=0.0040))
    bake_ao(objs, rays=26, dist=0.10, strength=0.7, tint=(0.42, 0.40, 0.46))
    R_ = {"scale": 1.0, "seat": [0, 0.055, zc + 0.190], "rider": 0.66, "pose": pose(legs=(-0.72, 0.62), lean=0.34, knee=(1.05, 1.05), head=(-0.42, 0.0))}
    del co
    return sit(R_, hands=((-0.078, -0.095, zc + 0.182), (0.078, -0.095, zc + 0.182)))


def body_ray(s, zc, y, d):
    return s.ray((0, y, zc + 0.02), (d, 0, 0.12), 0.3, 500)


def cart(M):
    """A shopping cart gone rogue: bright wire basket, child seat flap, bumper corners, castors, a flag of its own."""
    par, pre = empty("car_cart"), "car_cart"
    objs = []
    x0, x1 = 0.130, 0.185  # half width at the front and back (it tapers so carts nest)
    y0, y1 = -0.330, 0.270
    zb, zt = 0.235, 0.480

    def hw(y):
        return x0 + (x1 - x0) * (y - y0) / (y1 - y0)
    w = Shape()
    r = 0.0044
    for z in np.linspace(zb + 0.035, zt - 0.040, 5):
        k = (z - zb) / (zt - zb)
        q = 0.030 * (1 - k)
        w.add(Sweep([(-hw(y1) + q * 0.5, y1, z), (-hw(y0) + q, y0 + q * 1.5, z), (hw(y0) - q, y0 + q * 1.5, z), (hw(y1) - q * 0.5, y1, z)], r, up=(0, 0, 1), n=4))
    for y in np.linspace(y0 + 0.055, y1, 10):
        a, b = hw(y), hw(y) - 0.030
        w.add(Sweep([(-a, y, zt), (-b, y, zb), (b, y, zb), (a, y, zt)], r, up=(0, 1, 0), n=4))
    for x in np.linspace(-0.105, 0.105, 7):
        w.add(Sweep([(x * 1.12, y0, zt), (x, y0 + 0.045, zb), (x * 1.3, y1, zb)], r, up=(1, 0, 0), n=3))
        w.add(Sweep([(x * 1.55, y1, zb), (x * 1.6, y1, zt - 0.02)], r, up=(1, 0, 0), n=3))
    objs.append(sculpt(f"{pre}_wire", w, M["accent_chrome"], par, tris=11000, h=0.0038))
    f = Shape()  # frame and rim in the paint colour
    f.add(Sweep([(-x1, y1 + 0.004, zt), (-x0, y0, zt), (x0, y0, zt), (x1, y1 + 0.004, zt)], 0.0105, up=(0, 0, 1), n=4))
    for d in (-1, 1):
        f.add(Sweep([(d * x1, y1, zt), (d * (x1 + 0.004), y1 + 0.070, zt + 0.055), (d * (x1 + 0.002), y1 + 0.100, zt + 0.075)], 0.0105, up=(d, 0, 0), n=12))
        f.add(Sweep([(d * 0.165, y1 - 0.01, zb), (d * 0.170, y1 + 0.010, 0.120), (d * 0.168, 0.20, 0.090), (d * 0.150, -0.18, 0.088), (d * 0.128, -0.285, 0.100)], 0.0110, up=(d, 0, 0), n=24))
        f.add(Sweep([(d * 0.128, -0.285, 0.100), (d * 0.112, -0.270, 0.170), (d * 0.110, -0.230, zb)], 0.0100, up=(d, 0, 0), n=12))
    for y, a in ((-0.16, 0.150), (0.0, 0.158), (0.16, 0.166)):
        f.add(Cone((-a, y, 0.089), (a, y, 0.089), 0.0065))
    f.add(Sweep([(-0.150, -0.18, 0.088), (0, -0.20, 0.088), (0.150, -0.18, 0.088)], 0.0085, up=(0, 0, 1), n=6))
    objs.append(sculpt(f"{pre}_frame", f, M["paint"], par, tris=5200, h=0.0042))
    h_ = Shape(("add", Sweep([(-x1 - 0.004, y1 + 0.100, zt + 0.075), (0, y1 + 0.108, zt + 0.078), (x1 + 0.004, y1 + 0.100, zt + 0.075)], 0.0185, up=(0, 0, 1), n=14), 0))
    fl = Shape(("add", Box((0, y1 - 0.055, zt - 0.085), (0.135, 0.0060, 0.075), 0.005, rot(-0.22, 0, 0)), 0))
    objs.append(sculpt(f"{pre}_handle", h_, M["accent"], par, tris=500, h=0.0050))
    objs.append(sculpt(f"{pre}_flap", fl, M["paint"], par, tris=260, h=0.0050))
    c = Shape()
    for d in (-1, 1):
        c.add(Ell((d * x0, y0, zt), 0.0220)).add(Ell((d * 0.128, -0.295, 0.102), 0.0200))
    objs.append(sculpt(f"{pre}_bumper", c, M["accent"], par, tris=600, h=0.0050))
    wh, fk = Shape(), Shape()
    for d in (-1, 1):
        for y, x in ((-0.255, 0.122), (0.225, 0.166)):
            wh.add(Lathe((d * x, y + 0.014, 0.036), [(0, -0.013), (0.030, -0.013), (0.036, -0.007), (0.036, 0.007), (0.030, 0.013), (0, 0.013)], 0.001, SIDE))
            fk.add(Cone((d * x, y, 0.086), (d * x, y, 0.074), 0.0110))
            for k in (-1, 1):
                fk.add(Sweep([(d * x + k * 0.017, y, 0.076), (d * x + k * 0.017, y + 0.014, 0.036)], 0.0080, 0.0030, up=(1, 0, 0), n=5))
            fk.add(Box((d * x, y, 0.0755), (0.019, 0.013, 0.0035), 0.002))
    objs += [sculpt(f"{pre}_tyre", wh, M["tyre"], par, tris=900, h=0.0036), sculpt(f"{pre}_fork", fk, M["rim"], par, tris=1500, h=0.0030)]
    pole = Shape(("add", Cone((0.168, 0.235, zt), (0.176, 0.262, 0.930), 0.0040), 0))
    objs.append(sculpt(f"{pre}_pole", pole, M["accent_chrome"], par, tris=160, h=0.0032))
    flg = Shape(("add", Fn(lambda x, y, z: smax(np.abs(x - F(0.176) - F(0.010) * np.sin((y - F(0.26)) * F(42))) - F(0.0028), Prism([(0.262, 0.925), (0.262, 0.815), (0.420, 0.872)], "x", 0, 0).d2(y, z), 0.002).astype(F), (0.155, 0.255, 0.80), (0.20, 0.43, 0.94)), 0))
    objs.append(sculpt(f"{pre}_flag", flg, M["paint"], par, tris=500, h=0.0036))
    bake_ao(objs, rays=22, dist=0.06, strength=0.6, tint=(0.42, 0.40, 0.46))
    R_ = {"scale": 1.0, "seat": [0, 0.075, 0.300], "rider": 0.70, "pose": pose(legs=(-1.02, 0.16), knee=(1.05, 1.05), arms=(-2.70, 0.42), elbow=(-0.35, -0.35), head=(-0.16, 0.0))}
    return R_


def bathtub(M):
    """Roll-top claw-foot tub full of foam, with a gooseneck tap, a duck in front and a towel over the side."""
    par, pre = empty("car_bathtub"), "car_bathtub"
    objs = []

    def tub(x, y, z, r=0.0):
        t = np.clip((z - F(0.085)) / F(0.285), 0, 1)
        end = F(0.05) * ss(0.0, 0.40, y) * t  # the back rises into a rest
        a = F(0.142) + F(0.060) * t ** F(0.6)
        b = F(0.250) + F(0.115) * t ** F(0.6) + end
        q = np.sqrt((x / a) ** F(2) + ((y - end * F(0.5)) / b) ** F(2) + F(1e-9))
        return (q - 1) * a + F(r)
    top = lambda y: F(0.372) + F(0.040) * ss(0.05, 0.40, y)  # noqa: E731
    s = Shape(("add", Fn(lambda x, y, z: smax(smax(tub(x, y, z), z - top(y), 0.004), F(0.080) - z, 0.045).astype(F), (-0.24, -0.42, 0.07), (0.24, 0.46, 0.44)), 0))
    inside = Fn(lambda x, y, z: smax(tub(x, y, z, 0.016), F(0.115) - z, 0.04).astype(F), (-0.24, -0.42, 0.10), (0.24, 0.46, 0.60))
    s.sub(inside, 0.004)
    objs.append(sculpt(f"{pre}_shell", s, M["paint"], par, tris=4200, h=0.0062, keep=lambda P: tub(*[P[:, i].astype(F) for i in range(3)]) > -0.010))
    objs.append(sculpt(f"{pre}_bowl", s, M["porcelain"], par, tris=1400, h=0.0070, keep=lambda P: tub(*[P[:, i].astype(F) for i in range(3)]) < -0.005))
    rim = []
    for a in np.linspace(0, 2 * PI, 41):
        y = 0.012 + 0.375 * math.cos(a) + 0.025
        z = float(top(np.float32(y)))
        q = Shape(("add", Fn(lambda x, yy, zz: tub(x, yy, zz).astype(F), (-0.3, -0.5, 0.0), (0.3, 0.5, 0.6)), 0)).ray((0, 0.03, min(z, 0.369)), (math.sin(a), math.cos(a) * 1.75, 0), 0.6, 700)
        rim.append((q[0], q[1], float(top(np.float32(q[1])))))
    objs.append(sculpt(f"{pre}_rim", Shape(("add", Sweep(rim, 0.0185, 0.0160, up=(0, 0, 1), n=82), 0)), M["accent_porcelain"], par, tris=2200, h=0.0052))
    g = Shape()
    for sx in (-1, 1):
        for sy in (-1, 1):
            c = v3((sx * 0.118, sy * 0.205, 0.0))
            g.add(Sweep([c + v3((sx * 0.012, sy * 0.012, 0.125)), c + v3((sx * 0.045, sy * 0.040, 0.085)), c + v3((sx * 0.030, sy * 0.030, 0.045)), c + v3((sx * 0.046, sy * 0.046, 0.020))], [0.032, 0.021, 0.0135, 0.0190], up=(0, 0, 1), n=18), 0)
            for k in (-1, 0, 1):
                g.add(Ell(c + v3((sx * (0.060 + 0.004 * (k == 0)) + k * 0.012 * sy, sy * (0.060 + 0.004 * (k == 0)) - k * 0.012 * sx, 0.0125)), (0.0115, 0.0115, 0.0125)), 0.003)
    # tap at the front end, taps either side
    y = -0.352
    g.add(Sweep([(0, y - 0.022, 0.345), (0, y - 0.026, 0.480), (0, y + 0.020, 0.530), (0, y + 0.070, 0.500), (0, y + 0.072, 0.470)], 0.0135, up=(1, 0, 0), n=30)).add(Ell((0, y - 0.024, 0.385), (0.024, 0.024, 0.012)), 0.004)
    for d in (-1, 1):
        g.add(Cone((d * 0.062, y - 0.010, 0.375), (d * 0.062, y - 0.012, 0.425), 0.0100)).add(Ell((d * 0.062, y - 0.012, 0.385), (0.018, 0.018, 0.009)), 0.003)
        for a in (0, PI / 2):
            g.add(Cone((d * 0.062 - math.cos(a) * 0.026, y - 0.012 - math.sin(a) * 0.026, 0.432), (d * 0.062 + math.cos(a) * 0.026, y - 0.012 + math.sin(a) * 0.026, 0.432), 0.0070))
    objs.append(sculpt(f"{pre}_gold", g, M["accent_gold"], par, tris=5200, h=0.0042))
    import random
    r = random.Random(3)
    fo = Shape(("add", Fn(lambda x, y, z: smax(tub(x, y, z, 0.014), np.abs(z - F(0.335)) - F(0.020), 0.012).astype(F), (-0.22, -0.40, 0.30), (0.22, 0.44, 0.37)), 0))
    for i in range(70):
        a, q = r.uniform(0, 2 * PI), math.sqrt(r.random())
        x, yy = 0.165 * q * math.cos(a), 0.02 + 0.315 * q * math.sin(a)
        rad = r.uniform(0.022, 0.048)
        fo.add(Ell((x, yy, 0.352 + r.uniform(-0.006, 0.026) + 0.018 * (q > 0.7)), rad), 0.010)
    for i, (x, yy, z, q) in enumerate(((0.170, 0.16, 0.395, 0.040), (0.196, 0.13, 0.350, 0.034), (0.204, 0.17, 0.300, 0.026), (-0.176, -0.12, 0.392, 0.036), (-0.198, -0.10, 0.348, 0.028))):
        fo.add(Ell((x, yy, z), q), 0.010)
    objs.append(sculpt(f"{pre}_foam", fo, M["foam"], par, tris=5200, h=0.0062, cavity=0.35, reach=0.012))
    d0 = v3((0.082, -0.225, 0.405))
    dk = Shape(("add", Ell(d0, (0.034, 0.046, 0.028)), 0)).add(Ell(d0 + v3((0, 0.040, 0.014)), (0.014, 0.020, 0.012), rot(0.6, 0, 0)), 0.014).add(Ell(d0 + v3((0, -0.026, 0.044)), 0.0265), 0.010)
    dk.both(lambda s_: Ell(d0 + v3((s_ * 0.030, 0.006, 0.006)), (0.008, 0.026, 0.015), rot(0.25, 0, 0)), 0.004)
    objs.append(sculpt(f"{pre}_duck", dk, M["mustard"], par, tris=900, h=0.0038))
    objs.append(sculpt(f"{pre}_beak", Shape(("add", Ell(d0 + v3((0, -0.054, 0.040)), (0.0125, 0.0130, 0.0055)), 0)), M["amber"], par, tris=140, h=0.0026))
    sculpt(f"{pre}_eye", Shape().both(lambda s_: Ell(d0 + v3((s_ * 0.0125, -0.046, 0.054)), 0.0042)), M["trim"], par, tris=100, h=0.0018)
    tw = Shape(("add", Fn(lambda x, y, z: smax(np.abs(tub(x, y, z) - F(0.0165)) - F(0.0048) - F(0.0022) * np.cos(y * F(120)), np.maximum(np.maximum(np.abs(y - F(0.03)) - F(0.080), F(0.175) - z), np.maximum(z - F(0.372), x)), 0.004).astype(F), (-0.25, -0.07, 0.16), (-0.08, 0.13, 0.40)), 0))
    tw.add(Sweep([(-0.215, y_, 0.372) for y_ in (-0.050, 0.03, 0.110)], 0.034, 0.010, up=(0, 0, 1), n=8), 0.006)
    objs.append(sculpt(f"{pre}_towel", tw, M["accent_seat"], par, tris=1200, h=0.0044, color=lambda P, N: np.where((np.abs(P[:, 2] - 0.215) < 0.012)[:, None], 1.0, 0.92) * np.ones((1, 3))))
    bake_ao(objs, rays=26, dist=0.10, strength=0.7, tint=(0.46, 0.46, 0.54))
    R_ = {"scale": 1.0, "seat": [0, 0.115, 0.290], "rider": 0.68, "pose": pose(legs=(-1.42, 0.06), knee=(0.55, 0.55), lean=-0.20, head=(0.04, 0.0))}
    return sit(R_, hands=((-0.205, 0.030, 0.408), (0.205, 0.030, 0.408)))


def carpet(M):
    """A flying carpet caught mid-wave: woven border and medallion, curled front, gold braid and swinging tassels."""
    par, pre = empty("car_carpet"), "car_carpet"
    W, L = 0.335, 0.500

    def top(x, y):
        """Height of the cloth: a travelling wave, front corners curling up."""
        nx, ny = np.abs(x) / F(W), y / F(L)
        curl = F(0.115) * np.maximum(-ny - F(0.52), 0) ** F(1.5) * F(2.6)
        return F(0.225) + F(0.026) * np.sin(y * F(8.2) + F(0.7)) + F(0.016) * np.sin(y * F(5.0) + x * F(7)) + F(0.026) * nx ** 2 * (F(1) + F(0.8) * np.maximum(ny, 0)) + curl * (F(0.55) + F(0.45) * nx ** 2)

    def rug(grow, t, dz=0.0, r=0.004):
        return Fn(lambda x, y, z: smax((np.abs(z - top(x, y) - F(dz)) - F(t)) * F(0.92), np.maximum(np.abs(x) - F(W + grow), np.abs(y) - F(L + grow)), r).astype(F), (-W - 0.02, -L - 0.02, 0.14), (W + 0.02, L + 0.02, 0.46))
    objs = [sculpt(f"{pre}_rug", Shape(("add", rug(0, 0.0100), 0)), M["rug"], par, tris=3000, h=0.0062)]

    def sheet(tag, P2, faces, dz, mat, k=1.0):
        """Flat pattern piece (x, y) laid exactly on the cloth, dz above it: same surface formula, so nothing flickers."""
        P2 = np.asarray(P2, dtype=np.float64)
        z = top(P2[:, 0], P2[:, 1]) + 0.0100 + dz
        me = mesh_from(f"{pre}_{tag}", np.column_stack([P2, z]), faces, M[mat])
        for f in me.polygons:
            f.use_smooth = True
        if sum(f.normal.z for f in me.polygons) < 0:
            me.flip_normals()
        set_colors(me, np.full((len(P2), 3), k))
        objs.append(link(me.name, me, par))

    def ring(outer, inner, steps):
        """Quads between two outlines with the same number of points."""
        o, i = np.asarray(outer), np.asarray(inner)
        n = len(o)
        P2 = np.vstack([o + (i - o) * t for t in np.linspace(0, 1, steps + 1)])
        return P2, [(j * n + a, j * n + (a + 1) % n, (j + 1) * n + (a + 1) % n, (j + 1) * n + a) for j in range(steps) for a in range(n)]

    def rect(w, l, n=22):
        c = [(-w, -l), (w, -l), (w, l), (-w, l)]
        return [tuple(np.array(c[k]) * (1 - t) + np.array(c[(k + 1) % 4]) * t) for k in range(4) for t in np.linspace(0, 1, n, endpoint=False)]

    def many(pieces):
        P2, faces = [], []
        for p, f in pieces:
            faces += [tuple(i + len(P2) for i in q) for q in f]
            P2 += [tuple(q) for q in p]
        return P2, faces

    def diamond(x, y, a, b_):
        return [(x, y), (x + a, y), (x, y + b_), (x - a, y), (x, y - b_)], [(0, 1, 2), (0, 2, 3), (0, 3, 4), (0, 4, 1)]

    def star(a, b_, n, k, m=160):
        """Medallion outline with n scallops."""
        q = np.linspace(0, 2 * PI, m, endpoint=False)
        r = (1 + k * np.cos(q * n)) / (np.abs(np.cos(q)) ** 1.35 + np.abs(np.sin(q)) ** 1.35) ** (1 / 1.35)
        return np.column_stack([np.cos(q) * a * r, np.sin(q) * b_ * r])
    nx, ny = 56, 84
    X, Y = np.meshgrid(np.linspace(-W + 0.002, W - 0.002, nx), np.linspace(-L + 0.002, L - 0.002, ny))
    q = np.arange(nx * ny).reshape(ny, nx)
    sheet("cloth", np.column_stack([X.ravel(), Y.ravel()]), [tuple(f) for f in np.stack([q[:-1, :-1], q[:-1, 1:], q[1:, 1:], q[1:, :-1]], -1).reshape(-1, 4)], 0.0008, "rug")
    sheet("band", *ring(rect(W - 0.030, L - 0.030), rect(W - 0.082, L - 0.082), 5), 0.0022, "rug", 0.46)
    sheet("lines", *many([ring(rect(W - 0.026, L - 0.026), rect(W - 0.033, L - 0.033), 1), ring(rect(W - 0.079, L - 0.079), rect(W - 0.086, L - 0.086), 1)]), 0.0034, "pattern")
    edge = []  # a run of diamonds along the dark border
    for d in (-1, 1):
        edge += [diamond(x, d * (L - 0.056), 0.0170, 0.0135) for x in np.linspace(-W + 0.056, W - 0.056, 7)]
        edge += [diamond(d * (W - 0.056), y, 0.0135, 0.0170) for y in np.linspace(-L + 0.056, L - 0.056, 11)[1:-1]]
    sheet("edge", *many(edge), 0.0042, "pattern")
    sheet("ring", *ring(star(0.196, 0.318, 12, 0.045), star(0.178, 0.294, 12, 0.045), 2), 0.0022, "pattern")
    sheet("medal", *ring(star(0.156, 0.262, 12, 0.045), star(0.060, 0.104, 12, 0.02), 9), 0.0022, "accent")
    sheet("inner", *ring(star(0.128, 0.218, 12, 0.045), star(0.118, 0.203, 12, 0.045), 1), 0.0034, "pattern")
    corner = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            for k, (a, b_) in enumerate(((0.030, 0.038), (0.012, 0.015), (0.012, 0.015))):
                corner.append(diamond(sx * (0.190 - (0.044 if k == 1 else 0)), sy * (0.352 - (0.056 if k == 2 else 0)), a, b_))
    sheet("corner", *many(corner), 0.0024, "pattern")

    t2 = lambda x, y: float(top(np.float32(x), np.float32(y)))  # noqa: E731
    br = Shape()
    for d in (-1, 1):  # braid: two strands twisted along every edge
        for ph in (0, PI):
            pts = [(d * W + 0.0052 * math.cos(q * 78 + ph), q, t2(d * W, q) + 0.0052 * math.sin(q * 78 + ph)) for q in np.linspace(-L, L, 91)]
            br.add(Sweep(pts, 0.0072, up=(0, 0, 1), n=181), 0.001)
            pts = [(q, d * L + 0.0052 * math.cos(q * 78 + ph), t2(q, d * L) + 0.0052 * math.sin(q * 78 + ph)) for q in np.linspace(-W, W, 61)]
            br.add(Sweep(pts, 0.0072, up=(0, 0, 1), n=121), 0.001)
    ts = Shape()
    for sy in (-1, 1):
        for i, x in enumerate(np.linspace(-W, W, 9)):
            big = i in (0, 8)
            o = v3((x, sy * L, t2(x, sy * L)))
            k = 1.55 if big else 1.0
            out = v3(((0.35 if x > 0 else -0.35) * big, sy * 0.75, -0.65))
            br.add(Ell(o + unit(out) * 0.012 * k, 0.0125 * k), 0.002)
            ts.add(Sweep([o + unit(out) * 0.016 * k, o + unit(out) * 0.040 * k, o + unit(out + v3((0, 0, -0.35))) * 0.072 * k], [0.0080 * k, 0.0125 * k, 0.0140 * k], up=(1, 0, 0), n=10, strands=5, depth=0.35))
    objs.append(sculpt(f"{pre}_braid", br, M["accent_gold"], par, tris=9000, h=0.0040))
    objs.append(sculpt(f"{pre}_tassel", ts, M["pattern"], par, tris=3000, h=0.0040, cavity=0.5))
    pl = Shape(("add", Ell((0, 0.070, t2(0, 0.07) + 0.034), (0.150, 0.125, 0.036)), 0))
    for a in range(4):
        q = PI / 4 + a * PI / 2
        pl.add(Ell((0.132 * math.cos(q), 0.070 + 0.110 * math.sin(q), t2(0, 0.07) + 0.030), 0.0145), 0.006)
    objs.append(sculpt(f"{pre}_cushion", pl, M["paint"], par, tris=1500, h=0.0058, cavity=0.3, reach=0.01))
    bake_ao(objs, rays=24, dist=0.10, strength=0.6, tint=(0.44, 0.38, 0.42))
    return {"scale": 1.0, "seat": [0, 0.075, t2(0, 0.07) + 0.110], "rider": 0.70, "pose": pose(legs=(-1.36, 0.52), knee=(1.55, 1.55), arms=(-0.62, 0.16), elbow=(-0.55, -0.55), head=(-0.10, 0.0))}


GARAGE = {"compact": compact, "suv": suv, "sports": sports, "van": van, "pickup": pickup, "convertible": convertible, "skateboard": skateboard, "scooter": scooter, "rocket": rocket, "cart": cart, "bathtub": bathtub, "carpet": carpet}
_ = (Lathe, link, mesh_from, set_colors, col)
