"""
Sculpting toolkit of the avatar/ride kit: signed-distance shapes on a numpy grid, meshed with OpenVDB, reduced with
Blender's quadric decimation, then snapped back onto the field. Shading normals come from the field's gradient, not from
the triangles, so a few thousand triangles still shade like a dense sculpt.

Units and axes: Blender (Z up, the figure faces -Y). A `Shape` is an ordered list of (op, primitive, blend).
"""
import math

import bpy
import numpy as np
import openvdb
from mathutils import Vector
from mathutils.bvhtree import BVHTree

F = np.float32
BIG = 9.0


def v3(p):
    return np.array(p, dtype=np.float64)


def unit(a):
    a = np.asarray(a, dtype=np.float64)
    return a / max(1e-12, np.linalg.norm(a))


WIDE = 0.02


def smin(a, b, k):
    if k <= 0:
        return np.minimum(a, b)
    if k >= WIDE:  # broad blends (face, torso): curvature-continuous, or the seam shows as a crease in the light
        k = k * 1.5
        h = np.maximum(k - np.abs(a - b), 0) / k
        return np.minimum(a, b) - h * h * h * k * (1 / 6)
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def smax(a, b, k):
    return -smin(-a, -b, k)


def rot(rx=0.0, ry=0.0, rz=0.0):
    """Rotation matrix Rz @ Ry @ Rx (radians)."""
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    X = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Y = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Z = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Z @ Y @ X


def ss(a, b, x):
    """Smoothstep from a to b (a > b falls)."""
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Prim:
    lo = hi = None

    def ev(self, x, y, z):
        raise NotImplementedError


class Fn(Prim):
    """Any field f(x, y, z) with a bounding box."""

    def __init__(self, f, lo, hi):
        self.f, self.lo, self.hi = f, v3(lo), v3(hi)

    def ev(self, x, y, z):
        return self.f(x, y, z)


class Ell(Prim):
    def __init__(self, c, r, R=None):
        self.c, self.r = v3(c), np.broadcast_to(np.asarray(r, dtype=np.float64), (3,)).copy()
        self.R = R
        e = self.r if R is None else np.sqrt((R * R) @ (self.r ** 2))
        self.lo, self.hi = self.c - e, self.c + e

    def ev(self, x, y, z):
        x, y, z = x - F(self.c[0]), y - F(self.c[1]), z - F(self.c[2])
        if self.R is not None:
            R = self.R.astype(F)
            x, y, z = R[0, 0] * x + R[1, 0] * y + R[2, 0] * z, R[0, 1] * x + R[1, 1] * y + R[2, 1] * z, R[0, 2] * x + R[1, 2] * y + R[2, 2] * z
        r = self.r.astype(F)
        k0 = np.sqrt((x / r[0]) ** 2 + (y / r[1]) ** 2 + (z / r[2]) ** 2)
        k1 = np.sqrt((x / r[0] ** 2) ** 2 + (y / r[1] ** 2) ** 2 + (z / r[2] ** 2) ** 2)
        return np.where(k0 < F(0.05), F(-r.min()), k0 * (k0 - 1) / np.maximum(k1, F(1e-6)))


class Cone(Prim):
    """Capsule with a radius per end."""

    def __init__(self, a, b, ra, rb=None):
        rb = ra if rb is None else rb
        self.a, self.b, self.ra, self.rb = v3(a), v3(b), ra, rb
        self.lo, self.hi = np.minimum(self.a - ra, self.b - rb), np.maximum(self.a + ra, self.b + rb)

    def ev(self, x, y, z):
        ab = self.b - self.a
        L2 = float(ab @ ab) or 1e-12
        px, py, pz = x - F(self.a[0]), y - F(self.a[1]), z - F(self.a[2])
        t = np.clip((px * F(ab[0]) + py * F(ab[1]) + pz * F(ab[2])) / F(L2), 0, 1)
        dx, dy, dz = px - t * F(ab[0]), py - t * F(ab[1]), pz - t * F(ab[2])
        return np.sqrt(dx * dx + dy * dy + dz * dz) - (F(self.ra) + t * F(self.rb - self.ra))


class Box(Prim):
    """Rounded box: half sizes, edge radius; `taper(z01) -> (kx, ky)` scales the section with height (0 bottom, 1 top)."""

    def __init__(self, c, half, r=0.0, R=None, taper=None):
        self.c, self.h, self.r, self.R, self.taper = v3(c), v3(half), r, R, taper
        e = self.h * (1.0 if taper is None else 1.35)
        e = e if R is None else np.abs(R) @ e
        self.lo, self.hi = self.c - e, self.c + e

    def ev(self, x, y, z):
        x, y, z = x - F(self.c[0]), y - F(self.c[1]), z - F(self.c[2])
        if self.R is not None:
            R = self.R.astype(F)
            x, y, z = R[0, 0] * x + R[1, 0] * y + R[2, 0] * z, R[0, 1] * x + R[1, 1] * y + R[2, 1] * z, R[0, 2] * x + R[1, 2] * y + R[2, 2] * z
        if self.taper:
            kx, ky = self.taper(np.clip(z / F(2 * self.h[2]) + F(0.5), 0, 1))
            x, y = x / kx, y / ky
        r = F(self.r)
        qx, qy, qz = np.abs(x) - F(self.h[0]) + r, np.abs(y) - F(self.h[1]) + r, np.abs(z) - F(self.h[2]) + r
        return np.sqrt(np.maximum(qx, 0) ** 2 + np.maximum(qy, 0) ** 2 + np.maximum(qz, 0) ** 2) + np.minimum(np.maximum(qx, np.maximum(qy, qz)), 0) - r


class Torus(Prim):
    """Ring in the local XY plane, optionally elliptical (Rx, Ry) with an elliptical tube (ru outward, rz up)."""

    def __init__(self, c, R0, r, R=None):
        self.c = v3(c)
        self.R0 = np.broadcast_to(np.asarray(R0, dtype=np.float64), (2,))
        self.r = np.broadcast_to(np.asarray(r, dtype=np.float64), (2,))
        self.R = R
        e = np.array([self.R0[0] + self.r[0], self.R0[1] + self.r[0], self.r[1]])
        e = e if R is None else np.abs(R) @ e
        self.lo, self.hi = self.c - e, self.c + e

    def ev(self, x, y, z):
        x, y, z = x - F(self.c[0]), y - F(self.c[1]), z - F(self.c[2])
        if self.R is not None:
            R = self.R.astype(F)
            x, y, z = R[0, 0] * x + R[1, 0] * y + R[2, 0] * z, R[0, 1] * x + R[1, 1] * y + R[2, 1] * z, R[0, 2] * x + R[1, 2] * y + R[2, 2] * z
        a, b = F(self.R0[0]), F(self.R0[1])
        k0 = np.sqrt((x / a) ** 2 + (y / b) ** 2)
        k1 = np.sqrt((x / a ** 2) ** 2 + (y / b ** 2) ** 2)
        u = k0 * (k0 - 1) / np.maximum(k1, F(1e-6))
        ru, rz = F(self.r[0]), F(self.r[1])
        q0 = np.sqrt((u / ru) ** 2 + (z / rz) ** 2)
        q1 = np.sqrt((u / ru ** 2) ** 2 + (z / rz ** 2) ** 2)
        return q0 * (q0 - 1) / np.maximum(q1, F(1e-6))


def catmull(pts, n):
    """n samples of a centripetal-ish Catmull-Rom curve through pts (any dimension)."""
    P = np.asarray(pts, dtype=np.float64)
    if len(P) == 2:
        t = np.linspace(0, 1, n)[:, None]
        return P[0] * (1 - t) + P[1] * t
    P = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    segs = len(P) - 3
    out = []
    for s in np.linspace(0, segs, n):
        i = min(int(s), segs - 1)
        t = s - i
        p0, p1, p2, p3 = P[i:i + 4]
        out.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    return np.array(out)


class Sweep(Prim):
    """
    Elliptical section swept along a smooth curve: half width `ru` across, half thickness `rv` along `up` (the outward
    normal; a vector, a list per point, or f(points)). Radii are lists resampled along the curve. `strands` cuts that
    many fine grooves along the length (hair flow), `depth` as a fraction of the thickness.
    """

    def __init__(self, pts, ru, rv=None, up=(0, 0, 1), n=None, strands=0, depth=0.18, phase=0.0, flat=2.0):
        n = n or max(6, 5 * (len(pts) - 1) + 1)
        self.p = catmull(pts, n)
        s = np.linspace(0, 1, n)

        def prof(r):
            r = np.atleast_1d(np.asarray(r, dtype=np.float64))
            return np.full(n, r[0]) if len(r) == 1 else catmull(r[:, None], n)[:, 0].clip(1e-5)

        self.ru = prof(ru)
        self.rv = self.ru if rv is None else prof(rv)
        t = np.gradient(self.p, axis=0)
        self.t = t / np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-9)
        up = up(self.p) if callable(up) else np.asarray(up, dtype=np.float64)
        up = np.broadcast_to(up, self.p.shape) if up.ndim == 1 else (up if len(up) == n else catmull(up, n))
        nrm = up - (up * self.t).sum(1, keepdims=True) * self.t
        self.n = nrm / np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
        self.strands, self.depth, self.phase = strands, depth, phase
        r = np.maximum(self.ru, self.rv)[:, None]
        self.lo, self.hi = (self.p - r).min(0), (self.p + r).max(0)
        self.s = s

    def seg(self, i, x, y, z):
        a, b = self.p[i], self.p[i + 1]
        ab = b - a
        L2 = float(ab @ ab) or 1e-12
        px, py, pz = x - F(a[0]), y - F(a[1]), z - F(a[2])
        t = np.clip((px * F(ab[0]) + py * F(ab[1]) + pz * F(ab[2])) / F(L2), 0, 1)
        dx, dy, dz = px - t * F(ab[0]), py - t * F(ab[1]), pz - t * F(ab[2])
        nm = unit(self.n[i] + self.n[i + 1])
        tg = unit(ab)
        bn = np.cross(tg, nm)
        u = dx * F(bn[0]) + dy * F(bn[1]) + dz * F(bn[2])
        v = dx * F(nm[0]) + dy * F(nm[1]) + dz * F(nm[2])
        w = dx * F(tg[0]) + dy * F(tg[1]) + dz * F(tg[2])
        ru = F(self.ru[i]) + t * F(self.ru[i + 1] - self.ru[i])
        rv = F(self.rv[i]) + t * F(self.rv[i + 1] - self.rv[i])
        rw = rv
        k0 = np.sqrt((u / ru) ** 2 + (v / rv) ** 2 + (w / rw) ** 2)
        k1 = np.sqrt((u / ru ** 2) ** 2 + (v / rv ** 2) ** 2 + (w / rw ** 2) ** 2)
        d = k0 * (k0 - 1) / np.maximum(k1, F(1e-6))
        if self.strands:
            d = d + rv * F(self.depth) * (F(0.5) - F(0.5) * np.cos(u / ru * F(math.pi * self.strands / 2) + F(self.phase)))
        return d

    def on_grid(self, ax, h, m):
        """The same field on a grid block, each segment only where it can matter (within m): long locks are cheap."""
        out = np.full(tuple(len(a) for a in ax), F(BIG))
        o = np.array([a[0] for a in ax], dtype=np.float64)
        n = np.array(out.shape)
        r = np.maximum(self.ru, self.rv)
        for i in range(len(self.p) - 1):
            g = max(r[i], r[i + 1]) + m
            lo = np.minimum(self.p[i], self.p[i + 1]) - g
            hi = np.maximum(self.p[i], self.p[i + 1]) + g
            a = np.clip(np.floor((lo - o) / h).astype(int), 0, n)
            b = np.clip(np.ceil((hi - o) / h).astype(int) + 1, 0, n)
            if (b <= a).any():
                continue
            sl = tuple(slice(a[k], b[k]) for k in range(3))
            e = self.seg(i, ax[0][sl[0]][:, None, None], ax[1][sl[1]][None, :, None], ax[2][sl[2]][None, None, :])
            out[sl] = np.minimum(out[sl], e)
        return out

    def ev(self, x, y, z):
        d = None
        for i in range(len(self.p) - 1):
            s = self.seg(i, x, y, z)
            d = s if d is None else np.minimum(d, s)
        return d


class Prism(Prim):
    """Closed 2D polygon extruded along an axis. pts in the plane (a, b): axis 'y' -> (x, z), 'x' -> (y, z), 'z' -> (x, y)."""

    def __init__(self, pts, axis, c0, c1, r=0.0):
        self.q = np.asarray(pts, dtype=np.float64)
        self.axis, self.c0, self.c1, self.r = axis, min(c0, c1), max(c0, c1), r
        l2, h2 = self.q.min(0), self.q.max(0)
        i = {"x": (1, 2, 0), "y": (0, 2, 1), "z": (0, 1, 2)}[axis]
        lo, hi = np.zeros(3), np.zeros(3)
        lo[i[0]], lo[i[1]], lo[i[2]] = l2[0], l2[1], self.c0
        hi[i[0]], hi[i[1]], hi[i[2]] = h2[0], h2[1], self.c1
        self.lo, self.hi = lo, hi

    def d2(self, a, b):
        q = self.q.astype(F)
        a, b = np.broadcast_arrays(a, b)
        d = np.full(a.shape, F(1e9))
        s = np.ones(a.shape, dtype=F)
        n = len(q)
        for i in range(n):
            j = i - 1
            ex, ey = q[j][0] - q[i][0], q[j][1] - q[i][1]
            wx, wy = a - q[i][0], b - q[i][1]
            t = np.clip((wx * ex + wy * ey) / max(1e-12, ex * ex + ey * ey), 0, 1)
            bx, by = wx - ex * t, wy - ey * t
            d = np.minimum(d, bx * bx + by * by)
            c1, c2, c3 = b >= q[i][1], b < q[j][1], ex * wy > ey * wx
            s = np.where((c1 & c2 & c3) | (~c1 & ~c2 & ~c3), -s, s)
        return s * np.sqrt(d)

    def ev(self, x, y, z):
        a, b, w = {"x": (y, z, x), "y": (x, z, y), "z": (x, y, z)}[self.axis]
        r = F(self.r)
        d = self.d2(a, b) + r
        e = np.abs(w - F((self.c0 + self.c1) / 2)) - F((self.c1 - self.c0) / 2) + r
        return np.minimum(np.maximum(d, e), 0) + np.sqrt(np.maximum(d, 0) ** 2 + np.maximum(e, 0) ** 2) - r


class Lathe(Prim):
    """Closed (radius, z) polygon turned about the vertical axis through c (radius >= 0; polygon may touch r = 0)."""

    def __init__(self, c, prof, r=0.0, R=None, sx=1.0, sy=1.0, wave=None):
        self.c, self.R, self.r, self.wave = v3(c), R, r, wave
        q = np.asarray(prof, dtype=np.float64)
        self.poly = Prism(np.vstack([q, q[::-1] * [-1, 1]]) if False else q, "y", 0, 0)
        self.sx, self.sy = sx, sy
        m = q[:, 0].max() * 1.15
        e = np.array([m * sx, m * sy, 0])
        lo, hi = np.array([-e[0], -e[1], q[:, 1].min()]), np.array([e[0], e[1], q[:, 1].max()])
        if R is not None:
            mid, half = (lo + hi) / 2, (hi - lo) / 2
            mid, half = R @ mid, np.abs(R) @ half
            lo, hi = mid - half, mid + half
        self.lo, self.hi = self.c + lo, self.c + hi

    def ev(self, x, y, z):
        x, y, z = x - F(self.c[0]), y - F(self.c[1]), z - F(self.c[2])
        if self.R is not None:
            R = self.R.astype(F)
            x, y, z = R[0, 0] * x + R[1, 0] * y + R[2, 0] * z, R[0, 1] * x + R[1, 1] * y + R[2, 1] * z, R[0, 2] * x + R[1, 2] * y + R[2, 2] * z
        x, y = x / F(self.sx), y / F(self.sy)
        rad = np.sqrt(x * x + y * y)
        if self.wave:
            rad = rad / self.wave(np.arctan2(y, x), z)
        return self.poly.d2(rad, z) - F(self.r)


class Shape:
    far = 0.026  # how far warps may push the surface out; raise it on a shape that swells more

    def __init__(self, *ops):
        self.ops = list(ops)

    def add(self, p, k=0.0):
        self.ops.append(("add", p, k))
        return self

    def sub(self, p, k=0.0):
        self.ops.append(("sub", p, k))
        return self

    def cut(self, p, k=0.0):
        """Keep only the part inside p."""
        self.ops.append(("int", p, k))
        return self

    def warp(self, f):
        """f(d, x, y, z) -> d over the whole grid (offsets, folds, grooves)."""
        self.ops.append(("fn", f, 0))
        return self

    def both(self, make, k=0.0, op="add"):
        """make(side) for side -1 and 1."""
        for s in (-1, 1):
            self.ops.append((op, make(s), k))
        return self

    def copy(self):
        c = Shape(*self.ops)
        c.far = self.far
        return c

    def at(self, P):
        """Exact field at points (n, 3)."""
        P = np.asarray(P, dtype=F).reshape(-1, 3)
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        d = np.full(len(P), F(BIG))
        for op, p, k in self.ops:
            if op == "fn":
                d = p(d, x, y, z)
            else:
                e = p.ev(x, y, z)
                d = smin(d, e, k) if op == "add" else smax(d, -e, k) if op == "sub" else smax(d, e, k)
        return d

    def bounds(self):
        ps = [p for op, p, _ in self.ops if op == "add"]
        return np.min([p.lo for p in ps], axis=0), np.max([p.hi for p in ps], axis=0)

    def front(self, x, z, y0=-0.6, y1=0.3, n=600):
        """y of the first surface hit looking along +Y at (x, z)."""
        ys = np.linspace(y0, y1, n)
        d = self.at(np.stack([np.full(n, x), ys, np.full(n, z)], 1))
        i = int(np.argmax(d < 0))
        if d[i] >= 0:
            return None
        t = d[i - 1] / (d[i - 1] - d[i])
        return float(ys[i - 1] + (ys[i] - ys[i - 1]) * t)

    def ray(self, o, dirn, far=1.5, n=1500):
        """Outermost surface point along the ray from inside point o in direction dirn."""
        o, dirn = v3(o), unit(dirn)
        s = np.linspace(0, far, n)
        d = self.at(o + s[:, None] * dirn)
        idx = np.nonzero(d < 0)[0]
        return o + dirn * s[idx[-1]] if len(idx) else o

    def rays(self, o, dirs, far=0.8, n=400):
        """Vectorised `ray` for many directions."""
        D = np.asarray(dirs, dtype=np.float64)
        D = D / np.linalg.norm(D, axis=1, keepdims=True)
        s = np.linspace(0, far, n)
        P = v3(o)[None, None] + D[:, None] * s[None, :, None]
        d = self.at(P.reshape(-1, 3)).reshape(len(D), n)
        inside = d < 0
        last = n - 1 - np.argmax(inside[:, ::-1], axis=1)
        last = np.where(inside.any(1), last, 0)
        return v3(o) + D * s[last][:, None]

    def normal(self, P, e=1e-3):
        P = np.asarray(P, dtype=np.float64).reshape(-1, 3)
        g = np.stack([self.at(P + np.eye(3)[i] * e) - self.at(P - np.eye(3)[i] * e) for i in range(3)], 1).astype(np.float64)
        return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)

    def grid(self, h, lo=None, hi=None, pad=4):
        last = max([i for i, o in enumerate(self.ops) if o[0] == "fn"], default=-1)  # warps may push the surface outwards
        pad = pad + (self.far / h if last >= 0 else 0)
        l0, h0 = self.bounds() if lo is None or hi is None else (None, None)
        lo = v3(lo) if lo is not None else l0
        hi = v3(hi) if hi is not None else h0
        lo, hi = lo - pad * h, hi + pad * h
        n = np.ceil((hi - lo) / h).astype(int) + 1
        ax = [(lo[i] + np.arange(n[i]) * h).astype(F) for i in range(3)]
        d = np.full(tuple(n), F(BIG))
        for i_op, (op, p, k) in enumerate(self.ops):
            if op == "fn":
                d = p(d, ax[0][:, None, None], ax[1][None, :, None], ax[2][None, None, :]).astype(F)
                continue
            if op == "int":
                sl = (slice(None),) * 3
            else:
                # a shape must reach as far as any later blend can feel it
                kk = max(q[2] for q in self.ops[i_op:])
                m = kk * (1.5 if kk >= WIDE else 1) + 3 * h + (self.far if i_op < last else 0)
                a = np.clip(np.floor((p.lo - m - lo) / h).astype(int), 0, n)
                b = np.clip(np.ceil((p.hi + m - lo) / h).astype(int) + 1, 0, n)
                if (b <= a).any():
                    continue
                sl = tuple(slice(a[i], b[i]) for i in range(3))
            if isinstance(p, Sweep):
                e = p.on_grid([ax[i][sl[i]] for i in range(3)], h, m if op != "int" else 9.0)
            else:
                e = p.ev(ax[0][sl[0]][:, None, None], ax[1][sl[1]][None, :, None], ax[2][sl[2]][None, None, :])
            cur = d[sl]
            d[sl] = smin(cur, e, k) if op == "add" else smax(cur, -e, k) if op == "sub" else smax(cur, e, k)
        if not np.isfinite(d).all():
            raise ValueError("field has NaN: a root of a negative number in a warp?")
        return Grid(d, lo, h)


class Grid:
    def __init__(self, d, lo, h):
        self.d, self.lo, self.h = d, lo, h

    def sample(self, P):
        q = (np.asarray(P, dtype=np.float64) - self.lo) / self.h
        n = np.array(self.d.shape)
        q = np.clip(q, 0, n - 1.001)
        i = q.astype(int)
        f = q - i
        out = 0.0
        for a in (0, 1):
            for b in (0, 1):
                for c in (0, 1):
                    w = (f[:, 0] if a else 1 - f[:, 0]) * (f[:, 1] if b else 1 - f[:, 1]) * (f[:, 2] if c else 1 - f[:, 2])
                    out = out + w * self.d[i[:, 0] + a, i[:, 1] + b, i[:, 2] + c]
        return out

    def grad(self, P, e=None):
        e = e or self.h
        P = np.asarray(P, dtype=np.float64)
        g = np.stack([self.sample(P + np.eye(3)[i] * e) - self.sample(P - np.eye(3)[i] * e) for i in range(3)], 1)
        return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)

    def polygons(self):
        w = 4 * self.h
        g = openvdb.FloatGrid(w)
        g.copyFromArray(np.clip(self.d, -w, w))
        P, tri, quad = g.convertToPolygons(0.0, 0.0)
        P = P.astype(np.float64) * self.h + self.lo
        faces = np.vstack([tri.reshape(-1, 3), quad[:, [0, 1, 2]], quad[:, [0, 2, 3]]]) if len(quad) else tri
        a, b, c = P[faces[:, 0]], P[faces[:, 1]], P[faces[:, 2]]
        if np.einsum("ij,ij->i", a, np.cross(b, c)).sum() < 0:
            faces = faces[:, ::-1]
        return P, faces


def mesh_from(name, P, faces, material=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(p) for p in P], [], [tuple(int(i) for i in f) for f in faces])
    if material is not None:
        me.materials.append(material)
    me.update()
    return me


def link(name, me, parent=None):
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    if parent is not None:
        o.parent = parent
        m = parent
        off = Vector((0, 0, 0))
        while m is not None:
            off += m.location
            m = m.parent
        o.matrix_parent_inverse.identity()
        o.matrix_parent_inverse.translation = -off
    return o


def coords(me):
    P = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get("co", P)
    return P.reshape(-1, 3).astype(np.float64)


def set_normals(me, N):
    for p in me.polygons:
        p.use_smooth = True
    me.normals_split_custom_set_from_vertices([tuple(n) for n in N])


def normals_of(me):
    N = np.zeros((len(me.vertices), 3))
    li = np.empty(len(me.loops), dtype=np.int32)
    me.loops.foreach_get("vertex_index", li)
    cn = np.empty(len(me.loops) * 3, dtype=np.float32)
    me.corner_normals.foreach_get("vector", cn)
    np.add.at(N, li, cn.reshape(-1, 3))
    return N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)


def set_colors(me, C):
    C = np.asarray(C, dtype=np.float32)
    C = np.hstack([C, np.ones((len(C), 1), dtype=np.float32)]) if C.shape[1] == 3 else C
    a = me.color_attributes.get("Col") or me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    a.data.foreach_set("color", C.ravel())
    me.color_attributes.active_color = a


def get_colors(me):
    a = me.color_attributes.get("Col")
    if a is None:
        return np.ones((len(me.vertices), 3))
    C = np.empty(len(me.vertices) * 4, dtype=np.float32)
    a.data.foreach_get("color", C)
    return C.reshape(-1, 4)[:, :3].astype(np.float64)


def get_alpha(me):
    """Per-vertex opacity (soft edges of make-up); None when the mesh is solid."""
    a = me.color_attributes.get("Col")
    if a is None:
        return None
    C = np.empty(len(me.vertices) * 4, dtype=np.float32)
    a.data.foreach_get("color", C)
    A = C.reshape(-1, 4)[:, 3].astype(np.float64)
    return A if A.min() < 0.999 else None


def _submesh(P, faces, mask):
    f = faces[mask]
    used = np.unique(f)
    idx = np.full(len(P), -1)
    idx[used] = np.arange(len(used))
    return P[used], idx[f]


def _reduce(P, faces, tris, pin=None):
    """Quadric decimation to about `tris` triangles; vertices in the mask `pin` go last (shared zone borders)."""
    if len(faces) <= tris:
        return P, faces
    me = mesh_from("_d", P, faces)
    o = link("_d", me)
    mod = o.modifiers.new("d", "DECIMATE")
    mod.ratio = tris / len(faces)
    if pin is not None and pin.any():
        vg = o.vertex_groups.new(name="w")
        vg.add([int(i) for i in np.nonzero(~pin)[0]], 0.02, "REPLACE")
        vg.add([int(i) for i in np.nonzero(pin)[0]], 1.0, "REPLACE")
        mod.vertex_group = "w"
        mod.invert_vertex_group = True
        mod.vertex_group_factor = 1.0
    m2 = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(o)
    bpy.data.meshes.remove(me)
    m2.calc_loop_triangles()
    t = np.empty(len(m2.loop_triangles) * 3, dtype=np.int32)
    m2.loop_triangles.foreach_get("vertices", t)
    Q = coords(m2)
    bpy.data.meshes.remove(m2)
    return Q, t.reshape(-1, 3)


def box_zone(lo, hi):
    """Zone value: distance inside an axis box (negative outside)."""
    lo, hi = v3(lo), v3(hi)
    return lambda P: np.minimum(P - lo, hi - P).min(1)


def ball_zone(c, r):
    return lambda P: r - np.linalg.norm((P - v3(c)), axis=1)


DETAIL = 1.0  # triangle budget multiplier, set per kit


def sculpt(name, shape, material, parent=None, tris=2000, h=0.0025, lo=None, hi=None, zones=(), color=None, soft=1.0, keep=None, cavity=0.0, reach=0.004):
    """
    Mesh a Shape with about `tris` triangles. `zones` [(value(P) > 0 inside, triangles)] get a budget of their own (a
    mouth needs more than a skull). color(P, N) paints
    linear RGB, `cavity` darkens creases narrower than `reach`; keep(P) drops hidden surface (skin under clothes) after meshing.
    """
    tris *= DETAIL
    g = shape.grid(h, lo, hi)
    P, faces = g.polygons()
    if keep is not None:
        P, faces = _submesh(P, faces, keep(P)[faces].all(1))
    if zones:
        # an even first pass, then each zone to its own budget; border vertices are shared and kept, so no seam opens
        P, faces = _reduce(P, faces, 3.4 * (tris + sum(b for _, b in zones) * DETAIL))
        mid = P[faces].mean(1)
        val = np.stack([z(mid) for z, _ in zones], 1) > 0
        own = np.where(val.any(1), np.argmax(val, axis=1), len(zones))
        lo_z = np.full(len(P), 99)
        hi_z = np.full(len(P), -1)
        for k in range(3):
            np.minimum.at(lo_z, faces[:, k], own)
            np.maximum.at(hi_z, faces[:, k], own)
        border = lo_z != hi_z
        parts = []
        for i in range(len(zones) + 1):
            q = own == i
            if not q.any():
                continue
            used = np.unique(faces[q])
            parts.append(_reduce(*_submesh(P, faces, q), tris if i == len(zones) else zones[i][1] * DETAIL, border[used]))
        off = np.cumsum([0] + [len(p) for p, _ in parts])
        P = np.vstack([p for p, _ in parts])
        faces = np.vstack([f + off[i] for i, (_, f) in enumerate(parts)])
    else:
        P, faces = _reduce(P, faces, tris)
    for _ in range(2):  # back onto the surface after the collapse moved vertices off it
        P = P - g.grad(P) * np.clip(g.sample(P), -2 * h, 2 * h)[:, None]
    me = mesh_from(name, P, faces, material)
    N = g.grad(P, e=h * soft)
    set_normals(me, N)
    C = np.ones((len(P), 3)) if color is None else np.asarray(color(P, N), dtype=np.float64)
    if cavity:
        k = np.clip((reach - g.sample(P + N * reach)) / reach, -0.35, 1)  # the field grows slower out of a crease
        C = C * (1 - cavity * k)[:, None]
    set_colors(me, np.clip(C, 0, 1))
    return link(name, me, parent)


def patch(name, f, nu, nv, material, parent=None, wrap=False, color=None, face=(0, -1, 0)):
    """Parametric surface f(u, v) -> (x, y, z) over [0,1]^2, u closed when `wrap`, turned to look towards `face`."""
    us = np.linspace(0, 1, nu, endpoint=not wrap)
    vs = np.linspace(0, 1, nv)
    P = np.array([f(u, v) for v in vs for u in us], dtype=np.float64)
    faces = []
    for j in range(nv - 1):
        for i in range(nu if wrap else nu - 1):
            a, b = j * nu + i, j * nu + (i + 1) % nu
            c, d = b + nu, a + nu
            faces += [(a, b, c), (a, c, d)]
    faces = np.array(faces)
    A, B, C = P[faces[:, 0]], P[faces[:, 1]], P[faces[:, 2]]
    X = np.cross(B - A, C - A)
    faces = faces[np.linalg.norm(X, axis=1) > 1e-12]
    if X.sum(0) @ v3(face) < 0:
        faces = faces[:, ::-1]
    me = mesh_from(name, P, faces, material)
    for p in me.polygons:
        p.use_smooth = True
    if color is not None:
        uv = np.array([(u, v) for v in vs for u in us])
        set_colors(me, color(uv, P))
    return link(name, me, parent)


def _hemi(n):
    """Cosine-weighted unit hemisphere directions (z up), stratified."""
    i = np.arange(n) + 0.5
    r = np.sqrt(i / n)
    a = math.pi * (1 + 5 ** 0.5) * i
    return np.stack([r * np.cos(a), r * np.sin(a), np.sqrt(np.maximum(0, 1 - r * r))], 1)


def bake_ao(objs, blockers=(), rays=40, dist=0.22, strength=0.75, tint=(0.55, 0.5, 0.6), floor=0.25):
    """
    Multiply ambient occlusion into the vertex colours of `objs`, occluded by themselves and `blockers`. `tint` is the
    colour of full occlusion, so creases go warm/cool instead of grey.
    """
    dg = bpy.context.evaluated_depsgraph_get()
    P, T, off = [], [], 0
    for o in list(objs) + list(blockers):
        M = np.array(o.matrix_world) if o.parent is None else np.array(world(o))
        c = coords(o.data) @ M[:3, :3].T + M[:3, 3]
        o.data.calc_loop_triangles()
        t = np.empty(len(o.data.loop_triangles) * 3, dtype=np.int32)
        o.data.loop_triangles.foreach_get("vertices", t)
        P.append(c)
        T.append(t.reshape(-1, 3) + off)
        off += len(c)
    tree = BVHTree.FromPolygons([tuple(p) for p in np.vstack(P)], [tuple(int(i) for i in t) for t in np.vstack(T)])
    H = _hemi(rays)
    for o, c in zip(objs, P):
        N = normals_of(o.data)
        ref = np.where(np.abs(N[:, 2:3]) < 0.9, [[0, 0, 1.0]], [[1.0, 0, 0]])
        X = np.cross(ref, N)
        X /= np.maximum(np.linalg.norm(X, axis=1, keepdims=True), 1e-9)
        Y = np.cross(N, X)
        occ = np.zeros(len(c))
        for i in range(len(c)):
            org = Vector(c[i] + N[i] * 0.0022)
            s = 0.0
            for hx, hy, hz in H:
                dirn = X[i] * hx + Y[i] * hy + N[i] * hz
                hit = tree.ray_cast(org, Vector(dirn), dist)
                if hit[0] is not None:
                    s += 1 - (hit[3] / dist) ** 0.7
            occ[i] = s / rays
        a = np.clip(occ * strength * 1.35, 0, 1 - floor)[:, None]
        set_colors(o.data, get_colors(o.data) * (1 - a + a * np.array(tint)[None]) * 1.0)
    del dg


def settle(objs, q=0.6):
    """Scale vertex colours so the typical lit spot shows the chosen colour itself, not a darkened one."""
    C = np.vstack([get_colors(o.data) for o in objs])
    k = max(0.2, float(np.quantile(C.mean(1), q)))
    for o in objs:
        set_colors(o.data, np.clip(get_colors(o.data) / k, 0, 1))


def world(o):
    from mathutils import Matrix
    M = Matrix.Translation(o.location) if o.type == "EMPTY" else o.matrix_basis.copy()
    p = o.parent
    if p is not None:
        return world(p) @ o.matrix_parent_inverse @ M
    return M


def tris_of(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)
