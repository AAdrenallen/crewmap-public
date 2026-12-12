"""
CrewMap asset pipeline (F8). Run headless:

    blender -b -P tools/blender/build_assets.py -- apps/mobile/assets/models [avatar|cars]   # one kit only; manifest merged
    node tools/blender/optimize.mjs apps/mobile/assets/models    # dedup + weld + quantize; always run after
    blender -b -P tools/blender/preview_rides.py -- apps/mobile/assets/models out.png    # rider pose check

Builds an original, stylised character kit and fifteen rides procedurally (no third-party assets) from a few modelling
primitives — lathed profiles, hardened-normal bevelled boxes, Bezier tubes and deformed ellipsoids — and exports:
  avatar.glb  — every part variant as a named node (body_*, face_*, hair_*, top_*, bottom_*, shoes_*, hat_*,
                glasses_*, acc_*); shared parts (head, neck, nose, ears) are unprefixed; legL/legR/armL/armR are
                pivots for the walk cycle. Materials skin / hair / top / bottom / shoe / shoe2 / hat / frame / extra / accent
                are recoloured at runtime from the avatar config; the rest (ink, white, iris, mouth, metal, gold, lens
                tints, ...) are fixed. Variant tags: `_B<body>-...` (clothes fitted for those bodies), `_H`/`_W` (hair without/with a hat).
  cars.glb    — car_<model> nodes with a clear-coated `paint` material (recoloured), glass, tyre, rim, light, trim.
  manifest.json — part ids, triangle counts (budget: ≤ 16k tris per worst-case composed avatar, ≤ 4k per ride) and
                  per-ride seat / scale / rider pose (`rides`), read by the app and preview_rides.py.
Meshes are joined per part variant, pivot and material before export (one draw call each).
Part ids must match packages/shared/src/avatar.ts (checked by packages/shared/test/avatar-assets.test.ts).
Blender frame: Z up, the figure faces -Y, ~1 unit tall.
"""
import bpy
import bmesh
import json
import math
import random
import os
import re
import sys
from mathutils import Euler, Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "apps/mobile/assets/models")
os.makedirs(OUT, exist_ok=True)

# ----------------------------------------------------------------------------------------------------------------
# modelling helpers (everything is built in world space, then parented with a compensating inverse)

MATS = {}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()


def mat(name, rgb=(0.8, 0.8, 0.8), rough=0.6, metal=0.0, emit=0.0, coat=0.0, sheen=0.0, double=False):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = not double
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*rgb, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = (*rgb, 1)
        b.inputs["Emission Strength"].default_value = emit
    if coat:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.06
    if sheen:
        b.inputs["Sheen Weight"].default_value = sheen
    MATS[name] = m
    return m


def T(loc):
    return Matrix.Translation(Vector(loc))


def R(rot):
    return Euler(rot, "XYZ").to_matrix().to_4x4()


def S(sc):
    return Matrix.Diagonal((*sc, 1.0))


def wmat(o):
    m = T(o.location)
    return wmat(o.parent) @ m if o.parent is not None else m


def empty(name, loc=(0, 0, 0), parent=None):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    o.location = loc
    o.parent = parent
    return o


def from_bm(name, bm, material, parent=None, smooth=True, sharp=None):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.materials.append(material)
    for p in me.polygons:
        p.use_smooth = smooth
    if sharp is not None:
        me.set_sharpness_by_angle(angle=math.radians(sharp))
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    if parent is not None:
        o.parent = parent
        o.matrix_parent_inverse = wmat(parent).inverted()
    return o


def xform(bm, M):
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts[:])


def ellip(name, size, loc, material, parent=None, seg=16, rings=10, rot=(0, 0, 0), deform=None, keep=None):
    """Ellipsoid; `keep(co)` trims and `deform(co)` reshapes in unit-sphere space before scaling."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    if keep is not None:
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep(v.co)], context="VERTS")
    if deform is not None:
        for v in bm.verts:
            v.co = deform(v.co.copy())
    xform(bm, T(loc) @ R(rot) @ S(size))
    return from_bm(name, bm, material, parent)


def lathe(name, prof, material, parent=None, seg=16, M=None, wave=None, caps=(True, True), drop=None):
    """Surface of revolution around local Z. prof: [(z, r) | (z, rx, ry)] with z increasing; r=0 closes a tip.
    wave(angle, z) multiplies the radius (cloth folds, pleats, ribbing)."""
    bm = bmesh.new()
    rings = []
    for p in prof:
        z, rx, ry = (p[0], p[1], p[1]) if len(p) == 2 else p
        if rx < 1e-6:
            rings.append([bm.verts.new((0, 0, z))] * seg)
            continue
        ring = []
        for i in range(seg):
            a = 2 * math.pi * i / seg
            k = wave(a, z) if wave else 1.0
            ring.append(bm.verts.new((rx * k * math.cos(a), ry * k * math.sin(a), z)))
        rings.append(ring)
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(seg):
            j = (i + 1) % seg
            quad = [r0[i], r0[j], r1[j], r1[i]]
            vs = [v for k, v in enumerate(quad) if v not in quad[:k]]
            if len(vs) >= 3:
                bm.faces.new(vs)
    for idx, top in ((0, False), (-1, True)):
        ring = rings[idx]
        if caps[0 if idx == 0 else 1] and ring[0] is not ring[1]:
            c = bm.verts.new((0, 0, ring[0].co.z))
            for i in range(seg):
                j = (i + 1) % seg
                bm.faces.new((c, ring[i], ring[j]) if top else (c, ring[j], ring[i]))
    if drop is not None:  # drop(face centre) cuts openings (armholes, necklines), in local space before M
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if drop(f.calc_center_median())], context="FACES")
    if M is not None:
        xform(bm, M)
    return from_bm(name, bm, material, parent)


def loft(name, outline, layers, material, parent=None, M=None, caps=(True, True)):
    """Closed 2D outline [(u, v)] swept through layers [(w, scale[, du, dv])] in local (x, y, z) = (u, v, w); caps fan
    to the ring centre. Rounded soles, lenses, ears, wings."""
    bm = bmesh.new()
    rings = []
    for L in layers:
        du, dv = (L[2], L[3]) if len(L) > 3 else (0.0, 0.0)
        rings.append([bm.verts.new((u * L[1] + du, v * L[1] + dv, L[0])) for u, v in outline])
    n = len(outline)
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
    for idx, on in ((0, caps[0]), (-1, caps[1])):
        if on:
            rr = rings[idx]
            c = bm.verts.new(sum((v.co for v in rr), Vector()) / n)
            for i in range(n):
                j = (i + 1) % n
                bm.faces.new((c, rr[i], rr[j]) if idx == -1 else (c, rr[j], rr[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if M is not None:
        xform(bm, M)
    return from_bm(name, bm, material, parent)


def sgnpow(c, p):
    return math.copysign(abs(c) ** p, c)


def superellipse(w, h, p=2.0, n=20):
    return [(w * sgnpow(math.cos(a), 2 / p), h * sgnpow(math.sin(a), 2 / p)) for a in [2 * math.pi * k / n for k in range(n)]]


def tube(name, pts, r, material, parent=None, radii=None, res=3, bev=1, cyclic=False, caps=True):
    """Smooth Bezier tube through pts (auto handles); radii taper per point."""
    cu = bpy.data.curves.new(name + "_c", "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = r
    cu.bevel_resolution = bev
    cu.resolution_u = res
    cu.use_fill_caps = caps
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(len(pts) - 1)
    sp.use_cyclic_u = cyclic
    for i, (bp, co) in enumerate(zip(sp.bezier_points, pts)):
        bp.co = co
        bp.handle_left_type = bp.handle_right_type = "AUTO"
        bp.radius = radii[i] if radii else 1.0
    ob = bpy.data.objects.new(name + "_tmp", cu)
    bpy.context.collection.objects.link(ob)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    bm = bmesh.new()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    return from_bm(name, bm, material, parent)


def ring(name, R_, r, loc, material, parent=None, rot=(0, 0, 0), n=20, scale=(1, 1), minor=6):
    """Torus (optionally elliptical) for hems, cuffs, collars and bands."""
    bm = bmesh.new()
    grid = []
    for i in range(n):
        a = 2 * math.pi * i / n
        cx, cy = R_ * scale[0] * math.cos(a), R_ * scale[1] * math.sin(a)
        nrm = Vector((scale[1] * math.cos(a), scale[0] * math.sin(a), 0)).normalized()
        grid.append([bm.verts.new((cx + nrm.x * r * math.cos(b), cy + nrm.y * r * math.cos(b), r * math.sin(b))) for b in [2 * math.pi * j / minor for j in range(minor)]])
    for i in range(n):
        for j in range(minor):
            i2, j2 = (i + 1) % n, (j + 1) % minor
            bm.faces.new((grid[i][j], grid[i2][j], grid[i2][j2], grid[i][j2]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    xform(bm, T(loc) @ R(rot))
    return from_bm(name, bm, material, parent)


def bevel_mod(o, width, seg=3, angle=None):
    mod = o.modifiers.new("bevel", "BEVEL")
    mod.width = width
    mod.segments = seg
    mod.harden_normals = True
    mod.limit_method = "ANGLE" if angle else "NONE"
    if angle:
        mod.angle_limit = math.radians(angle)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier="bevel")
    return o


def rbox(name, size, loc, material, parent=None, b=0.25, seg=2, rot=(0, 0, 0), taper=None):
    """Rounded box with hardened normals. taper=(sx, sy) scales the top face (trapezoids, wedges)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    if taper:
        for v in bm.verts:
            if v.co.z > 0:
                v.co.x *= taper[0]
                v.co.y *= taper[1]
    xform(bm, S(size))
    o = from_bm(name, bm, material, None)
    if seg:  # seg=0: plain box (tiny parts)
        bevel_mod(o, b * min(size), seg)
    me = o.data
    me.transform(T(loc) @ R(rot))
    if parent is not None:
        o.parent = parent
        o.matrix_parent_inverse = wmat(parent).inverted()
    return o


def extrude_profile(name, prof, width, material, parent=None, top_taper=1.0, z_split=None, bevel=0.06, seg=3):
    """Side profile polygon in (y, z) extruded symmetrically along X; verts above z_split narrow by top_taper."""
    bm = bmesh.new()
    left = [bm.verts.new((-width / 2, y, z)) for y, z in prof]
    right = [bm.verts.new((width / 2, y, z)) for y, z in prof]
    n = len(prof)
    bm.faces.new(left[::-1])
    bm.faces.new(right)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((left[i], left[j], right[j], right[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if z_split is not None:
        for v in bm.verts:
            if v.co.z > z_split:
                v.co.x *= top_taper
    o = from_bm(name, bm, material, None)
    bevel_mod(o, bevel, seg, angle=25)
    if parent is not None:
        o.parent = parent
        o.matrix_parent_inverse = wmat(parent).inverted()
    return o


VARIANT_TAG = re.compile(r"_(B[a-z-]+|H|W)(?=_|$)")


def consolidate(variant_of):
    """Join meshes that always render together (same parent, same part variant, same material) into one object, so
    one draw call each. `variant_of(name)` gives the variant prefix (e.g. "hat_cap") or "" for shared parts; joined
    objects keep that prefix, so the runtime's name-based variant switch still works. A variant tag in the mesh name
    is kept as well: `_B<body>-<body>` (clothes fitted for those bodies), `_H` (hair hidden under a hat), `_W` (hair
    shown only under a hat); the runtime reads them (kit.ts variantVisible)."""
    groups = {}
    for o in list(bpy.data.objects):
        if o.type != "MESH" or not o.data.materials:
            continue
        variant = variant_of(o.name)
        tag = VARIANT_TAG.search(o.name) if variant else None
        key = (o.parent.name if o.parent else "", variant + (f"_{tag.group(1)}" if tag else ""), o.data.materials[0].name)
        groups.setdefault(key, []).append(o)
    for (parent, variant, material), objs in groups.items():
        head = objs[0]
        if len(objs) > 1:
            with bpy.context.temp_override(active_object=head, selected_editable_objects=objs, selected_objects=objs):
                bpy.ops.object.join()
        if variant and parent != variant:
            head.name = f"{variant}_{parent}_{material}"
        else:
            head.name = f"{variant or parent or 'part'}_{material}"
        head.data.name = head.name


def tris(obj):
    if obj.type != "MESH":
        return 0
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def export(path):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
        export_extras=True,
        export_vertex_color="ACTIVE",  # only meshes that carry a colour attribute (the denim wash) get COLOR_0
    )


# ----------------------------------------------------------------------------------------------------------------
# avatar kit — polished chibi: head ≈ 40 % of height, ~1.0 unit tall

HEAD_C = Vector((0, 0, 0.74))
HR = (0.205, 0.19, 0.2)  # head radii
HIP_Z = 0.3
SHOULDER_Z = 0.53
ARM_LEN = 0.19
ARM_TILT = math.radians(9)
# shoulder half-width, chest depth, waist half-width, hip half-width
BODIES = {"slim": (0.112, 0.085, 0.092, 0.1), "regular": (0.128, 0.094, 0.106, 0.112), "broad": (0.152, 0.104, 0.128, 0.122), "curvy": (0.122, 0.098, 0.094, 0.134)}
# Clothes are fitted per group of bodies (tag `_B<a>-<b>`): the largest torso of the group, sleeves on the group's mean
# arm line (each arm stays inside its sleeve). Two groups keep avatar.glb lean; broad shoulders need their own.
FIT_GROUPS = (("slim", "curvy", "regular"), ("broad",))
FITS = {"-".join(g): (*(max(BODIES[b][i] for b in g) for i in range(4)), sum(BODIES[b][0] for b in g) / len(g)) for g in FIT_GROUPS}


def jaw(c):
    """Head shaping in unit space: narrower tapered chin, fuller soft chibi cheeks."""
    if c.z < 0:
        t = (-c.z) ** 1.55
        c.x *= 1 - 0.24 * t
        c.y *= 1 - 0.11 * t
    if c.y < 0 and -0.65 < c.z < 0.15:
        c.x *= 1 + 0.05 * math.cos((c.z + 0.22) * 3.8)
        c.y *= 1 + 0.025 * math.cos((c.z + 0.22) * 3.8)
    return c


def surf(x, z, out=0.0):
    """Point on the face surface at head-relative (x, z), pushed `out` along the view axis, plus tangent rotation."""
    u, w = x / HR[0], z / HR[2]
    kx, ky = (1 - 0.22 * (-w) ** 1.6, 1 - 0.1 * (-w) ** 1.6) if w < 0 else (1, 1)
    u /= kx
    y = -HR[1] * ky * math.sqrt(max(0.0, 1 - u * u - w * w))
    yaw = math.atan2(u, math.sqrt(max(0.05, 1 - u * u - w * w)))
    pitch = math.atan2(w, math.sqrt(max(0.05, 1 - u * u - w * w)))
    return Vector((x, y - out, HEAD_C.z + z)), (-pitch * 0.8, 0, yaw * 0.9)


def face_pt(x, z, out=0.0):
    return surf(x, z, out)[0]


def build_avatar():
    reset()
    SKIN = mat("skin", (0.85, 0.62, 0.45), rough=0.5, sheen=0.25)
    HAIR = mat("hair", (0.25, 0.16, 0.10), rough=0.36, sheen=0.35, double=True)
    TOP = mat("top", (0.36, 0.42, 1.0), rough=0.8, sheen=0.45)
    BOTTOM = mat("bottom", (0.17, 0.24, 0.44), rough=0.78, sheen=0.32)
    INK = mat("ink", (0.04, 0.035, 0.05), rough=0.3)
    WHITE = mat("white", (0.97, 0.97, 0.96), rough=0.3)
    SHINE = mat("shine", (1.0, 1.0, 1.0), rough=0.15, emit=2.4)
    IRIS = mat("iris", (0.16, 0.09, 0.05), rough=0.1, coat=0.9)
    MOUTH = mat("mouth", (0.33, 0.07, 0.09), rough=0.5)
    TONGUE = mat("tongue", (0.92, 0.42, 0.44), rough=0.5)
    RUBBER = mat("rubber", (0.16, 0.14, 0.13), rough=0.8)
    ACCENT = mat("accent", (1.0, 0.42, 0.42), rough=0.55, sheen=0.3)
    METAL = mat("metal", (0.78, 0.78, 0.82), rough=0.25, metal=1.0)
    GOLD = mat("gold", (1.0, 0.77, 0.3), rough=0.25, metal=1.0)
    LENS = mat("lens_dark", (0.05, 0.06, 0.09), rough=0.08, coat=1.0)

    # avatar-only tessellation (the shared helpers keep their defaults for the cars): at map size and in the editor
    # thin tubes read the same with a 4-sided section, and rings with a 4-sided one
    def ring(*a, minor=4, **k):
        return globals()["ring"](*a, minor=minor, **k)

    def tube(name, pts, r, material, parent=None, bev=None, res=3, **k):
        if bev is None:
            bev = 0 if r < 0.01 else 1
        return globals()["tube"](name, pts, r, material, parent, bev=bev, res=min(res, 2) if r < 0.01 else res, **k)

    root = empty("avatar")
    manifest = {k: [] for k in ("body", "hair", "face", "top", "bottom", "shoes", "hat", "glasses", "accessory")}
    head = empty("head", (0, 0, 0), root)

    # --- shared head: skull, ears, nose, neck
    ellip("head_skull", HR, HEAD_C, SKIN, head, seg=28, rings=16, deform=jaw)
    for side in (-1, 1):
        s = "L" if side < 0 else "R"
        # Sculpted cupped chibi ear: thicker helix rim around a gentle front concha hollow
        def ear_shape(c, sd=side):
            v = c.copy()
            if v.y < 0.25 and abs(v.z) < 0.7:
                hollow = max(0.0, 1.0 - (v.y + 0.15) ** 2 * 2.2 - (v.z / 0.68) ** 2)
                if v.x * sd > -0.2:
                    v.x -= sd * 0.34 * hollow
            if v.z < -0.3:
                v.x *= 0.85
            return v
        ellip(f"ear_{s}", (0.026, 0.036, 0.048), (side * 0.194, 0.014, HEAD_C.z - 0.018), SKIN, head, seg=14, rings=10, rot=(0.06, 0, side * 0.36), deform=ear_shape)
    p, r = surf(0, -0.044, -0.003)
    ellip("nose", (0.020, 0.019, 0.017), p, SKIN, head, seg=12, rings=8, rot=r,
          deform=lambda c: Vector((c.x * (0.72 if c.z > 0 else 1.0), c.y * (1.15 if c.z < 0.1 else 0.85), c.z)))
    lathe("neck", [(0.495, 0.062, 0.054), (0.525, 0.050, 0.046), (0.565, 0.043, 0.041), (0.61, 0.042, 0.041), (0.645, 0.049, 0.048)], SKIN, root, seg=16, caps=(False, False))

    # pivots for the walk cycle
    hipL, hipR = empty("legL", (-0.06, 0, HIP_Z), root), empty("legR", (0.06, 0, HIP_Z), root)
    shL, shR = empty("armL", (-0.13, 0, SHOULDER_Z), root), empty("armR", (0.13, 0, SHOULDER_Z), root)
    LEG_X = 0.06

    def arm_M(side, sw):
        return T((side * (sw * 0.95), 0, SHOULDER_Z)) @ R((0, -side * ARM_TILT, 0))

    def hand_pos(side, sw):
        return arm_M(side, sw) @ Vector((0, 0, -ARM_LEN - 0.03))

    def torso_prof(sw, d, ww, hw, t=0.0, z0=0.27, z1=0.6):
        prof = [(0.27, hw * 0.7 + t, d * 0.78 + t), (0.3, hw + t, d * 0.92 + t), (0.36, ww + t, d * 0.9 + t), (0.43, (ww + sw) / 2 + t, d + t),
                (0.49, sw + t, d * 1.03 + t), (0.53, sw * 0.95 + t, d * 0.97 + t), (0.565, sw * 0.68 + t, d * 0.74 + t), (0.59, 0.07 + t, 0.06 + t)]
        return [p for p in prof if z0 <= p[0] <= z1]

    def body_prof(sw, d, ww, hw):
        # Smooth organic torso contour staying strictly inside torso_prof so fitted clothes never clip
        return [
            (0.258, hw * 0.54, d * 0.60),
            (0.275, hw * 0.78, d * 0.80),
            (0.300, hw * 0.94, d * 0.90),
            (0.332, (hw * 0.94 + ww) * 0.5, d * 0.90),
            (0.365, ww * 0.98, d * 0.89),
            (0.415, (ww + sw) * 0.49, d * 0.96),
            (0.475, sw * 0.97, d * 1.00),
            (0.525, sw * 0.93, d * 0.95),
            (0.558, sw * 0.72, d * 0.78),
            (0.585, 0.068, 0.058),
            (0.600, 0.0, 0.0),
        ]

    # --- bodies: torso + arms + hands + legs (clothes layer over them)
    for name, (sw, d, ww, hw) in BODIES.items():
        manifest["body"].append(name)
        grp = empty(f"body_{name}", (0, 0, 0), root)
        lathe(f"body_{name}_torso", body_prof(sw, d, ww, hw), SKIN, grp, seg=24, caps=(True, False))
        for side, sp, hp in ((-1, shL, hipL), (1, shR, hipR)):
            s = "L" if side < 0 else "R"
            # Smooth deltoid cap + tapered forearm so the shoulder flows into the torso and fits inside sleeves
            arm_p = [(-ARM_LEN, 0.023), (-0.145, 0.025), (-0.095, 0.029), (-0.04, 0.034), (-0.005, 0.034), (0.015, 0.028), (0.026, 0.018), (0.032, 0.0)]
            lathe(f"body_{name}_arm{s}", arm_p, SKIN, sp, seg=14, M=arm_M(side, sw), caps=(True, False))
            h = hand_pos(side, sw)
            ellip(f"body_{name}_hand{s}", (0.029, 0.024, 0.039), h, SKIN, sp, seg=14, rings=8, rot=(0, -side * ARM_TILT, 0),
                  deform=lambda c: Vector((c.x * (0.82 if c.z > 0.35 else 1.0), c.y * (0.85 if c.z < -0.2 else 1.0) - 0.08 * max(0.0, -c.z), c.z)))
            ellip(f"body_{name}_thumb{s}", (0.012, 0.012, 0.019), h + Vector((-side * 0.013, -0.016, 0.009)), SKIN, sp, seg=8, rings=6, rot=(0.45, side * 0.35, 0))
            leg_p = [(0.04, 0.033), (0.085, 0.035), (0.135, 0.040), (0.185, 0.040), (0.245, 0.046), (0.295, 0.046), (0.318, 0.036), (0.332, 0.0)]
            lathe(f"body_{name}_leg{s}", leg_p, SKIN, hp, seg=14, M=T((side * LEG_X, 0, 0)), caps=(True, False))

    # --- faces
    EYE_X, EYE_Z = 0.074, -0.006

    def eye_open(pre, grp, side, big=1.0):
        x = side * EYE_X
        p, r = surf(x, EYE_Z, -0.004)
        ellip(f"{pre}_sclera", (0.038 * big, 0.013, 0.047 * big), p, WHITE, grp, seg=14, rings=8, rot=r)
        p, r = surf(x + side * 0.002, EYE_Z - 0.003, 0.002)
        ellip(f"{pre}_iris", (0.029 * big, 0.009, 0.036 * big), p, IRIS, grp, seg=14, rings=8, rot=r)
        p, r = surf(x + side * 0.002, EYE_Z - 0.004, 0.006)
        ellip(f"{pre}_pupil", (0.015 * big, 0.005, 0.019 * big), p, INK, grp, seg=10, rings=6, rot=r)
        ellip(f"{pre}_shine", (0.0098 * big,) * 3, face_pt(x - 0.01, EYE_Z + 0.014, 0.012), SHINE, grp, seg=6, rings=4)
        ellip(f"{pre}_shine2", (0.0048 * big,) * 3, face_pt(x + 0.011, EYE_Z - 0.017, 0.011), SHINE, grp, seg=6, rings=4)
        # upper lash line from inner corner to outer corner + clean outer wing flick
        pts, radii = [], []
        for k in range(7):
            a = math.radians(190 - k * 29) if side > 0 else math.radians(-10 + k * 29)
            pts.append(face_pt(x + 0.040 * big * math.cos(a), EYE_Z + 0.048 * big * math.sin(a) * (1.0 if math.sin(a) > 0 else 0.25), 0.003))
            radii.append(0.55 + 0.75 * (k / 6))
        pts.append(face_pt(x + side * 0.051 * big, EYE_Z + 0.022 * big, 0.0))
        radii.append(0.35)
        tube(f"{pre}_lash", pts, 0.0054, INK, grp, radii=radii)

    def eye_closed(pre, grp, side, style="happy"):
        x = side * EYE_X
        if style == "calm":
            # Serene downward-resting curved eyelid with gentle outer lash wing
            pts = [face_pt(x + side * (-0.032 + 0.068 * t), EYE_Z + 0.006 - 0.014 * math.sin(math.pi * t), 0.003) for t in (0.0, 0.25, 0.5, 0.75, 1.0)]
            pts.append(face_pt(x + side * 0.046, EYE_Z + 0.012, 0.001))
            tube(f"{pre}_closed", pts, 0.0052, INK, grp, radii=[0.45, 0.95, 1.15, 1.05, 0.85, 0.35])
        else:
            # Joyful upward arch (^), with crisp outer wing flick for wink/happy
            pts = [face_pt(x + side * (-0.032 + 0.068 * t), EYE_Z - 0.008 + 0.022 * math.sin(math.pi * t), 0.003) for t in (0.0, 0.25, 0.5, 0.75, 1.0)]
            pts.append(face_pt(x + side * 0.046, EYE_Z - 0.001, 0.001))
            tube(f"{pre}_closed", pts, 0.0058, INK, grp, radii=[0.5, 1.0, 1.15, 1.05, 0.85, 0.35])

    def brow(pre, grp, side, z=0.07, tilt=0.0, arch=0.008, dz=0.0):
        xs = (0.042, 0.074, 0.106)
        pts = [face_pt(side * x, z + dz + tilt * (x - 0.074) / 0.032 + (arch if x == 0.074 else 0), 0.004) for x in xs]
        tube(f"{pre}_brow{side}", pts, 0.0076, HAIR, grp, radii=[1.15, 1.0, 0.5])

    def mouth_line(pre, grp, pts2, r=0.0055, radii=None):
        rr = radii or ([0.45] + [1.0] * (len(pts2) - 2) + [0.45])
        tube(f"{pre}_mouth", [face_pt(x, z, 0.002) for x, z in pts2], r, INK, grp, radii=rr)

    def mouth_open(pre, grp, w=0.042, h=0.026, z=-0.092, teeth=True):
        # D-shaped cheerful mouth: flat-ish top lip edge + curved lower mouth + crisp dark rim
        p, r = surf(0, z, -0.004)
        ellip(f"{pre}_mouth", (w, 0.012, h), p, MOUTH, grp, seg=14, rings=8, rot=r,
              deform=lambda c: Vector((c.x, c.y, min(c.z, 0.32) if c.z > 0 else c.z)))
        p, r = surf(0, z - h * 0.52, 0.0)
        ellip(f"{pre}_tongue", (w * 0.56, 0.01, h * 0.4), p, TONGUE, grp, seg=12, rings=8, rot=r)
        if teeth:
            p, r = surf(0, z + h * 0.2, 0.001)
            ellip(f"{pre}_teeth", (w * 0.84, 0.008, h * 0.2), p, WHITE, grp, seg=12, rings=6, rot=r)
        # Clean upper lip outline arc for crisp readability at map sprite scale
        top_pts = [face_pt(-w * 0.95, z + h * 0.22, 0.003), face_pt(0, z + h * 0.34, 0.003), face_pt(w * 0.95, z + h * 0.22, 0.003)]
        tube(f"{pre}_lip", top_pts, 0.0038, INK, grp, radii=[0.5, 1.0, 0.5])

    faces = ["smile", "grin", "cool", "wink", "calm", "surprised"]
    for name in faces:
        manifest["face"].append(name)
        pre = f"face_{name}"
        grp = empty(pre, (0, 0, 0), head)
        for side in (-1, 1):
            s = f"{pre}_{'L' if side < 0 else 'R'}"
            if name == "calm":
                eye_closed(s, grp, side, style="calm")
            elif name == "wink" and side > 0:
                eye_closed(s, grp, side, style="wink")
            else:
                eye_open(s, grp, side, big=1.14 if name == "surprised" else 1.0)
            if name == "cool":
                # Sleek half-lidded upper hood covering the upper sclera + bold slanted brow-lash bar
                p, r = surf(side * EYE_X, EYE_Z + 0.029, 0.002)
                ellip(f"{s}_lid", (0.043, 0.011, 0.027), p, SKIN, grp, seg=12, rings=6, rot=r,
                      deform=lambda c: Vector((c.x, c.y * 0.72, max(-0.62, c.z))))
                lid_pts = [face_pt(side * EYE_X + dx, EYE_Z + 0.012 - side * dx * 0.14, 0.010) for dx in (-0.041, 0, 0.041)]
                tube(f"{s}_lidline", lid_pts, 0.006, INK, grp, radii=[0.65, 1.0, 0.65])
            brow_dz = (0.007 if side < 0 else -0.004) if name in ("wink", "cool") else 0.0
            brow(s, grp, side, z={"surprised": 0.094, "grin": 0.08, "cool": 0.068}.get(name, 0.072),
                 tilt={"cool": -0.016, "calm": 0.004}.get(name, 0.0), arch=0.013 if name == "surprised" else 0.007, dz=brow_dz)
        if name == "smile":
            mouth_line(pre, grp, [(-0.036, -0.080), (-0.018, -0.094), (0.0, -0.098), (0.018, -0.094), (0.036, -0.080)], r=0.0056)
        elif name == "grin":
            mouth_open(pre, grp, w=0.044, h=0.028, z=-0.091, teeth=True)
        elif name == "cool":
            mouth_line(pre, grp, [(-0.022, -0.094), (0.0, -0.095), (0.018, -0.090), (0.034, -0.079)], r=0.0056, radii=[0.4, 0.95, 1.05, 0.5])
        elif name == "wink":
            mouth_open(pre, grp, w=0.035, h=0.022, z=-0.091, teeth=False)
        elif name == "calm":
            mouth_line(pre, grp, [(-0.025, -0.088), (-0.012, -0.095), (0.0, -0.097), (0.012, -0.095), (0.025, -0.088)], r=0.0050)
        elif name == "surprised":
            p, r = surf(0, -0.096, -0.004)
            ellip(f"{pre}_mouth", (0.019, 0.012, 0.025), p, MOUTH, grp, seg=14, rings=8, rot=r)
            p, r = surf(0, -0.105, -0.001)
            ellip(f"{pre}_tongue", (0.010, 0.008, 0.009), p, TONGUE, grp, seg=10, rings=6, rot=r)

    # --- recolourable part materials (avatar config colour slots) and a few fixed ones for props
    SHOE = mat("shoe", (0.95, 0.95, 0.95), rough=0.5)
    SHOE2 = mat("shoe2", (0.12, 0.16, 0.22), rough=0.6)
    HAT = mat("hat", (1.0, 0.42, 0.42), rough=0.55, sheen=0.3)
    FRAME = mat("frame", (0.06, 0.05, 0.06), rough=0.35)
    EXTRA = mat("extra", (1.0, 0.42, 0.42), rough=0.55, sheen=0.3, double=True)
    HORN = mat("horn", (0.95, 0.9, 0.78), rough=0.5)
    TINT = mat("lens_tint", (0.36, 0.22, 0.08), rough=0.08, coat=1.0)
    PINK = mat("lens_pink", (0.95, 0.35, 0.58), rough=0.1, coat=1.0)
    RED3D = mat("lens_red3d", (0.92, 0.12, 0.12), rough=0.3)
    BLUE3D = mat("lens_blue3d", (0.1, 0.62, 0.95), rough=0.3)
    NEON = mat("lens_neon", (0.2, 0.95, 1.0), rough=0.2, emit=1.5)
    AMBER = mat("lens_amber", (0.98, 0.62, 0.12), rough=0.1, emit=0.3)
    MIRROR = mat("lens_mirror", (0.98, 0.5, 0.16), rough=0.1, metal=0.6)
    # clear lenses for open frames (rendered see-through; the lens colour tints them softly)
    CLEAR = mat("lens_clear", (0.86, 0.93, 1.0), rough=0.05, coat=1.0)

    def sub(slot, m):
        """Copy of a fixed trim material owned by one slot (`<slot>2_<name>`): the slot's optional trim colour
        repaints it; unset, it keeps the built-in colour."""
        name = f"{slot}_{m.name}"
        if name not in MATS:
            c = m.copy()
            c.name = name
            MATS[name] = c
        return MATS[name]

    HAIR2A = sub("hair2", ACCENT)
    TOP2W, TOP2I = sub("top2", WHITE), sub("top2", INK)
    BOT2W, BOT2I = sub("bottom2", WHITE), sub("bottom2", INK)
    HAT2W, HAT2I, HAT2A, HAT2H = sub("hat2", WHITE), sub("hat2", INK), sub("hat2", ACCENT), sub("hat2", HORN)
    EXT2I, EXT2G = sub("extra2", INK), sub("extra2", GOLD)

    def align(d):
        """Rotation taking local +Z onto direction d."""
        return Vector((0, 0, 1)).rotation_difference(Vector(d).normalized()).to_matrix().to_4x4()

    def dens(prof):
        """Insert a midpoint ring between every pair (finer cuts for armholes)."""
        out = []
        for a, b in zip(prof, prof[1:]):
            out += [a, tuple((x + y) / 2 for x, y in zip(a, b))]
        return out + [prof[-1]]

    def prof_at(prof, z):
        for a, b in zip(prof, prof[1:]):
            if a[0] <= z <= b[0]:
                k = (z - a[0]) / (b[0] - a[0])
                return (z, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k)
        return (z, prof[-1][1], prof[-1][2])

    # --- hair: sculpted hairline caps + tapered strand ribbons + organic curl/braid clusters
    HC = HEAD_C + Vector((0, 0.008, 0.012))

    def hair_smooth(e0, e1, x):
        k = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
        return k * k * (3 - 2 * k)

    def hair_cap(name, grp, scale=1.05, front=0.44, side=-0.2, back=-0.55, puff=0.05, drop=0.0, flare=0.0,
                 part_x=None, part_depth=0.07, hairline_dip=0.06, sideburn=0.14, ear_arch=0.08,
                 lump=0.0, vol=0.0, seg=24, rings=14):
        """Sculpted hair cap with natural hairline (temple corners, sideburns, ear arch) and optional part groove."""
        def level(c):
            lv = side + (front - side) * max(0.0, -c.y) ** 1.3 + (back - side) * max(0.0, c.y) ** 1.2
            if c.y < 0.08 and hairline_dip:
                # Subtle forehead dip + temple corner definition
                lv -= hairline_dip * max(0.0, -c.y) * math.exp(-((abs(c.x) - 0.55) ** 2) / 0.08)
            if sideburn and -0.32 < c.y < 0.08 and abs(c.x) > 0.65:
                lv -= sideburn * hair_smooth(0.65, 0.88, abs(c.x)) * (1.0 - abs(c.y + 0.12) / 0.22)
            if ear_arch and 0.05 <= c.y < 0.36 and abs(c.x) > 0.68:
                lv += ear_arch * math.sin(math.pi * (c.y - 0.05) / 0.31) * hair_smooth(0.68, 0.88, abs(c.x))
            return max(-0.96, min(0.85, lv))

        def keep(c):
            return c.z > level(c) - 0.32

        def deform(c):
            lv = level(c)
            if c.z < lv:
                h = Vector((c.x, c.y, 0))
                h = h.normalized() if h.length > 1e-6 else Vector((0, 1, 0))
                c = Vector((h.x * math.sqrt(max(0.0, 1 - lv * lv)), h.y * math.sqrt(max(0.0, 1 - lv * lv)), lv))
            k = scale * (1 + puff * max(0.0, c.z) ** 1.8)
            if vol:
                k *= 1 + vol * min(1.0, max(0.0, (c.z - lv) / 0.45)) ** 0.65
            if lump:
                ang = math.atan2(c.y, c.x)
                k *= 1 + lump * (0.65 * math.sin(7 * ang + 3.2 * c.z) * math.sin(5.5 * c.z + 0.8) + 0.35 * math.cos(11 * ang - 4 * c.z))
            if part_x is not None and c.z > 0.05 and c.y < 0.45:
                # Crisp parting V-groove along x = part_x
                d_part = abs(c.x - part_x)
                k *= 1 - part_depth * math.exp(-(d_part * d_part) / 0.005) * hair_smooth(0.05, 0.45, c.z) * hair_smooth(0.45, -0.2, c.y)
            v = Vector((c.x * k, c.y * k, c.z * k))
            if c.z < 0:
                v.x *= 1 + flare * (-c.z)
                v.y *= 1 + flare * 0.6 * (-c.z)
                v.z -= drop * (-c.z) ** 1.2 * min(1.0, max(0.0, (c.y + 0.35) / 0.6))
            return v
        return ellip(name, HR, HC, HAIR, grp, seg=seg, rings=rings, keep=keep, deform=deform)

    def shell(name, grp, scale=1.07, front=0.42, side=-0.2, back=-0.55, puff=0.06, drop=0.0, flare=0.0, part=0.0, lump=0.0, vol=0.0, seg=24, rings=14):
        return hair_cap(name, grp, scale=scale, front=front, side=side, back=back, puff=puff, drop=drop, flare=flare,
                        part_x=0.25 if part else None, part_depth=part, lump=lump, vol=vol, seg=seg, rings=rings)

    def hair_catmull(pts, sub=2):
        if len(pts) < 2 or sub <= 1:
            return [Vector(p) for p in pts]
        p = [Vector(pts[0])] + [Vector(v) for v in pts] + [Vector(pts[-1])]
        out = []
        for i in range(1, len(p) - 2):
            for s in range(sub):
                t = s / sub
                t2, t3 = t * t, t * t * t
                q = 0.5 * ((2 * p[i]) + (-p[i - 1] + p[i + 1]) * t +
                           (2 * p[i - 1] - 5 * p[i] + 4 * p[i + 1] - p[i + 2]) * t2 +
                           (-p[i - 1] + 3 * p[i] - 3 * p[i + 1] + p[i + 2]) * t3)
                out.append(q)
        out.append(Vector(pts[-1]))
        return out

    def hair_strand(name, grp, pts, w=0.032, t=0.015, w_prof=None, t_prof=None, sub=2, sect=6, ridge=0.35, up=None, material=HAIR):
        """Sculpted tapered hair ribbon/clump with crowned almond/diamond cross-section."""
        curve = hair_catmull(pts, sub=sub)
        n = len(curve)
        bm = bmesh.new()
        rings = []
        prev_n = None
        for i, p in enumerate(curve):
            f = i / (n - 1)
            if i == 0:
                tang = (curve[1] - curve[0])
            elif i == n - 1:
                tang = (curve[-1] - curve[-2])
            else:
                tang = (curve[i + 1] - curve[i - 1])
            tang = tang.normalized() if tang.length > 1e-6 else Vector((0, 0, -1))
            nrm = (Vector(up) if up is not None else (p - HC))
            nrm = nrm - tang * nrm.dot(tang)
            if nrm.length < 1e-5:
                nrm = prev_n if prev_n is not None else tang.orthogonal()
                nrm = (nrm - tang * nrm.dot(tang))
            nrm.normalize()
            if prev_n is not None and nrm.dot(prev_n) < 0:
                nrm = -nrm
            prev_n = nrm
            side_v = tang.cross(nrm).normalized()
            wi = w * (w_prof[min(len(w_prof) - 1, int(f * (len(w_prof) - 1) + 0.5))] if w_prof else (1.0 - 0.85 * f * f))
            ti = t * (t_prof[min(len(t_prof) - 1, int(f * (len(t_prof) - 1) + 0.5))] if t_prof else (1.0 - 0.8 * f * f))
            # For end cap points, collapse cleanly to a crisp tip
            if i == n - 1 and (w_prof is None or w_prof[-1] <= 0.15):
                rings.append([bm.verts.new(p)] * sect)
                continue
            if sect == 4:
                offs = [(wi, 0), (0, ti), (-wi, 0), (0, -ti * 0.45)]
            else:
                offs = [(wi, 0), (0.48 * wi, ti * (0.68 + 0.32 * ridge)), (0, ti),
                        (-0.48 * wi, ti * (0.68 + 0.32 * ridge)), (-wi, 0), (0, -ti * 0.48)]
            rings.append([bm.verts.new(p + side_v * ox + nrm * oz) for ox, oz in offs])
        for r0, r1 in zip(rings, rings[1:]):
            for k in range(sect):
                k2 = (k + 1) % sect
                quad = [r0[k], r0[k2], r1[k2], r1[k]]
                vs = [v for j, v in enumerate(quad) if v not in quad[:j]]
                if len(vs) >= 3:
                    bm.faces.new(vs)
        # Cap start (and end if blunt)
        for idx, flip in ((0, True), (-1, False)):
            rr = rings[idx]
            if rr[0] is not rr[1]:
                c = bm.verts.new(sum((v.co for v in rr), Vector()) / sect)
                for k in range(sect):
                    k2 = (k + 1) % sect
                    bm.faces.new((c, rr[k2], rr[k]) if flip else (c, rr[k], rr[k2]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return from_bm(name, bm, material, grp)

    def lock(name, grp, pts, r=0.03, radii=(1.0, 0.85, 0.25), res=2, bev=1):
        # Convert legacy lock() calls into sleek sculpted hair ribbons when radii tapers cleanly
        w_prof = list(radii) if len(radii) == len(pts) else [1.0 - 0.8 * i / (len(pts) - 1) for i in range(len(pts))]
        return hair_strand(name, grp, [HC + Vector(p) for p in pts], w=r * 1.15, t=r * 0.65, w_prof=w_prof, t_prof=w_prof, sub=2, sect=6)

    def hair_puff(name, grp, pos, rad, rot=(0, 0, 0), amp=0.14, freq=5, seg=10, rings=7):
        def deform(c):
            ang = math.atan2(c.y, c.x)
            k = 1.0 + amp * math.sin(freq * ang + 2.4 * c.z) * math.cos((freq - 1) * c.z + 0.7)
            return Vector((c.x * k, c.y * k, c.z * k))
        return ellip(name, rad, pos, HAIR, grp, seg=seg, rings=rings, rot=rot, deform=deform)

    def hair_braid(name, grp, pts, r=0.028, segs=9):
        """Chunky interlocking woven plait along pts."""
        curve = hair_catmull(pts, sub=2)
        for k in range(segs):
            f = k / max(1, segs - 1)
            idx = min(len(curve) - 1, int(f * (len(curve) - 1)))
            p = curve[idx]
            tang = (curve[min(len(curve) - 1, idx + 1)] - curve[max(0, idx - 1)]).normalized()
            sc = 1.0 - 0.34 * f
            for side in (-1, 1):
                offset = Vector((side * r * 0.36 * sc, 0, -k * 0.001))
                rot_m = align(tang + Vector((side * 0.62, 0.18 * (-1) ** k, 0)))
                bm = bmesh.new()
                bmesh.ops.create_uvsphere(bm, u_segments=7, v_segments=5, radius=1.0)
                xform(bm, T(p + offset) @ rot_m @ S((r * 0.68 * sc, r * 0.62 * sc, r * 1.25 * sc)))
                from_bm(f"{name}_{k}_{side}", bm, HAIR, grp)

    def on(az, el, s=1.06):
        """Point on the (hair-centred) head at azimuth `az` from the front and elevation `el`, and its direction."""
        d = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
        return HC + Vector((d.x * HR[0] * s, d.y * HR[1] * s, d.z * HR[2] * s)), d

    def ridge(name, grp, az, els, s=1.06, r=0.007):
        tube(name, [on(az, math.radians(e), s)[0] for e in els], r, HAIR, grp, res=2, bev=1)

    def tie(name, grp, at, axis, r=0.032):
        ring(name, r, 0.011, (0, 0, 0), HAIR2A, grp, n=12, minor=5)
        o = bpy.data.objects[name]
        o.data.transform(T(at) @ align(axis))

    def hair_curtain(pre, grp, azs, z_top, z_bot, spread=1.14, w=0.062, t=0.020, wave_amp=0.0, wave_freq=2.5, flare_out=0.03, sub=2):
        """Layered back/side hair curtain of overlapping sculpted strand ribbons."""
        for i, az in enumerate(azs):
            p0, d0 = on(az, math.radians(15), 1.03)
            p_top = Vector((p0.x, p0.y, HC.z + z_top))
            r_mid = Vector((d0.x * HR[0] * spread, d0.y * HR[1] * spread, 0))
            pts = []
            steps = 5
            for s_i in range(steps):
                u = s_i / (steps - 1)
                z = HC.z + z_top + (z_bot - z_top) * u
                out_k = 1.0 + flare_out * math.sin(u * math.pi * 0.85) + (wave_amp * math.sin(u * math.pi * wave_freq + i * 0.9) if wave_amp else 0.0)
                x = r_mid.x * out_k + (0.012 * wave_amp * math.cos(u * math.pi * wave_freq) if wave_amp else 0.0)
                y = r_mid.y * out_k
                if s_i == 0:
                    x, y = p_top.x, p_top.y
                pts.append(Vector((x, y, z)))
            hair_strand(f"{pre}_curt{i}", grp, pts, w=w * (0.94 + 0.14 * (i % 2)), t=t,
                        w_prof=[0.75, 1.08, 1.02, 0.9, 0.24], t_prof=[0.8, 1.0, 0.95, 0.8, 0.25], sub=sub, sect=6, up=Vector((d0.x, d0.y, 0.15)))

    hairs = ["none", "buzz", "short", "curly", "bob", "long", "bun", "mohawk", "afro", "ponytail",
             "fade", "wavy", "pigtails", "braids", "slicked", "quiff", "mullet", "spiky", "sidePart", "pixie",
             "dreads", "bowl", "spaceBuns", "undercut", "topKnot", "cornrows"]
    for name in hairs:
        manifest["hair"].append(name)
        pre = f"hair_{name}"
        grp = empty(pre, (0, 0, 0), head)
        if name == "buzz":
            hair_cap(f"{pre}_shell", grp, scale=1.022, front=0.48, side=-0.16, back=-0.52, puff=0.01, hairline_dip=0.07, sideburn=0.18, ear_arch=0.10)
        elif name == "short":
            hair_cap(f"{pre}_shell", grp, scale=1.028, front=0.45, side=-0.18, back=-0.56, puff=0.01, hairline_dip=0.06, sideburn=0.18, ear_arch=0.09)
            hair_cap(f"{pre}_crown", grp, scale=1.062, front=0.44, side=0.02, back=-0.35, puff=0.08, part_x=0.30, part_depth=0.08, lump=0.025, seg=22, rings=12)
            # Asymmetric tousled swept bangs + crown tufts
            bang_specs = [
                (-0.10, -0.02, 0.032, 0.06), (-0.04, 0.04, 0.036, 0.04), (0.02, 0.09, 0.038, 0.04),
                (0.08, 0.13, 0.034, 0.06), (-0.14, -0.10, 0.028, 0.08),
            ]
            for i, (x0, x1, w_, drop_z) in enumerate(bang_specs):
                hair_strand(f"{pre}_fringe{i}", grp, [
                    HC + Vector((x0 * 0.6, -0.06, 0.19)),
                    HC + Vector(((x0 + x1) * 0.5, -0.16, 0.155)),
                    HC + Vector((x1, -0.195, 0.125 - drop_z * 0.5)),
                    HC + Vector((x1 + 0.018, -0.185, 0.095 - drop_z)),
                ], w=w_, t=0.014, w_prof=[0.6, 1.0, 0.8, 0.1], sub=2, sect=6)
            for side in (-1, 1):
                hair_strand(f"{pre}_side{side}", grp, [
                    HC + Vector((side * 0.175, -0.04, 0.07)),
                    HC + Vector((side * 0.20, -0.055, -0.01)),
                    HC + Vector((side * 0.185, -0.075, -0.075)),
                ], w=0.024, t=0.011, w_prof=[0.8, 1.0, 0.15], sub=2, sect=6)
        elif name == "curly":
            hair_cap(f"{pre}_shell", grp, scale=1.028, front=0.44, side=-0.22, back=-0.56, puff=0.01, ear_arch=0.07, seg=18, rings=10)
            hair_cap(f"{pre}_top", grp, scale=1.048, front=0.40, side=-0.08, back=-0.44, puff=0.06, lump=0.04, vol=0.06, seg=16, rings=8)
            # Plump overlapping organic curl puffs forming a dense curly mop
            curl_pts = [
                (0, 44, 0.058), (-34, 40, 0.056), (34, 40, 0.056), (-68, 30, 0.054), (68, 30, 0.054),
                (-22, 68, 0.062), (22, 68, 0.062), (-62, 58, 0.058), (62, 58, 0.058), (0, 88, 0.064),
                (-102, 34, 0.056), (102, 34, 0.056), (-138, 24, 0.054), (138, 24, 0.054), (180, 28, 0.058),
                (-142, 58, 0.058), (142, 58, 0.058), (180, 62, 0.060),
            ]
            for k, (az, el, rad) in enumerate(curl_pts):
                p, _ = on(math.radians(az), math.radians(el), 1.075)
                hair_puff(f"{pre}_curl{k}", grp, p, (rad * 1.15, rad * 1.1, rad * 0.94), rot=(el * 0.015, 0, az * 0.015), amp=0.18, freq=5, seg=8, rings=5)
            for i, x in enumerate((-0.09, -0.025, 0.045, 0.11)):
                hair_strand(f"{pre}_ringlet{i}", grp, [
                    HC + Vector((x * 0.65, -0.115, 0.175)),
                    HC + Vector((x - 0.014, -0.20, 0.13)),
                    HC + Vector((x + 0.012, -0.21, 0.085)),
                    HC + Vector((x - 0.006, -0.192, 0.06)),
                ], w=0.030, t=0.017, w_prof=[0.7, 1.0, 0.85, 0.15], sub=2, sect=6)
        elif name == "bob":
            hair_cap(f"{pre}_shell", grp, scale=1.026, front=0.45, side=-0.35, back=-0.62, puff=0.01, seg=22, rings=12)
            hair_curtain(pre, grp, [math.radians(a) for a in (-165, -142, -118, -92, 92, 118, 142, 165)],
                         z_top=0.03, z_bot=-0.155, spread=1.08, w=0.068, t=0.022, flare_out=-0.04, sub=2)
            hair_cap(f"{pre}_top", grp, scale=1.08, front=0.34, side=-0.1, back=-0.5, puff=0.09, part_x=0.0, part_depth=0.085, seg=22, rings=12)
            for side in (-1, 1):
                hair_strand(f"{pre}_wing{side}", grp, [
                    HC + Vector((side * 0.04, -0.09, 0.195)),
                    HC + Vector((side * 0.165, -0.135, 0.11)),
                    HC + Vector((side * 0.215, -0.08, -0.03)),
                    HC + Vector((side * 0.17, -0.075, -0.155)),
                ], w=0.054, t=0.022, w_prof=[0.6, 1.0, 0.95, 0.22], sub=2, sect=6)
                for j, (sx, drop_z) in enumerate(((0.035, 0.08), (0.095, 0.04))):
                    hair_strand(f"{pre}_fringe{side}_{j}", grp, [
                        HC + Vector((side * 0.01, -0.105, 0.188)),
                        HC + Vector((side * sx, -0.19, 0.14)),
                        HC + Vector((side * (sx + 0.035), -0.20, 0.105 - drop_z * 0.5)),
                        HC + Vector((side * (sx + 0.05), -0.182, 0.065 - drop_z)),
                    ], w=0.035, t=0.015, w_prof=[0.5, 1.0, 0.85, 0.12], sub=2, sect=6)
        elif name == "long":
            hair_cap(f"{pre}_shell", grp, scale=1.026, front=0.45, side=-0.35, back=-0.65, puff=0.01, seg=22, rings=12)
            hair_curtain(pre, grp, [math.radians(a) for a in (-172, -150, -128, -106, 106, 128, 150, 172)],
                         z_top=0.03, z_bot=-0.39, spread=1.12, w=0.068, t=0.022, flare_out=0.05, sub=2)
            for side in (-1, 1):
                for j, (dx, dz_off) in enumerate(((0.0, 0.0), (0.024, 0.04))):
                    hair_strand(f"{pre}_front{side}_{j}", grp, [
                        HC + Vector((side * (0.165 + dx), -0.07 + dx * 0.5, 0.03)),
                        HC + Vector((side * (0.202 + dx), -0.06 + dx * 0.5, -0.10)),
                        HC + Vector((side * (0.19 + dx * 0.8), -0.075 + dx * 0.4, -0.24)),
                        HC + Vector((side * (0.16 + dx * 0.6), -0.085, -0.35 + dz_off)),
                    ], w=0.040, t=0.017, w_prof=[0.8, 1.0, 0.85, 0.22], sub=2, sect=6)
            hair_cap(f"{pre}_top", grp, scale=1.078, front=0.38, side=-0.05, back=-0.45, puff=0.08, part_x=0.0, part_depth=0.085, seg=22, rings=12)
            for side in (-1, 1):
                for j, (sx, drop_z) in enumerate(((0.03, 0.08), (0.095, 0.03))):
                    hair_strand(f"{pre}_fringe{side}_{j}", grp, [
                        HC + Vector((side * 0.01, -0.105, 0.192)),
                        HC + Vector((side * sx, -0.19, 0.145)),
                        HC + Vector((side * (sx + 0.04), -0.20, 0.105 - drop_z * 0.4)),
                        HC + Vector((side * (sx + 0.065), -0.178, 0.065 - drop_z)),
                    ], w=0.037, t=0.016, w_prof=[0.5, 1.0, 0.85, 0.12], sub=2, sect=6)
        elif name == "bun":
            hair_cap(f"{pre}_shell", grp, scale=1.028, front=0.48, side=-0.15, back=-0.54, puff=0.02, ear_arch=0.08, hairline_dip=0.06)
            for k in (-2, -1, 0, 1, 2):
                hair_strand(f"{pre}_pull{k}", grp, [
                    on(k * 0.34, math.radians(34), 1.05)[0],
                    on(k * 0.2, math.radians(68), 1.065)[0],
                    HC + Vector((k * 0.015, 0.068, 0.195)),
                ], w=0.024, t=0.010, w_prof=[0.55, 1.0, 0.6], sub=2, sect=6)
            for side in (-1, 1):
                hair_strand(f"{pre}_wisp{side}", grp, [
                    HC + Vector((side * 0.14, -0.15, 0.085)),
                    HC + Vector((side * 0.195, -0.12, 0.0)),
                    HC + Vector((side * 0.165, -0.12, -0.07)),
                ], w=0.019, t=0.009, w_prof=[0.6, 1.0, 0.1], sub=2, sect=6)
            # Chunky swirled chignon bun volume + tie
            ellip(f"{pre}_knot", (0.076, 0.076, 0.068), HC + Vector((0, 0.075, 0.215)), HAIR, grp, seg=14, rings=10,
                  deform=lambda c: c * (1 + 0.11 * math.sin(5 * math.atan2(c.y, c.x) + 4.5 * c.z)))
            ring(f"{pre}_tie", 0.056, 0.012, HC + Vector((0, 0.065, 0.162)), HAIR2A, grp, rot=(math.radians(-22), 0, 0), n=14, minor=5)
        elif name == "mohawk":
            hair_cap(f"{pre}_shell", grp, scale=1.018, front=0.52, side=-0.16, back=-0.52, puff=0.0, hairline_dip=0.08, sideburn=0.18, ear_arch=0.10)
            # Bold sculpted swept-back crest from forehead (el=26°) over top (90°) down nape (150°)
            for j in range(7):
                t_ = j / 6
                el = math.radians(26 + t_ * 124)
                p_base, d_out = on(0.0, el, 0.98)
                h_fin = 0.145 - 0.045 * abs(t_ - 0.35)
                sweep = Vector((0, 0.035 + 0.025 * t_, 0.025 - 0.03 * t_))
                mid = p_base + d_out * (h_fin * 0.55) + sweep * 0.45
                tip = p_base + d_out * h_fin + sweep
                hair_strand(f"{pre}_spike{j}", grp, [p_base, mid, tip],
                            w=0.042 - 0.009 * t_, t=0.025, w_prof=[0.95, 0.80, 0.08], t_prof=[0.95, 0.72, 0.12],
                            sub=2, sect=4, up=Vector((1, 0, 0)))
        elif name == "afro":
            hair_cap(f"{pre}_shell", grp, scale=1.022, front=0.42, side=-0.25, back=-0.58, puff=0.0, seg=18, rings=10)
            # Cohesive multi-lobed organic afro volume with soft nestled curl billows (no pimply warts)
            hair_cap(f"{pre}_cloud", grp, scale=1.06, front=0.34, side=-0.28, back=-0.62, puff=0.06, lump=0.11, vol=0.44, seg=26, rings=16)
            afro_lobes = [
                (0, 46), (-48, 38), (48, 38), (-96, 28), (96, 28), (-145, 25), (145, 25),
                (-38, 74), (38, 74), (180, 60),
            ]
            for k, (az, el) in enumerate(afro_lobes):
                p, _ = on(math.radians(az), math.radians(el), 1.24)
                hair_puff(f"{pre}_lobe{k}", grp, p, (0.095, 0.092, 0.088), rot=(el * 0.02, 0, az * 0.02), amp=0.12, freq=4, seg=9, rings=6)
        elif name == "ponytail":
            hair_cap(f"{pre}_shell", grp, scale=1.026, front=0.46, side=-0.16, back=-0.56, puff=0.015, part_x=0.0, part_depth=0.05, ear_arch=0.08)
            for k in (-2, -1, 1, 2):
                hair_strand(f"{pre}_pull{k}", grp, [
                    on(k * 0.35, math.radians(34), 1.045)[0],
                    on(k * 0.24, math.radians(56), 1.058)[0],
                    HC + Vector((k * 0.014, 0.195, 0.07)),
                ], w=0.024, t=0.010, w_prof=[0.55, 1.0, 0.55], sub=2, sect=6)
            for side in (-1, 1):
                hair_strand(f"{pre}_wisp{side}", grp, [
                    HC + Vector((side * 0.115, -0.155, 0.10)),
                    HC + Vector((side * 0.19, -0.12, 0.01)),
                    HC + Vector((side * 0.165, -0.115, -0.065)),
                ], w=0.021, t=0.010, w_prof=[0.55, 1.0, 0.12], sub=2, sect=6)
            ring(f"{pre}_tie", 0.044, 0.013, HC + Vector((0, 0.205, 0.06)), HAIR2A, grp, rot=(math.radians(72), 0, 0), n=14, minor=5)
            for k, (dx, spread_x, z_end, w_) in enumerate(((0.0, 0.0, -0.27, 0.062), (-0.015, -0.048, -0.22, 0.045), (0.015, 0.048, -0.22, 0.045))):
                hair_strand(f"{pre}_tail{k}", grp, [
                    HC + Vector((dx * 0.4, 0.20, 0.06)),
                    HC + Vector((dx + spread_x * 0.5, 0.285, 0.03)),
                    HC + Vector((dx + spread_x, 0.305, -0.10)),
                    HC + Vector((dx + spread_x * 0.85, 0.26, z_end)),
                ], w=w_, t=0.023, w_prof=[0.55, 1.05, 0.9, 0.15], sub=2, sect=6, up=Vector((spread_x * 4, 1.0, 0.2)))
        elif name == "fade":
            # Crisp tapered buzz sides/nape + unified sculpted cropped flat-top with sharp lineup
            hair_cap(f"{pre}_shell", grp, scale=1.018, front=0.49, side=-0.12, back=-0.46, puff=0.0, hairline_dip=0.08, sideburn=0.18, ear_arch=0.10)
            hair_cap(f"{pre}_top", grp, scale=1.055, front=0.46, side=0.34, back=0.14, puff=0.14, lump=0.03, vol=0.12, seg=22, rings=10)
            for k, x in enumerate((-0.07, -0.025, 0.025, 0.07)):
                hair_strand(f"{pre}_crop{k}", grp, [
                    HC + Vector((x, -0.06, 0.22)),
                    HC + Vector((x * 1.05, -0.155, 0.185)),
                    HC + Vector((x * 1.08, -0.185, 0.135)),
                ], w=0.036, t=0.016, w_prof=[0.7, 1.0, 0.45], sub=2, sect=6)
        elif name == "wavy":
            hair_cap(f"{pre}_shell", grp, scale=1.026, front=0.44, side=-0.35, back=-0.62, puff=0.01, seg=22, rings=12)
            hair_curtain(pre, grp, [math.radians(a) for a in (-170, -146, -122, -94, 94, 122, 146, 170)],
                         z_top=0.03, z_bot=-0.33, spread=1.14, w=0.068, t=0.022, wave_amp=0.14, wave_freq=2.6, flare_out=0.07, sub=3)
            hair_cap(f"{pre}_top", grp, scale=1.08, front=0.36, side=-0.05, back=-0.45, puff=0.08, part_x=0.18, part_depth=0.08, lump=0.03, seg=22, rings=12)
            for side in (-1, 1):
                hair_strand(f"{pre}_wave{side}", grp, [
                    HC + Vector((side * 0.165, -0.08, 0.05)),
                    HC + Vector((side * 0.225, -0.075, -0.04)),
                    HC + Vector((side * 0.185, -0.085, -0.14)),
                    HC + Vector((side * 0.22, -0.075, -0.23)),
                    HC + Vector((side * 0.18, -0.085, -0.31)),
                ], w=0.044, t=0.018, w_prof=[0.75, 1.05, 0.95, 0.8, 0.18], sub=2, sect=6)
                hair_strand(f"{pre}_fringe{side}", grp, [
                    HC + Vector((0.035, -0.095, 0.192)),
                    HC + Vector((side * 0.09, -0.185, 0.145)),
                    HC + Vector((side * 0.162, -0.18, 0.085)),
                    HC + Vector((side * 0.19, -0.135, 0.015)),
                ], w=0.038, t=0.016, w_prof=[0.5, 1.0, 0.9, 0.15], sub=2, sect=6)
        elif name == "pigtails":
            hair_cap(f"{pre}_shell", grp, scale=1.03, front=0.44, side=-0.18, back=-0.56, puff=0.02, part_x=0.0, part_depth=0.08)
            for side in (-1, 1):
                tie_pos = HC + Vector((side * 0.205, 0.04, 0.035))
                tie(f"{pre}_tie{side}", grp, tie_pos, (side, 0.15, 0.35), r=0.032)
                for j, (dy, dz, w_) in enumerate(((0.0, 0.0, 0.046), (0.028, -0.015, 0.036))):
                    hair_strand(f"{pre}_tail{side}_{j}", grp, [
                        tie_pos,
                        HC + Vector((side * 0.275, 0.06 + dy, -0.03 + dz)),
                        HC + Vector((side * 0.30, 0.06 + dy * 1.2, -0.15 + dz)),
                        HC + Vector((side * 0.265, 0.04 + dy, -0.27 + dz)),
                    ], w=w_, t=0.020, w_prof=[0.55, 1.05, 0.85, 0.15], sub=2, sect=6, up=Vector((side, 0.15, 0.1)))
                for j, (sx, drop_z) in enumerate(((0.03, 0.07), (0.09, 0.03))):
                    hair_strand(f"{pre}_fringe{side}_{j}", grp, [
                        HC + Vector((side * 0.01, -0.105, 0.188)),
                        HC + Vector((side * sx, -0.19, 0.14)),
                        HC + Vector((side * (sx + 0.04), -0.20, 0.105 - drop_z * 0.4)),
                        HC + Vector((side * (sx + 0.055), -0.178, 0.07 - drop_z)),
                    ], w=0.033, t=0.014, w_prof=[0.5, 1.0, 0.85, 0.12], sub=2, sect=6)
        elif name == "braids":
            hair_cap(f"{pre}_shell", grp, scale=1.03, front=0.44, side=-0.22, back=-0.58, puff=0.02, part_x=0.0, part_depth=0.085)
            for side in (-1, 1):
                hair_strand(f"{pre}_crown{side}", grp, [
                    HC + Vector((side * 0.015, -0.105, 0.19)),
                    HC + Vector((side * 0.12, -0.15, 0.12)),
                    HC + Vector((side * 0.195, -0.05, 0.01)),
                ], w=0.035, t=0.016, w_prof=[0.6, 1.0, 0.8], sub=2, sect=6)
                bpts = [
                    HC + Vector((side * 0.185, -0.03, -0.01)),
                    HC + Vector((side * 0.175, -0.06, -0.12)),
                    HC + Vector((side * 0.155, -0.085, -0.24)),
                    HC + Vector((side * 0.135, -0.095, -0.35)),
                ]
                hair_braid(f"{pre}_plait{side}", grp, bpts, r=0.027, segs=9)
                tie(f"{pre}_tie{side}", grp, HC + Vector((side * 0.135, -0.095, -0.355)), (0, 0, 1), r=0.022)
                hair_strand(f"{pre}_tip{side}", grp, [
                    HC + Vector((side * 0.135, -0.095, -0.355)),
                    HC + Vector((side * 0.13, -0.10, -0.415)),
                ], w=0.024, t=0.015, w_prof=[0.9, 0.1], sub=1, sect=6)
        elif name == "slicked":
            hair_cap(f"{pre}_shell", grp, scale=1.028, front=0.48, side=-0.16, back=-0.58, puff=0.02, hairline_dip=0.06, sideburn=0.18, ear_arch=0.09)
            for k in range(-2, 3):
                az = k * 0.24
                p0, _ = on(az, math.radians(24), 1.035)
                p1, _ = on(az * 0.9, math.radians(48), 1.14)
                p2, _ = on(az * 0.8, math.radians(92), 1.09)
                p3, _ = on(az * 0.75, math.radians(140), 1.055)
                hair_strand(f"{pre}_comb{k}", grp, [p0, p1, p2, p3], w=0.042, t=0.018, w_prof=[0.75, 1.08, 0.95, 0.65], sub=2, sect=6)
        elif name == "quiff":
            hair_cap(f"{pre}_shell", grp, scale=1.022, front=0.49, side=-0.14, back=-0.54, puff=0.0, hairline_dip=0.07, sideburn=0.18, ear_arch=0.10)
            # Unified sculpted asymmetric pompadour/quiff wave sweeping up & back
            hair_strand(f"{pre}_quiffMain", grp, [
                HC + Vector((0.0, -0.17, 0.105)),
                HC + Vector((0.01, -0.235, 0.20)),
                HC + Vector((0.015, -0.15, 0.275)),
                HC + Vector((0.01, -0.01, 0.24)),
                HC + Vector((0.005, 0.11, 0.185)),
            ], w=0.088, t=0.036, w_prof=[0.7, 1.05, 1.05, 0.8, 0.3], sub=2, sect=6)
            hair_strand(f"{pre}_quiffSide", grp, [
                HC + Vector((-0.055, -0.16, 0.115)),
                HC + Vector((-0.045, -0.21, 0.18)),
                HC + Vector((-0.035, -0.11, 0.23)),
                HC + Vector((-0.025, 0.04, 0.20)),
            ], w=0.046, t=0.022, w_prof=[0.65, 1.0, 0.85, 0.25], sub=2, sect=6)
        elif name == "mullet":
            hair_cap(f"{pre}_shell", grp, scale=1.026, front=0.46, side=-0.16, back=-0.65, puff=0.01, ear_arch=0.09, sideburn=0.18)
            hair_curtain(pre, grp, [math.radians(a) for a in (-170, -148, -124, 124, 148, 170)],
                         z_top=0.06, z_bot=-0.30, spread=1.13, w=0.068, t=0.021, flare_out=0.12, sub=2)
            hair_cap(f"{pre}_top", grp, scale=1.06, front=0.45, side=0.05, back=-0.3, puff=0.07, lump=0.03, seg=20, rings=12)
            for i, (x0, x1, dz) in enumerate(((-0.09, -0.08, 0.02), (-0.03, -0.01, 0.04), (0.03, 0.05, 0.03), (0.09, 0.11, 0.01))):
                hair_strand(f"{pre}_fringe{i}", grp, [
                    HC + Vector((x0 * 0.6, -0.08, 0.188)),
                    HC + Vector(((x0 + x1) * 0.5, -0.18, 0.145)),
                    HC + Vector((x1, -0.20, 0.11 - dz)),
                ], w=0.034, t=0.015, w_prof=[0.7, 1.0, 0.15], sub=2, sect=6)
        elif name == "spiky":
            hair_cap(f"{pre}_shell", grp, scale=1.028, front=0.48, side=-0.15, back=-0.54, puff=0.02, hairline_dip=0.06, ear_arch=0.09)
            spike_specs = [
                (0, 34, 0.155, (0, -0.25, 0.35), 0.056), (-36, 36, 0.145, (-0.15, -0.2, 0.32), 0.052),
                (36, 36, 0.145, (0.15, -0.2, 0.32), 0.052), (-74, 28, 0.135, (-0.3, -0.1, 0.25), 0.048),
                (74, 28, 0.135, (0.3, -0.1, 0.25), 0.048), (0, 68, 0.16, (0.05, -0.05, 0.4), 0.058),
                (-48, 66, 0.15, (-0.2, 0.0, 0.36), 0.054), (48, 66, 0.15, (0.2, 0.0, 0.36), 0.054),
                (-115, 45, 0.14, (-0.25, 0.2, 0.28), 0.052), (115, 45, 0.14, (0.25, 0.2, 0.28), 0.052),
                (180, 56, 0.145, (0, 0.25, 0.3), 0.056), (-150, 25, 0.125, (-0.15, 0.25, 0.18), 0.048),
                (150, 25, 0.125, (0.15, 0.25, 0.18), 0.048),
            ]
            for k, (az, el, h_len, tilt_v, w_) in enumerate(spike_specs):
                p, d = on(math.radians(az), math.radians(el), 1.01)
                dir_v = (d + Vector(tilt_v)).normalized()
                bend = Vector((dir_v.x * 0.1, dir_v.y * 0.1 - 0.15, 0.22)).normalized()
                hair_strand(f"{pre}_spike{k}", grp, [
                    p - d * 0.015,
                    p + dir_v * (h_len * 0.55),
                    p + dir_v * (h_len * 0.88) + bend * (h_len * 0.22),
                ], w=w_, t=w_ * 0.54, w_prof=[1.0, 0.68, 0.06], t_prof=[1.0, 0.68, 0.08], sub=2, sect=4)
        elif name == "sidePart":
            hair_cap(f"{pre}_shell", grp, scale=1.028, front=0.45, side=-0.16, back=-0.56, puff=0.015, part_x=0.35, part_depth=0.08, sideburn=0.18, ear_arch=0.09)
            hair_cap(f"{pre}_top", grp, scale=1.065, front=0.43, side=-0.02, back=-0.42, puff=0.07, part_x=0.35, part_depth=0.10, seg=22, rings=12)
            for j, (z_off, w_, y_off) in enumerate(((0.0, 0.048, 0.0), (0.04, 0.042, 0.03))):
                hair_strand(f"{pre}_sweep{j}", grp, [
                    HC + Vector((0.075, -0.09 + y_off, 0.185 + z_off * 0.3)),
                    HC + Vector((-0.01, -0.175 + y_off * 0.8, 0.16 + z_off * 0.5)),
                    HC + Vector((-0.115, -0.175 + y_off * 0.6, 0.11 + z_off * 0.4)),
                    HC + Vector((-0.175, -0.125, 0.04 + z_off * 0.2)),
                ], w=w_, t=0.018, w_prof=[0.6, 1.05, 0.9, 0.18], sub=2, sect=6)
            hair_strand(f"{pre}_sweepShort", grp, [
                HC + Vector((0.095, -0.09, 0.17)),
                HC + Vector((0.165, -0.115, 0.11)),
                HC + Vector((0.19, -0.08, 0.03)),
            ], w=0.034, t=0.014, w_prof=[0.6, 1.0, 0.2], sub=2, sect=6)
        elif name == "pixie":
            hair_cap(f"{pre}_shell", grp, scale=1.03, front=0.40, side=-0.22, back=-0.50, puff=0.02, ear_arch=0.10, sideburn=0.15)
            hair_cap(f"{pre}_top", grp, scale=1.058, front=0.38, side=-0.05, back=-0.38, puff=0.06, lump=0.025, seg=20, rings=12)
            for i, (x0, x1, z1, w_) in enumerate(((-0.08, 0.02, 0.11, 0.036), (-0.03, 0.09, 0.095, 0.038), (0.04, 0.15, 0.08, 0.034), (0.10, 0.175, 0.03, 0.028))):
                hair_strand(f"{pre}_fringe{i}", grp, [
                    HC + Vector((x0, -0.09, 0.18)),
                    HC + Vector(((x0 + x1) * 0.5, -0.185, 0.14)),
                    HC + Vector((x1, -0.185, z1)),
                    HC + Vector((x1 + 0.02, -0.15, z1 - 0.035)),
                ], w=w_, t=0.013, w_prof=[0.6, 1.0, 0.85, 0.1], sub=2, sect=6)
            for side in (-1, 1):
                hair_strand(f"{pre}_tuck{side}", grp, [
                    HC + Vector((side * 0.17, -0.06, 0.06)),
                    HC + Vector((side * 0.195, -0.065, -0.02)),
                    HC + Vector((side * 0.165, -0.085, -0.075)),
                ], w=0.022, t=0.010, w_prof=[0.8, 1.0, 0.12], sub=2, sect=6)
        elif name == "dreads":
            hair_cap(f"{pre}_shell", grp, scale=1.032, front=0.45, side=-0.18, back=-0.55, puff=0.02, part_x=0.0, part_depth=0.05)
            # Gravity-draped chunky locs hugging naturally along the shoulders & back
            for k in range(13):
                az = math.radians(64 + k * (232 / 12))
                p, d = on(az, math.radians(24), 1.04)
                p_mid = on(az, math.radians(0), 1.08)[0]
                sway = Vector((-d.y * 0.012 * ((-1) ** k), d.x * 0.012 * ((-1) ** k), 0))
                z_end = -0.32 + 0.05 * (k % 3)
                pts = [p, p_mid + Vector((0, 0, -0.06)) + sway, Vector((p_mid.x * 0.96, p_mid.y * 0.96, HC.z + z_end))]
                hair_strand(f"{pre}_lock{k}", grp, pts, w=0.022, t=0.020, w_prof=[0.9, 1.0, 0.78], t_prof=[0.9, 1.0, 0.78], sub=2, sect=6)
            for k, (x0, x1) in enumerate(((-0.07, -0.145), (-0.01, -0.075), (0.04, 0.115), (0.09, 0.165))):
                hair_strand(f"{pre}_front{k}", grp, [
                    HC + Vector((x0, -0.095, 0.18)),
                    HC + Vector(((x0 + x1) * 0.58, -0.185, 0.11)),
                    HC + Vector((x1, -0.165, 0.01)),
                    HC + Vector((x1 * 0.98, -0.125, -0.11)),
                ], w=0.022, t=0.019, w_prof=[0.85, 1.0, 0.9, 0.68], t_prof=[0.85, 1.0, 0.9, 0.68], sub=2, sect=6)
        elif name == "bowl":
            hair_cap(f"{pre}_shell", grp, scale=1.022, front=0.45, side=-0.22, back=-0.52, puff=0.0)
            hair_cap(f"{pre}_canopy", grp, scale=1.095, front=0.25, side=-0.28, back=-0.44, puff=0.09, lump=0.025, seg=26, rings=14)
            for k in range(11):
                az = math.radians(-84 + k * (168 / 10))
                p0, d0 = on(az, math.radians(34), 1.065)
                p1, _ = on(az, math.radians(14), 1.092)
                hair_strand(f"{pre}_cut{k}", grp, [p0, p1, p1 + Vector((0, 0, -0.022))],
                            w=0.024, t=0.011, w_prof=[0.6, 1.0, 0.75], sub=1, sect=6, up=d0)
        elif name == "spaceBuns":
            hair_cap(f"{pre}_shell", grp, scale=1.028, front=0.45, side=-0.18, back=-0.55, puff=0.015, part_x=0.0, part_depth=0.085)
            for side in (-1, 1):
                p, d = on(side * math.radians(54), math.radians(56), 1.06)
                ellip(f"{pre}_bun{side}", (0.066, 0.066, 0.060), p + d * 0.032, HAIR, grp, seg=14, rings=9,
                      deform=lambda c: c * (1 + 0.11 * math.sin(5 * math.atan2(c.y, c.x) + 4.5 * c.z)))
                tie(f"{pre}_tie{side}", grp, p - d * 0.005, d, r=0.044)
                hair_strand(f"{pre}_wisp{side}", grp, [
                    HC + Vector((side * 0.05, -0.135, 0.165)),
                    HC + Vector((side * 0.165, -0.155, 0.095)),
                    HC + Vector((side * 0.19, -0.125, 0.0)),
                    HC + Vector((side * 0.165, -0.115, -0.07)),
                ], w=0.021, t=0.010, w_prof=[0.5, 1.0, 0.85, 0.1], sub=2, sect=6)
        elif name == "undercut":
            hair_cap(f"{pre}_shell", grp, scale=1.018, front=0.49, side=-0.14, back=-0.50, puff=0.0, hairline_dip=0.07, sideburn=0.18, ear_arch=0.10)
            for j, (y0, z0, x_end, w_) in enumerate(((-0.10, 0.20, -0.165, 0.056), (-0.04, 0.218, -0.16, 0.060), (0.02, 0.215, -0.15, 0.056), (0.08, 0.195, -0.13, 0.048))):
                hair_strand(f"{pre}_sweep{j}", grp, [
                    HC + Vector((0.09, y0, z0 - 0.03)),
                    HC + Vector((0.01, y0 - 0.075, z0 + 0.022)),
                    HC + Vector((-0.095, y0 - 0.08, z0 - 0.01)),
                    HC + Vector((x_end, y0 - 0.04, z0 - 0.08)),
                ], w=w_, t=0.024, w_prof=[0.7, 1.05, 0.95, 0.2], sub=2, sect=6)
        elif name == "topKnot":
            hair_cap(f"{pre}_shell", grp, scale=1.022, front=0.49, side=-0.14, back=-0.52, puff=0.0, hairline_dip=0.07, sideburn=0.18, ear_arch=0.10)
            for k in (-1, 0, 1):
                hair_strand(f"{pre}_pull{k}", grp, [
                    HC + Vector((k * 0.055, -0.115, 0.17)),
                    HC + Vector((k * 0.03, -0.04, 0.21)),
                    HC + Vector((k * 0.01, 0.03, 0.215)),
                ], w=0.032, t=0.015, w_prof=[0.75, 1.0, 0.65], sub=2, sect=6)
            ring(f"{pre}_tie", 0.036, 0.011, HC + Vector((0, 0.03, 0.212)), HAIR2A, grp, n=12, minor=5)
            hair_strand(f"{pre}_knotLoop", grp, [
                HC + Vector((0, 0.03, 0.212)),
                HC + Vector((0, 0.01, 0.305)),
                HC + Vector((0, 0.075, 0.315)),
                HC + Vector((0, 0.115, 0.24)),
                HC + Vector((0, 0.155, 0.17)),
            ], w=0.052, t=0.026, w_prof=[0.6, 1.0, 1.05, 0.9, 0.22], sub=2, sect=6, up=Vector((0, 1, 0.3)))
        elif name == "cornrows":
            hair_cap(f"{pre}_shell", grp, scale=1.018, front=0.48, side=-0.16, back=-0.54, puff=0.0, hairline_dip=0.07, ear_arch=0.09)
            for k in range(-3, 4):
                az = k * 0.19
                els = (28, 52, 78, 106, 134, 158)
                pts = [on(az * (1.0 - 0.18 * (e > 90)), math.radians(e), 1.036)[0] for e in els]
                hair_strand(f"{pre}_row{k}", grp, pts, w=0.018, t=0.015, w_prof=[0.7, 1.0, 1.05, 1.0, 0.95, 0.65],
                            t_prof=[0.7, 1.0, 1.05, 1.0, 0.95, 0.65], sub=2, sect=6)

    # hair under hats: pieces that stand proud of the scalp (crowns, fringes, spikes, buns, quiffs, afro cloud)
    # are hidden when a hat is worn (`_H`); styles with big lower silhouettes get a snug stand-in (`_W`)
    UNDER_HAT = {
        "short": ["_crown", "_fringe"],
        "curly": ["_top", "_curl", "_ringlet"],
        "bob": ["_top", "_wing", "_fringe"],
        "long": ["_top", "_fringe"],
        "bun": ["_pull", "_wisp", "_knot", "_tie"],
        "mohawk": ["_spike"],
        "afro": ["_cloud", "_lobe"],
        "ponytail": ["_pull", "_wisp"],
        "fade": ["_top", "_crop"],
        "wavy": ["_top", "_fringe"],
        "pigtails": ["_fringe"],
        "slicked": ["_comb"],
        "quiff": ["_quiff"],
        "mullet": ["_top", "_fringe"],
        "spiky": ["_spike"],
        "sidePart": ["_top", "_sweep"],
        "pixie": ["_top", "_fringe"],
        "dreads": ["_front"],
        "bowl": ["_canopy", "_cut"],
        "spaceBuns": ["_bun", "_tie", "_wisp"],
        "undercut": ["_sweep"],
        "topKnot": ["_pull", "_tie", "_knot"],
        "cornrows": ["_row"],
    }
    for o in list(bpy.data.objects):
        for hn, keys in UNDER_HAT.items():
            pre = f"hair_{hn}"
            rest = o.name[len(pre):]
            if o.name.startswith(pre + "_") and any(rest.startswith(k) for k in keys):
                o.name = f"{pre}_H{rest}"
    for hn, kw in (
        ("afro", dict(scale=1.05, front=0.34, side=-0.32, back=-0.62, flare=0.35, drop=0.08, lump=0.06)),
        ("curly", dict(scale=1.045, front=0.36, side=-0.3, back=-0.6, flare=0.2, drop=0.04, lump=0.05)),
        ("bowl", dict(scale=1.035, front=0.28, side=-0.3, back=-0.45)),
    ):
        hair_cap(f"hair_{hn}_W_shell", bpy.data.objects[f"hair_{hn}"], **kw)

    # --- wearables helpers (local to tops/bottoms/shoes/hats/glasses/accessories)
    def wear_ribbon(name, pts, width, thick, material, parent, up=(0, 0, 1), taper=None):
        """Flat beveled strap/ribbon swept along a 3D polyline pts."""
        bm = bmesh.new()
        up_v = Vector(up).normalized()
        rings = []
        n = len(pts)
        for i, pt in enumerate(pts):
            p = Vector(pt)
            if i == 0:
                t = (Vector(pts[1]) - p).normalized()
            elif i == n - 1:
                t = (p - Vector(pts[-2])).normalized()
            else:
                t = (Vector(pts[i + 1]) - Vector(pts[i - 1])).normalized()
            side = t.cross(up_v)
            if side.length < 1e-5:
                side = t.cross(Vector((0, 1, 0)))
            side.normalize()
            norm = side.cross(t).normalized()
            k = taper[i] if taper else 1.0
            hw, ht = width * 0.5 * k, thick * 0.5
            rings.append([
                bm.verts.new(p - side * hw + norm * ht),
                bm.verts.new(p + side * hw + norm * ht),
                bm.verts.new(p + side * hw - norm * ht),
                bm.verts.new(p - side * hw - norm * ht),
            ])
        for r0, r1 in zip(rings, rings[1:]):
            for j in range(4):
                j2 = (j + 1) % 4
                bm.faces.new((r0[j], r0[j2], r1[j2], r1[j]))
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return from_bm(name, bm, material, parent, smooth=False)

    def wear_rim_band(name, inner_pts, widths, depth, material, parent, M=None, smooth=True):
        """Closed 2D contour extruded into a crisp frame loop with per-vertex outward width."""
        n = len(inner_pts)
        pts = [Vector((u, v)) for u, v in inner_pts]
        # signed area to ensure CCW orientation
        area = sum(pts[i].x * pts[(i + 1) % n].y - pts[(i + 1) % n].x * pts[i].y for i in range(n))
        if area < 0:
            pts = pts[::-1]
            if isinstance(widths, (list, tuple)):
                widths = list(widths)[::-1]
        norms = []
        for i in range(n):
            e0 = (pts[i] - pts[(i - 1) % n]).normalized()
            e1 = (pts[(i + 1) % n] - pts[i]).normalized()
            n0 = Vector((e0.y, -e0.x))
            n1 = Vector((e1.y, -e1.x))
            nv = n0 + n1
            if nv.length < 1e-5:
                nv = n0
            else:
                nv.normalize()
                dot = max(0.45, nv.dot(n0))
                nv /= dot
            norms.append(nv)
        bm = bmesh.new()
        hz_ = depth * 0.5
        fo, fi, bi, bo = [], [], [], []
        for i, p in enumerate(pts):
            w = widths[i] if isinstance(widths, (list, tuple)) else widths
            op = p + norms[i] * w
            fo.append(bm.verts.new((op.x, op.y, hz_)))
            fi.append(bm.verts.new((p.x, p.y, hz_)))
            bi.append(bm.verts.new((p.x, p.y, -hz_)))
            bo.append(bm.verts.new((op.x, op.y, -hz_)))
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((fi[i], fo[i], fo[j], fi[j]))
            bm.faces.new((fo[i], bo[i], bo[j], fo[j]))
            bm.faces.new((bo[i], bi[i], bi[j], bo[j]))
            bm.faces.new((bi[i], fi[i], fi[j], bi[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        if M is not None:
            xform(bm, M)
        return from_bm(name, bm, material, parent, smooth=smooth)

    def wear_poly(name, pts2d, z0, z1, material, parent, M=None, smooth=False):
        """Extrude a closed 2D polygon from z0 to z1 with optional transform M."""
        bm = bmesh.new()
        bot = [bm.verts.new((u, v, z0)) for u, v in pts2d]
        top = [bm.verts.new((u, v, z1)) for u, v in pts2d]
        n = len(pts2d)
        bm.faces.new(bot[::-1])
        bm.faces.new(top)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((bot[i], bot[j], top[j], top[i]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        if M is not None:
            xform(bm, M)
        return from_bm(name, bm, material, parent, smooth=smooth)

    def wear_curved_lathe(name, spine, radii, material, parent, seg=18, wave=None, caps=(False, False)):
        """Lathe along an arbitrary curved 3D spine with per-station radius float or (rx, ry)."""
        bm = bmesh.new()
        rings = []
        n = len(spine)
        for idx, (pt, rad) in enumerate(zip(spine, radii)):
            rx, ry = rad if isinstance(rad, (tuple, list)) else (rad, rad)
            p = Vector(pt)
            if idx == 0:
                t = (Vector(spine[1]) - p).normalized()
            elif idx == n - 1:
                t = (p - Vector(spine[-2])).normalized()
            else:
                t = (Vector(spine[idx + 1]) - Vector(spine[idx - 1])).normalized()
            ref = Vector((0, 1, 0)) if abs(t.y) < 0.9 else Vector((1, 0, 0))
            u_ax = t.cross(ref).normalized()
            v_ax = t.cross(u_ax).normalized()
            if rx < 1e-6:
                rings.append([bm.verts.new(p)] * seg)
                continue
            ring_v = []
            for i in range(seg):
                a = 2 * math.pi * i / seg
                k = wave(a, idx / max(1, n - 1)) if wave else 1.0
                ring_v.append(bm.verts.new(p + u_ax * (rx * k * math.cos(a)) + v_ax * (ry * k * math.sin(a))))
            rings.append(ring_v)
        for r0, r1 in zip(rings, rings[1:]):
            for i in range(seg):
                j = (i + 1) % seg
                quad = [r0[i], r0[j], r1[j], r1[i]]
                vs = [v for k, v in enumerate(quad) if v not in quad[:k]]
                if len(vs) >= 3:
                    bm.faces.new(vs)
        for idx, top in ((0, False), (-1, True)):
            rr = rings[idx]
            if caps[0 if idx == 0 else 1] and rr[0] is not rr[1]:
                c = bm.verts.new(sum((v.co for v in rr), Vector()) / seg)
                for i in range(seg):
                    j = (i + 1) % seg
                    bm.faces.new((c, rr[i], rr[j]) if top else (c, rr[j], rr[i]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return from_bm(name, bm, material, parent)

    # --- tops: torso shell with folds and seams, sleeves on the arm pivots; fitted per body (`_B<body>` tag) so the
    # sleeves sit on the arms and the shell hugs each torso
    def folds(amp, zmax):
        return lambda a, z: 1 + amp * math.sin(7 * a + 13 * z) * max(0.0, (zmax - z) / zmax)

    def smooth(e0, e1, x):
        k = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
        return k * k * (3 - 2 * k)

    def tank_top(a):
        """Upper edge of the tank top: low armholes at the sides, straps over the shoulders, a scoop neck."""
        u = abs(math.cos(a))
        z = 0.43 + (0.565 - 0.43) * smooth(0.8, 0.6, u)
        scoop = 0.5 if math.sin(a) < 0 else 0.535
        return scoop + (z - scoop) * smooth(0.1, 0.32, u)

    def tank_pt(prof, a, f, out=0.0):
        z = prof[0][0] + (tank_top(a) - prof[0][0]) * f
        _, rx, ry = prof_at(prof, z)
        k = (1 + 0.018 * math.sin(7 * a + 13 * z) * max(0.0, (0.42 - z) / 0.42))
        return Vector(((rx * k + out) * math.cos(a), (ry * k + out) * math.sin(a), z))

    def tank_shell(name, prof, grp, seg=32, rows=9):
        """Tank top as one shell whose rows follow tank_top, so armholes and neckline are smooth edges."""
        bm = bmesh.new()
        grid = [[bm.verts.new(tank_pt(prof, 2 * math.pi * i / seg, j / rows)) for i in range(seg)] for j in range(rows + 1)]
        for j in range(rows):
            for i in range(seg):
                k = (i + 1) % seg
                bm.faces.new((grid[j][i], grid[j][k], grid[j + 1][k], grid[j + 1][i]))
        return from_bm(name, bm, TOP, grp)

    tops = {"tee": (0.015, 0.078), "hoodie": (0.022, ARM_LEN - 0.01), "jacket": (0.024, ARM_LEN - 0.01), "tank": (0.013, 0.0), "sweater": (0.02, ARM_LEN - 0.005), "jersey": (0.016, 0.088)}
    for name, (t, sleeve) in tops.items():
        manifest["top"].append(name)
        pre = f"top_{name}"
        grp = empty(pre, (0, 0, 0), root)
        for bn, (sw, d, ww, hw, swa) in FITS.items():
            tg = f"{pre}_B{bn}"
            prof = torso_prof(sw, d, ww, hw, t=t, z0=0.28, z1=0.578)
            # Flare hem slightly at z<=0.32 so bottoms' waistbands/loops tuck cleanly inside shirts
            prof = [(p[0], p[1] + (0.005 if p[0] <= 0.31 else 0.0), p[2] + (0.005 if p[0] <= 0.31 else 0.0)) for p in prof]
            if name in ("hoodie", "sweater"):
                prof = [(0.27, prof[0][1] * 0.97, prof[0][2] * 0.97)] + prof
            if name == "tank":
                tank_shell(f"{tg}_torso", prof, grp)
            else:
                twave = (lambda a, z: 1 + 0.016 * math.cos(22 * a) * max(0.0, (0.315 - z) / 0.045) + 0.022 * math.sin(7 * a + 13 * z) * max(0.0, (0.42 - z) / 0.42)) if name == "sweater" else folds(0.022, 0.42)
                lathe(f"{tg}_torso", prof, TOP, grp, seg=18, wave=twave, caps=(False, False))
            hem = prof[0]
            hem_mat = TOP2I if name == "jacket" else TOP
            ring(f"{tg}_hem", 1.0, 0.009 if name != "sweater" else 0.013, (0, 0, hem[0] + 0.006), hem_mat, grp, n=22, scale=(hem[1] + 0.002, hem[2] + 0.002))
            neck = prof[-1]
            if name != "tank":
                col_r = 0.011 if name != "sweater" else 0.018
                col_mat = TOP2W if name in ("jersey", "jacket") else TOP
                ring(f"{tg}_collar", 1.0, col_r, (0, 0, neck[0] + (0.004 if name == "sweater" else 0.0)), col_mat, grp, n=18, scale=(neck[1] + 0.001, neck[2] + 0.001))
            if sleeve > 0:
                for side, piv in ((-1, shL), (1, shR)):
                    s = "L" if side < 0 else "R"
                    M = arm_M(side, swa)
                    r0 = 0.033 + 0.015
                    sp = [(-sleeve, 0.028 + 0.012 + (0.006 if sleeve < 0.1 else 0)), (-sleeve * 0.5, r0 - 0.001), (0.0, r0 + 0.004), (0.025, r0 * 0.85), (0.045, 0.0)]
                    lathe(f"{tg}_sleeve{s}", sp, TOP, piv, seg=14, M=M, wave=lambda a, z: 1 + 0.025 * math.sin(5 * a + 30 * z), caps=(False, False))
                    cuff_mat = TOP2W if name == "jersey" else (TOP2I if name == "jacket" else TOP)
                    ring(f"{tg}_cuff{s}", sp[0][1] + 0.002, 0.0085, M @ Vector((0, 0, -sleeve + 0.006)), cuff_mat, piv, rot=(0, -side * ARM_TILT, 0), n=14)
                    if name == "jersey":
                        wear_ribbon(f"{tg}_sstripe{s}", [M @ Vector((side * (r0 + 0.003), 0, 0.015)), M @ Vector((side * (r0 + 0.002), 0, -sleeve + 0.01))], 0.016, 0.004, TOP2W, piv, up=(0, 1, 0))
            fz = lambda z: prof_at(prof, z)[2]
            if name == "tee":
                # Neat left-chest pocket shifted slightly left so necklaces stay clear
                rbox(f"{tg}_pocket", (0.04, 0.01, 0.044), (-sw * 0.44, -fz(0.475) - 0.002, 0.475), TOP, grp, b=0.35, seg=1, taper=(0.85, 1.0))
                rbox(f"{tg}_ptrim", (0.04, 0.011, 0.007), (-sw * 0.44, -fz(0.495) - 0.002, 0.495), TOP2W, grp, b=0.3, seg=0)
            elif name == "hoodie":
                # Draped hood cowl wrapping neck & resting softly behind shoulders + kangaroo pocket + contoured drawstrings
                cowl = [(0.562, sw * 0.72 + 0.02, d * 0.78 + 0.02), (0.585, sw * 0.78 + 0.025, d * 0.85 + 0.025), (0.605, sw * 0.65 + 0.015, d * 0.72 + 0.015)]
                lathe(f"{tg}_cowl", cowl, TOP, grp, seg=20, caps=(False, False))
                hood_spine = [(0, d * 0.65, 0.59), (0, d * 1.15, 0.585), (0, d * 1.35, 0.55), (0, d * 1.1, 0.51)]
                wear_curved_lathe(f"{tg}_hood", hood_spine, [(sw * 0.62, 0.055), (sw * 0.72, 0.068), (sw * 0.58, 0.055), (0.0, 0.0)], TOP, grp, seg=14)
                for side in (-1, 1):
                    pts_st = [(side * 0.026, -fz(0.565) - 0.005, 0.565), (side * 0.03, -fz(0.52) - 0.006, 0.52), (side * 0.026, -fz(0.468) - 0.006, 0.468)]
                    wear_ribbon(f"{tg}_string{side}", pts_st, 0.009, 0.004, TOP2W, grp, up=(0, -1, 0))
                    ellip(f"{tg}_aglet{side}", (0.005, 0.005, 0.01), (side * 0.026, -fz(0.464) - 0.006, 0.46), METAL, grp, seg=6, rings=4)
                pk_pts = [(-0.082, -0.04), (0.082, -0.04), (0.082, 0.01), (0.054, 0.044), (-0.054, 0.044), (-0.082, 0.01)]
                wear_poly(f"{tg}_pocket", pk_pts, -0.012, 0.012, TOP, grp, M=T((0, -fz(0.35) - 0.005, 0.355)) @ R((math.pi / 2 - 0.06, 0, 0)), smooth=True)
            elif name == "jacket":
                # Clean zip-up varsity/bomber jacket: ribbed dark collar, inner tee collar peek, metal zipper, lapels, pockets
                ring(f"{tg}_bcollar", 1.0, 0.014, (0, 0, neck[0] + 0.004), TOP2I, grp, n=18, scale=(neck[1] + 0.005, neck[2] + 0.005))
                tube(f"{tg}_zip", [(0, -fz(0.285) - 0.005, 0.285), (0, -fz(0.41) - 0.005, 0.41), (0, -fz(0.55) - 0.004, 0.55)], 0.0055, METAL, grp)
                rbox(f"{tg}_zippull", (0.012, 0.007, 0.022), (0, -fz(0.535) - 0.01, 0.53), METAL, grp, b=0.25, seg=1)
                for side in (-1, 1):
                    lap = [(0.0, -0.048), (side * 0.042, -0.028), (side * 0.036, 0.038), (0.0, 0.018)]
                    wear_poly(f"{tg}_lapel{side}", lap if side > 0 else lap[::-1], -0.004, 0.004, TOP, grp, M=T((side * 0.022, -fz(0.538) - 0.004, 0.548)) @ R((math.pi / 2 - 0.2, -side * 0.15, side * 0.2)), smooth=True)
                    rbox(f"{tg}_pocket{side}", (0.052, 0.012, 0.01), (side * 0.072, -fz(0.365) * 0.96 - 0.003, 0.365), TOP2I, grp, b=0.35, seg=1, rot=(0, 0, -side * 0.32))
            elif name == "sweater":
                for z in (0.288, 0.304):
                    ring(f"{tg}_rib{int(z * 1000)}", 1.0, 0.006, (0, 0, z), TOP, grp, n=20, scale=(hem[1] + 0.006, hem[2] + 0.006))
                for dx in (-0.042, 0.0, 0.042):
                    wear_ribbon(f"{tg}_cable{int(dx * 1000)}", [(dx, -fz(z) - 0.003, z) for z in (0.31, 0.39, 0.47, 0.55)], 0.011, 0.005, TOP, grp, up=(0, -1, 0))
            elif name == "jersey":
                wear_ribbon(f"{tg}_vneck", [(-0.045, -fz(0.57) - 0.004, 0.57), (0, -fz(0.53) - 0.006, 0.53), (0.045, -fz(0.57) - 0.004, 0.57)], 0.013, 0.006, TOP2W, grp, up=(0, -1, 0))
                for side in (-1, 1):
                    wear_ribbon(f"{tg}_stripe{side}", [(side * (prof_at(prof, z)[1] + 0.003), 0, z) for z in (0.295, 0.37, 0.44, 0.5)], 0.018, 0.005, TOP2W, grp, up=(side, 0, 0))
                wear_poly(f"{tg}_crest", [(-0.03, -0.032), (0.0, -0.042), (0.03, -0.032), (0.032, 0.032), (-0.032, 0.032)], -0.004, 0.004, TOP2W, grp, M=T((0, -fz(0.435) - 0.004, 0.435)) @ R((math.pi / 2, 0, 0)), smooth=False)
                rbox(f"{tg}_numbar", (0.016, 0.006, 0.04), (0, -fz(0.435) - 0.008, 0.435), TOP, grp, b=0.25, seg=0)
            elif name == "tank":
                # Smooth bound trim around scoop neckline and armholes
                tube(f"{tg}_trim", [tank_pt(prof, 2 * math.pi * k / 28, 1.0, 0.003) for k in range(28)], 0.0065, TOP2W, grp, cyclic=True, res=1, bev=1)

    # --- bottoms: per-body hip piece + legs (on pivots, shared by every body) with distinct silhouettes
    stitch = sub("bottom2", mat("stitch", (0.85, 0.6, 0.25), rough=0.7))
    # denim: a 128 px greyscale tile (fine 3-thread twill + vertical warp streaks and slubs) as the base-colour texture, times baked
    # vertex shading for the wash; the app multiplies both by the chosen bottom colour, so any colour stays denim
    TWILL = bpy.data.images.new("denim_twill", 128, 128)
    _rng = random.Random(7)
    # vertical warp streaks: each yarn column has its own indigo depth, drifting slowly along its length (slubs)
    _col = [0.86 + 0.14 * _rng.random() for _ in range(128)]
    _drift = [[0.97 + 0.03 * math.sin(2 * math.pi * (yy / 128 * (1 + xx % 3)) + _rng.random()) for yy in range(128)] for xx in range(128)]
    TWILL.pixels = [c for yy in range(128) for xx in range(128)
                    for g in [_col[xx] * _drift[xx][yy] * (0.93 if (xx + yy) % 3 == 0 else 1.0) * (0.98 + 0.02 * _rng.random())]
                    for c in (g, g, g, 1.0)]
    TWILL.pack()
    DENIM = mat("bottom_denim", (1, 1, 1), rough=0.85)
    _tex = DENIM.node_tree.nodes.new("ShaderNodeTexImage")
    _tex.image, _tex.interpolation = TWILL, "Closest"
    DENIM.node_tree.links.new(_tex.outputs["Color"], DENIM.node_tree.nodes["Principled BSDF"].inputs["Base Color"])

    def denim_wash(o, x):
        """Vertex shade: 0.64 base denim, washing up to 1.0 on the front of the knee and softly on the thigh."""
        attr = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")  # linear, as glTF COLOR_0 is
        for v in o.data.vertices:
            dx, dy, z = v.co.x - x, v.co.y, v.co.z
            front = max(0.0, -dy / max(1e-6, math.hypot(dx, dy))) ** 1.6
            wash = 0.42 * front * math.exp(-((z - 0.14) / 0.05) ** 2) + 0.25 * front * math.exp(-((z - 0.24) / 0.05) ** 2)
            k = min(1.0, 0.64 + wash)
            attr.data[v.index].color = (k, k, k, 1.0)
        # UVs: u around the leg, v up it (6 tiles around), unwrapped so the seam face does not span the whole tile
        uv = o.data.uv_layers.new(name="UVMap")
        for poly in o.data.polygons:
            us = []
            for li in poly.loop_indices:
                c = o.data.vertices[o.data.loops[li].vertex_index].co
                us.append((math.atan2(c.y, c.x - x) / (2 * math.pi)) % 1.0)
            wrap = max(us) - min(us) > 0.5
            for li, u in zip(poly.loop_indices, us):
                c = o.data.vertices[o.data.loops[li].vertex_index].co
                uv.data[li].uv = ((u + (1.0 if wrap and u < 0.5 else 0.0)) * 6, c.z / 0.37 * 6)
    LEGS = {
        # straight-leg denim: open hem wider than the ankle, breaking on the shoe (joggers taper into a cuff)
        "jeans": [(0.028, 0.061), (0.055, 0.059), (0.07, 0.058), (0.085, 0.057), (0.1, 0.056), (0.12, 0.055),
                  (0.14, 0.055), (0.165, 0.056), (0.2, 0.057), (0.25, 0.06), (0.31, 0.065)],
        "shorts": [(0.19, 0.061), (0.25, 0.061), (0.31, 0.066)],
        "skirt": None,
        "joggers": [(0.062, 0.043), (0.09, 0.052), (0.16, 0.058), (0.31, 0.066)],
        "cargo": [(0.055, 0.057), (0.15, 0.061), (0.31, 0.068)],
        "bootcut": [(0.028, 0.067), (0.09, 0.054), (0.17, 0.05), (0.31, 0.063)],
        "skinny": [(0.05, 0.043), (0.1, 0.046), (0.2, 0.051), (0.31, 0.06)],
        "baggy": [(0.03, 0.069), (0.08, 0.073), (0.2, 0.075), (0.31, 0.077)],
        "leggings": [(0.045, 0.041), (0.1, 0.044), (0.2, 0.049), (0.31, 0.058)],
        "overalls": [(0.05, 0.058), (0.15, 0.059), (0.31, 0.067)],
        "pleated": None,
        "kilt": None,
        "capri": [(0.14, 0.049), (0.2, 0.053), (0.31, 0.062)],
        "flares": [(0.015, 0.088), (0.07, 0.064), (0.16, 0.05), (0.31, 0.062)],
        "harem": [(0.04, 0.043), (0.075, 0.052), (0.15, 0.081), (0.25, 0.084), (0.31, 0.07)],
        "chinos": [(0.04, 0.05), (0.15, 0.054), (0.31, 0.064)],
        "bikeshorts": [(0.2, 0.053), (0.25, 0.056), (0.31, 0.06)],
        "boardshorts": [(0.1, 0.076), (0.2, 0.078), (0.31, 0.079)],
        "cutoffs": [(0.2, 0.06), (0.25, 0.061), (0.31, 0.066)],
        "palazzo": [(0.015, 0.098), (0.1, 0.09), (0.2, 0.077), (0.31, 0.069)],
    }
    for name, legs in LEGS.items():
        manifest["bottom"].append(name)
        pre = f"bottom_{name}"
        grp = empty(pre, (0, 0, 0), root)
        for bn, (sw, d, ww, hw, swa) in FITS.items():
            tg = f"{pre}_B{bn}"
            body = torso_prof(sw, d, ww, hw, t=0.007)
            hip = [(0.235, hw * 0.55, d * 0.55)] + [p for p in body if p[0] <= 0.3] + [prof_at(body, 0.322)]
            hp = lathe(f"{tg}_hip", hip, DENIM if name == "jeans" else BOTTOM, grp, seg=24, caps=(True, False))
            if name == "jeans":
                denim_wash(hp, 0.0)
            if name in ("skirt", "pleated", "kilt"):
                bot = 0.17 if name == "skirt" else 0.2
                sk = [(bot, hw + 0.085, d + 0.075), ((bot + 0.3) / 2, hw + 0.045, d * 0.92 + 0.045), (0.3, hw + 0.014, d * 0.92 + 0.014), prof_at(torso_prof(sw, d, ww, hw, t=0.01), 0.325)]
                wave = (lambda a, z: 1 + 0.065 * abs(math.sin(8 * a)) * (0.33 - z) / 0.16) if name == "skirt" else (lambda a, z: 1 + 0.055 * (abs(((12 * a / math.pi) % 2) - 1) - 0.5) * (0.33 - z) / 0.13)
                lathe(f"{tg}_skirt", sk, BOTTOM, grp, seg=32 if name == "skirt" else 40, wave=wave, caps=(False, False))
                if name == "kilt":
                    for kz, kr in ((0.235, 0.0045), (0.27, 0.0045)):
                        kw, kd = prof_at(sk, kz)[1:3]
                        ring(f"{tg}_plaid{int(kz * 1000)}", 1.0, kr, (0, 0, kz), BOT2I, grp, n=24, scale=(kw + 0.004, kd + 0.004))
                    kw, kd = prof_at(sk, 0.19)[1:3]
                    ring(f"{tg}_hemstripe", 1.0, 0.005, (0, 0, 0.19), BOT2W, grp, n=24, scale=(kw + 0.004, kd + 0.004))
                    # Side leather buckle straps + kilt pin sitting cleanly on outer skirt hip
                    for bz in (0.258, 0.29):
                        kwb = prof_at(sk, bz)[1]
                        rbox(f"{tg}_kstrap{int(bz * 1000)}", (0.012, 0.048, 0.012), (kwb + 0.002, -0.02, bz), BOT2I, grp, b=0.3, seg=0)
                        rbox(f"{tg}_kbuck{int(bz * 1000)}", (0.014, 0.014, 0.016), (kwb + 0.004, -0.036, bz), GOLD, grp, b=0.2, seg=0)
                    ellip(f"{tg}_pin", (0.012, 0.006, 0.022), (hw * 0.8, -(d * 0.92 + 0.048), 0.205), GOLD, grp, seg=8, rings=4)
                if name in ("pleated", "kilt"):
                    ring(f"{tg}_band", 1.0, 0.009, (0, 0, 0.31), BOTTOM, grp, n=22, scale=(hw + 0.014, d * 0.92 + 0.014))
            if name == "overalls":
                bib = torso_prof(sw, d, ww, hw, t=0.028, z0=0.28, z1=0.5)
                lathe(f"{tg}_bib", bib, BOTTOM, grp, seg=24, caps=(False, False), drop=lambda c, sw=sw: c.z > 0.34 and (c.y > -0.02 or abs(c.x) > sw * 0.55))
                fy = prof_at(bib, 0.49)[2]
                for side in (-1, 1):
                    wear_ribbon(f"{tg}_strap{side}", [(side * sw * 0.42, -fy, 0.49), (side * sw * 0.56, -d * 0.62, 0.572), (side * sw * 0.56, d * 0.62, 0.572), (side * sw * 0.45, d + 0.03, 0.43), (side * sw * 0.3, d + 0.02, 0.34)], 0.022, 0.009, BOTTOM, grp, up=(1, 0, 0))
                    rbox(f"{tg}_buckle{side}", (0.026, 0.01, 0.02), (side * sw * 0.42, -fy - 0.005, 0.482), GOLD, grp, b=0.3, seg=1)
                rbox(f"{tg}_pocket", (0.075, 0.012, 0.052), (0, -prof_at(bib, 0.42)[2] - 0.003, 0.42), BOTTOM, grp, b=0.3, seg=1)
                tube(f"{tg}_pdiv", [(0, -prof_at(bib, 0.42)[2] - 0.009, 0.445), (0, -prof_at(bib, 0.42)[2] - 0.009, 0.396)], 0.0025, stitch, grp, res=1)
            if name in ("jeans", "chinos", "cutoffs", "bikeshorts", "joggers", "boardshorts"):
                bw, bd = prof_at(body, 0.32)[1:3]
                ring(f"{tg}_waistband", 1.0, 0.005, (0, 0, 0.316), BOTTOM, grp, n=24, scale=(bw + 0.003, bd + 0.003))
            if name in ("joggers", "boardshorts"):
                for side in (-1, 1):
                    tube(f"{tg}_draw{side}", [(side * 0.012, -prof_at(body, 0.316)[2] - 0.005, 0.316), (side * 0.016, -prof_at(body, 0.29)[2] - 0.008, 0.282)], 0.0035, BOT2W, grp, res=2)
            if name in ("jeans", "chinos", "cutoffs"):
                # Keep belt loops & rivets snug against the waistband so they never poke through untucked tops
                yf = prof_at(body, 0.3)[2]
                if name == "jeans":  # J-shaped fly topstitch lying flat on the fabric (a thick tube read as a drawstring)
                    tube(f"{tg}_fly", [(0.013, -yf - 0.0008, 0.3), (0.013, -yf - 0.0008, 0.27), (0.008, -yf - 0.0008, 0.262), (0, -yf - 0.0008, 0.26)], 0.0014, stitch, grp, res=2)
                else:
                    tube(f"{tg}_fly", [(0, -yf - 0.002, 0.314), (0.013, -yf - 0.002, 0.294), (0.013, -yf - 0.002, 0.262)], 0.0025, stitch, grp)
                ellip(f"{tg}_waistbutton", (0.006, 0.003, 0.006), (0, -prof_at(body, 0.316)[2] - 0.006, 0.316), GOLD if name == "jeans" else METAL, grp, seg=8, rings=4)
                for ang in (0.45, 1.05, 2.09, 2.69):
                    rbox(f"{tg}_loop{int(ang * 100)}", (0.007, 0.004, 0.028), ((bw + 0.005) * math.cos(ang), -(bd + 0.005) * math.sin(ang), 0.308), BOTTOM, grp, b=0.25, seg=0)
                for side in (-1, 1):
                    py = prof_at(body, 0.285)[2]
                    if name != "jeans":  # on jeans these hang below the top's hem and read as drawstrings
                        tube(f"{tg}_pk{side}", [(side * 0.03, -py - 0.001, 0.314), (side * 0.068, -py - 0.001, 0.29), (side * 0.07, -py - 0.001, 0.25)], 0.0025, stitch, grp)
                    if name == "jeans":
                        ellip(f"{tg}_rivet{side}", (0.0035, 0.002, 0.0035), (side * 0.03, -py - 0.003, 0.313), GOLD, grp, seg=5, rings=3)
                    if name == "chinos":
                        rbox(f"{tg}_welt{side}", (0.048, 0.004, 0.005), (side * 0.058, -prof_at(body, 0.285)[2] - 0.002, 0.29), BOTTOM, grp, b=0.35, seg=0, rot=(0, 0, -side * 0.5))
        if legs is None:
            continue
        for side, piv in ((-1, hipL), (1, hipR)):
            s = "L" if side < 0 else "R"
            x = side * LEG_X
            fold = None
            if name == "jeans":
                # stacking ripples where the hem breaks on the shoe, skewed around the leg like real denim
                fold = lambda a, z: 1 + 0.032 * math.sin(150 * z + 1.6 * math.sin(a)) * math.exp(-((z - 0.06) / 0.028) ** 2)
            elif name in ("overalls", "cutoffs"):
                fold = lambda a, z: 1 + 0.04 * math.sin(4 * a + 60 * z) * math.exp(-((z - 0.13) ** 2) / 0.001)
            elif name == "baggy":
                fold = lambda a, z: 1 + 0.06 * math.sin(5 * a + 90 * z) * max(0.0, (0.14 - z) / 0.11)
            elif name == "joggers":
                fold = lambda a, z: 1 + 0.04 * math.sin(6 * a + 70 * z) * math.exp(-((z - 0.1) ** 2) / 0.0012)
            leg = lathe(f"{pre}_{s}", legs, DENIM if name == "jeans" else BOTTOM, piv, seg=20 if name == "jeans" else 16 if name in ("baggy", "bootcut", "palazzo", "flares") else 14, M=T((x, 0, 0)), wave=fold, caps=(False, False))
            if name == "jeans":
                denim_wash(leg, x)
            end, r0 = legs[0]
            if name == "jeans":
                # crisp flat turn-up (not a rolled tube) with gold topstitch; the outseam stays plain (a contrast side
                # line is what makes trousers read as track pants)
                lathe(f"{pre}_cuff{s}", [(end - 0.001, r0 + 0.004), (end + 0.003, r0 + 0.0062), (end + 0.021, r0 + 0.0062), (end + 0.025, r0 + 0.0035)],
                      BOTTOM, piv, seg=20, M=T((x, 0, 0)), caps=(False, False))
                ring(f"{pre}_cuffst{s}", r0 + 0.0066, 0.0016, (x, 0, end + 0.017), stitch, piv, n=20)
            elif name == "overalls":
                ring(f"{pre}_cuff{s}", r0 + 0.003, 0.01, (x, 0, end + 0.008), BOTTOM, piv, n=14)
                tube(f"{pre}_seam{s}", [(x + side * (r + 0.001), 0, z) for z, r in reversed(legs)], 0.003, stitch, piv)
            elif name == "joggers":
                ring(f"{pre}_cuff{s}", r0 + 0.001, 0.013, (x, 0, end + 0.006), BOTTOM, piv, n=14)
                wear_ribbon(f"{pre}_stripe{s}", [(x + side * (r + 0.002), 0, z) for z, r in reversed(legs[1:])], 0.012, 0.004, BOT2W, piv, up=(side, 0, 0))
            elif name == "cargo":
                ring(f"{pre}_cuff{s}", r0 + 0.002, 0.009, (x, 0, end + 0.005), BOTTOM, piv, n=14)
                rbox(f"{pre}_pocket{s}", (0.022, 0.068, 0.074), (x + side * 0.062, 0, 0.19), BOTTOM, piv, b=0.3, taper=(0.9, 1.0))
                rbox(f"{pre}_flap{s}", (0.026, 0.072, 0.02), (x + side * 0.066, 0, 0.228), BOTTOM, piv, b=0.35)
                ellip(f"{pre}_snap{s}", (0.004, 0.007, 0.007), (x + side * 0.08, 0, 0.222), METAL, piv, seg=8, rings=4)
            elif name == "shorts":
                ring(f"{pre}_cuff{s}", r0 + 0.002, 0.009, (x, 0, end + 0.005), BOTTOM, piv, n=14)
            elif name == "bootcut":
                ring(f"{pre}_cuff{s}", r0 + 0.001, 0.006, (x, 0, end + 0.004), BOTTOM, piv, n=16)
                tube(f"{pre}_seam{s}", [(x + side * (r + 0.001), 0, z) for z, r in reversed(legs)], 0.003, stitch, piv)
            elif name == "baggy":
                ring(f"{pre}_cuff{s}", r0 + 0.002, 0.008, (x, 0, end + 0.004), BOTTOM, piv, n=16)
            elif name == "capri":
                ring(f"{pre}_cuff{s}", r0 + 0.003, 0.012, (x, 0, end + 0.01), BOTTOM, piv, n=14)
                ring(f"{pre}_cuff2{s}", r0 + 0.004, 0.004, (x, 0, end + 0.026), stitch, piv, n=14)
            elif name == "flares":
                ring(f"{pre}_cuff{s}", r0 + 0.001, 0.007, (x, 0, end + 0.004), BOTTOM, piv, n=18)
                tube(f"{pre}_seam{s}", [(x + side * (r + 0.001), 0, z) for z, r in reversed(legs)], 0.003, stitch, piv)
            elif name == "harem":
                ring(f"{pre}_cuff{s}", r0 + 0.002, 0.014, (x, 0, end + 0.008), BOTTOM, piv, n=14)
                ring(f"{pre}_band{s}", legs[1][1] + 0.002, 0.005, (x, 0, 0.19), stitch, piv, n=16)
            elif name == "chinos":
                ring(f"{pre}_cuff{s}", r0 + 0.003, 0.009, (x, 0, end + 0.008), BOTTOM, piv, n=14)
                tube(f"{pre}_crease{s}", [(x, -(r + 0.001), z) for z, r in reversed(legs)], 0.0028, stitch, piv)
            elif name == "bikeshorts":
                wear_ribbon(f"{pre}_stripe{s}", [(x + side * (r + 0.002), 0, z) for z, r in reversed(legs)], 0.014, 0.004, BOT2W, piv, up=(side, 0, 0))
                ring(f"{pre}_cuff{s}", r0 + 0.001, 0.006, (x, 0, end + 0.004), BOT2W, piv, n=14)
            elif name == "boardshorts":
                ring(f"{pre}_cuff{s}", r0 + 0.002, 0.008, (x, 0, end + 0.005), BOT2W, piv, n=16)
                wear_ribbon(f"{pre}_stripe{s}", [(x + side * (r + 0.003), 0, z) for z, r in reversed(legs)], 0.016, 0.004, BOT2W, piv, up=(side, 0, 0))
                rbox(f"{pre}_pocket{s}", (0.016, 0.052, 0.052), (x + side * 0.08, 0, 0.2), BOTTOM, piv, b=0.3)
            elif name == "cutoffs":
                # Clean scalloped frayed denim cuff ring instead of 16 high-tri beveled boxes
                lathe(f"{pre}_fray{s}", [(end - 0.01, r0 + 0.004), (end + 0.006, r0 + 0.002)], BOT2W, piv, seg=24, M=T((x, 0, 0)), wave=lambda a, z: 1 + 0.08 * math.sin(12 * a) * (1 if z < end else 0.2), caps=(False, False))
                tube(f"{pre}_seam{s}", [(x + side * (r + 0.001), 0, z) for z, r in reversed(legs)], 0.003, stitch, piv)
            elif name == "palazzo":
                ring(f"{pre}_cuff{s}", r0 + 0.001, 0.006, (x, 0, end + 0.004), BOTTOM, piv, n=20)
                tube(f"{pre}_pleat{s}", [(x, -(r + 0.001), z) for z, r in reversed(legs)], 0.003, stitch, piv)

    # --- shoes (on leg pivots): rounded lofted soles and uppers; `shoe` main colour, `shoe2` sole/laces/accent
    def foot(W, L, n=16):
        pts = []
        for k in range(n):
            a = 2 * math.pi * k / n
            c, s_ = math.cos(a), math.sin(a)
            pts.append((W / 2 * sgnpow(c, 0.75) * (0.84 if s_ > 0 else 1.0), L / 2 * sgnpow(s_, 0.85)))
        return pts

    FY = -0.02  # foot centre (front = -Y)

    def sole(name, x, W, L, h, material, piv):
        loft(name, foot(W, L), [(0, 0.9), (0.005, 1.0), (h - 0.004, 1.0), (h, 0.95)], material, piv, M=T((x, FY, 0)))

    def upper(name, x, W, L, z0, hgt, material, piv, back=0.028, puff=1.0):
        loft(name, foot(W, L), [(z0, 1.0), (z0 + hgt * 0.4, 0.98 * puff), (z0 + hgt * 0.75, 0.84 * puff, 0, 0.012), (z0 + hgt, 0.5, 0, back)], material, piv, M=T((x, FY, 0)), caps=(False, True))

    def heel(name, x, W, L, z0, hgt, material, piv):
        """Heel counter: closes the back of the upper so no foot or ankle shows through behind the heel."""
        ellip(name, (W * 0.4, 0.034, hgt * 0.8), (x, FY + L * 0.34, z0 + hgt * 0.62), material, piv, seg=10, rings=6)

    def laces(name, x, z0, hgt, n, material, piv):
        for k in range(n):
            y = -0.052 + k * 0.013
            z = z0 + hgt * (0.48 + 0.13 * k)
            tube(f"{name}{k}", [(x - 0.017, y, z - 0.004), (x, y - 0.004, z + 0.002), (x + 0.017, y, z - 0.004)], 0.0035, material, piv, res=2)

    shoes = ["sneakers", "boots", "sandals", "hightops", "loafers", "clogs", "slippers"]
    for name in shoes:
        manifest["shoes"].append(name)
        pre = f"shoes_{name}"
        grp = empty(pre, (0, 0, 0), root)
        for side, piv in ((-1, hipL), (1, hipR)):
            s = "L" if side < 0 else "R"
            x = side * LEG_X
            if name == "sandals":
                sole(f"{pre}_sole{s}", x, 0.076, 0.152, 0.018, SHOE, piv)
                ellip(f"{pre}_foot{s}", (0.03, 0.06, 0.022), (x, FY - 0.005, 0.03), SKIN, piv, seg=14, rings=8)
                wear_ribbon(f"{pre}_strap{s}", [(x - 0.034, -0.052, 0.018), (x, -0.06, 0.052), (x + 0.034, -0.052, 0.018)], 0.018, 0.006, SHOE2, piv, up=(0, 1, 0))
                wear_ribbon(f"{pre}_strapb{s}", [(x - 0.034, 0.012, 0.018), (x, 0.004, 0.058), (x + 0.034, 0.012, 0.018)], 0.018, 0.006, SHOE2, piv, up=(0, 1, 0))
                rbox(f"{pre}_buck{s}", (0.008, 0.014, 0.016), (x + side * 0.032, 0.008, 0.042), METAL, piv, b=0.2, seg=0)
                continue
            if name == "sneakers":
                sole(f"{pre}_sole{s}", x, 0.082, 0.158, 0.022, SHOE2, piv)
                ellip(f"{pre}_bumper{s}", (0.036, 0.026, 0.016), (x, -0.084, 0.024), SHOE2, piv, seg=10, rings=6, keep=lambda c: c.z > -0.2)
                upper(f"{pre}_upper{s}", x, 0.074, 0.148, 0.02, 0.052, SHOE, piv)
                rbox(f"{pre}_tongue{s}", (0.03, 0.014, 0.032), (x, -0.02, 0.072), SHOE, piv, b=0.35, seg=1, rot=(-0.35, 0, 0))
                laces(f"{pre}_lace{s}", x, 0.02, 0.052, 3, SHOE2, piv)
                heel(f"{pre}_heel{s}", x, 0.074, 0.148, 0.02, 0.052, SHOE, piv)
                wear_ribbon(f"{pre}_stripe{s}", [(x + side * 0.037, 0.03, 0.034), (x + side * 0.039, -0.02, 0.032), (x + side * 0.035, -0.055, 0.046)], 0.01, 0.004, SHOE2, piv, up=(0, 0, 1), taper=[0.5, 1.0, 0.6])
                ring(f"{pre}_collar{s}", 0.038, 0.007, (x, 0.006, 0.072), SHOE, piv, n=12, minor=5)
            elif name == "hightops":
                sole(f"{pre}_sole{s}", x, 0.082, 0.158, 0.024, SHOE2, piv)
                upper(f"{pre}_upper{s}", x, 0.074, 0.148, 0.022, 0.05, SHOE, piv)
                lathe(f"{pre}_shaft{s}", [(0.05, 0.039), (0.085, 0.039), (0.114, 0.039)], SHOE, piv, seg=14, M=T((x, 0.002, 0)), caps=(False, False))
                ring(f"{pre}_collar{s}", 0.04, 0.006, (x, 0.002, 0.114), SHOE2, piv, n=14)
                ring(f"{pre}_vstrap{s}", 0.041, 0.0055, (x, 0.002, 0.095), SHOE2, piv, n=14)
                ellip(f"{pre}_cap{s}", (0.035, 0.032, 0.022), (x, -0.082, 0.03), SHOE2, piv, seg=12, rings=8, keep=lambda c: c.z > -0.3)
                laces(f"{pre}_lace{s}", x, 0.022, 0.05, 3, SHOE2, piv)
                heel(f"{pre}_heel{s}", x, 0.074, 0.148, 0.022, 0.05, SHOE, piv)
            elif name == "boots":
                # Chunky lugged tread sole + stacked heel block + fold-over collar + metal hooks
                sole(f"{pre}_sole{s}", x, 0.086, 0.162, 0.032, SHOE2, piv)
                for ty in (-0.072, -0.045, -0.015, 0.025):
                    rbox(f"{pre}_lug{s}{int((ty + 0.1) * 100)}", (0.074, 0.014, 0.008), (x, ty, 0.004), SHOE2, piv, b=0.2, seg=0)
                upper(f"{pre}_upper{s}", x, 0.078, 0.152, 0.03, 0.05, SHOE, piv)
                lathe(f"{pre}_shaft{s}", [(0.055, 0.039), (0.082, 0.039), (0.108, 0.041)], SHOE, piv, seg=14, M=T((x, 0.002, 0)), caps=(False, False))
                ring(f"{pre}_fold{s}", 0.041, 0.007, (x, 0.002, 0.106), SHOE2, piv, n=14)
                laces(f"{pre}_lace{s}", x, 0.03, 0.05, 3, SHOE2, piv)
                for ky in (-0.03, -0.018):
                    ellip(f"{pre}_hook{s}{int((ky + 0.1) * 100)}", (0.004,) * 3, (x + side * 0.02, ky, 0.082), METAL, piv, seg=6, rings=4)
                heel(f"{pre}_heel{s}", x, 0.078, 0.152, 0.03, 0.05, SHOE, piv)
            elif name == "loafers":
                sole(f"{pre}_sole{s}", x, 0.078, 0.154, 0.014, SHOE2, piv)
                rbox(f"{pre}_heelblk{s}", (0.058, 0.048, 0.012), (x, 0.032, 0.006), SHOE2, piv, b=0.2, seg=0)
                upper(f"{pre}_upper{s}", x, 0.072, 0.146, 0.012, 0.038, SHOE, piv, back=0.022)
                wear_ribbon(f"{pre}_strap{s}", [(x - 0.032, -0.046, 0.034), (x, -0.052, 0.048), (x + 0.032, -0.046, 0.034)], 0.016, 0.005, SHOE2, piv, up=(0, 1, 0))
                ring(f"{pre}_collar{s}", 0.037, 0.006, (x, 0.008, 0.048), SHOE, piv, n=12, minor=5)
                heel(f"{pre}_heel{s}", x, 0.072, 0.146, 0.012, 0.038, SHOE, piv)
            elif name == "clogs":
                sole(f"{pre}_sole{s}", x, 0.09, 0.162, 0.03, SHOE2, piv)
                upper(f"{pre}_upper{s}", x, 0.086, 0.154, 0.028, 0.058, SHOE, piv, puff=1.04)
                heel(f"{pre}_heel{s}", x, 0.086, 0.154, 0.028, 0.058, SHOE, piv)
                for k, (dx, dy) in enumerate(((-0.018, -0.062), (0.0, -0.068), (0.018, -0.062), (-0.01, -0.046), (0.01, -0.046))):
                    ellip(f"{pre}_hole{s}{k}", (0.006, 0.006, 0.003), (x + dx, dy, 0.069 + 0.06 * (dy + 0.06)), INK, piv, seg=8, rings=4, rot=(-0.4, 0, 0))
                wear_ribbon(f"{pre}_strap{s}", [(x - 0.044, 0.0, 0.052), (x - 0.032, 0.052, 0.042), (x + 0.032, 0.052, 0.042), (x + 0.044, 0.0, 0.052)], 0.014, 0.005, SHOE2, piv, up=(0, 0, 1))
                for rs in (-1, 1):
                    ellip(f"{pre}_riv{s}{rs}", (0.005, 0.005, 0.005), (x + rs * 0.044, 0.0, 0.052), METAL, piv, seg=6, rings=4)
            elif name == "slippers":
                sole(f"{pre}_sole{s}", x, 0.092, 0.162, 0.014, SHOE2, piv)
                upper(f"{pre}_upper{s}", x, 0.09, 0.158, 0.012, 0.064, SHOE, piv, puff=1.05)
                for e in (-1, 1):
                    ellip(f"{pre}_ear{s}{e}", (0.014, 0.009, 0.04), (x + e * 0.02, -0.045, 0.104), SHOE, piv, seg=10, rings=6, rot=(0.45, e * 0.3, 0))
                    ellip(f"{pre}_epink{s}{e}", (0.008, 0.004, 0.028), (x + e * 0.02, -0.05, 0.102), TONGUE, piv, seg=8, rings=4, rot=(0.45, e * 0.3, 0))
                    ellip(f"{pre}_eye{s}{e}", (0.006, 0.004, 0.006), (x + e * 0.015, -0.084, 0.055), INK, piv, seg=8, rings=4)
                ellip(f"{pre}_nose{s}", (0.008, 0.005, 0.006), (x, -0.094, 0.045), TONGUE, piv, seg=8, rings=4)
                ring(f"{pre}_collar{s}", 0.04, 0.01, (x, 0.006, 0.072), SHOE2, piv, n=12, minor=5)

    # --- hats (`hat` colour; fixed trims)
    hz = HEAD_C.z

    def disc(name, r0, r1, z, material, grp, lift=lambda a, r: 0.0, seg=24, rings=3, thick=0.01, cy=0.01):
        """Annular brim; r1 may be a function of angle; lift(a, r) bends it (cowboy curl, tricorn)."""
        bm = bmesh.new()
        rows = []
        for j in range(rings + 1):
            row = []
            for i in range(seg):
                a = 2 * math.pi * i / seg
                rr = r0 + ((r1(a) if callable(r1) else r1) - r0) * j / rings
                row.append(bm.verts.new((rr * math.cos(a), cy + rr * math.sin(a), z + lift(a, rr))))
            rows.append(row)
        for j in range(rings):
            for i in range(seg):
                k = (i + 1) % seg
                bm.faces.new((rows[j][i], rows[j][k], rows[j + 1][k], rows[j + 1][i]))
        bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=thick)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return from_bm(name, bm, material, grp)

    def wear_pompom(name, loc, r, material, grp):
        ellip(name, (r, r, r * 0.92), loc, material, grp, seg=14, rings=10,
              deform=lambda c: c * (1 + 0.14 * math.sin(6 * math.atan2(c.y, c.x)) * math.cos(5 * c.z)))

    def wear_cap(pre, grp, back=False):
        sy = -1 if back else 1
        # Structured 6-panel dome with subtle panel seams (no protruding tubes) and rear snapback arch cutout
        def dome_def(c):
            a = math.atan2(c.y, c.x)
            seam = 1 - 0.022 * (abs(math.cos(3 * a)) ** 8)
            # slightly taller structured front crown
            front_lift = 1 + 0.08 * max(0.0, -sy * c.y)
            return Vector((c.x * seam, c.y * seam, c.z * front_lift))
        def dome_keep(c):
            if c.z <= -0.08:
                return False
            # rear snapback cutout arch (compact on backCap so hair/bangs stay tucked cleanly)
            if sy * c.y > (0.68 if back else 0.45) and c.z < (0.14 if back else 0.28) and abs(c.x) < (0.28 if back else 0.42):
                return False
            return True
        ellip(f"{pre}_dome", (0.246, 0.236, 0.2), (0, 0.01, hz + 0.062), HAT, grp, seg=30, rings=16, keep=dome_keep, deform=dome_def)
        # Top covered squatchee button
        ellip(f"{pre}_button", (0.02, 0.02, 0.01), (0, 0.01, hz + 0.264), HAT, grp, seg=10, rings=6)
        # Rear snapback strap across the arch
        strap_y = 0.232 if not back else -0.228
        wear_ribbon(f"{pre}_strap", [(-0.068, strap_y * 0.94, hz + 0.068), (0, strap_y, hz + 0.07), (0.068, strap_y * 0.94, hz + 0.068)], 0.022, 0.008, HAT2I, grp)
        rbox(f"{pre}_buckle", (0.022, 0.01, 0.026), (0, strap_y + (0.004 if not back else -0.004), hz + 0.07), HAT, grp, b=0.35, seg=1)
        # Contoured pre-curved baseball visor (lofted curved arc with crisp thickness)
        bm = bmesh.new()
        nx, ny = 14, 5
        top_g, bot_g = [], []
        for j in range(ny + 1):
            v = j / ny  # 0 at forehead root, 1 at visor tip
            tr, br = [], []
            for i in range(nx + 1):
                u = (i / nx) * 2 - 1  # -1..1 across width
                ang = u * 0.95
                reach = 0.145 * v * (1 - 0.18 * u * u)
                wx = (0.215 + reach * 0.28) * math.sin(ang)
                wy_base = -0.21 * math.cos(ang) - reach * math.cos(ang * 0.6)
                wz = hz + 0.056 - 0.026 * v - 0.032 * (u * u) * (0.4 + 0.6 * v)
                wy = 0.02 - wy_base if back else 0.01 + wy_base
                if back:
                    wz += 0.012
                th = 0.009 * (1 - 0.35 * v)
                tr.append(bm.verts.new((wx, wy, wz + th * 0.5)))
                br.append(bm.verts.new((wx, wy, wz - th * 0.5)))
            top_g.append(tr)
            bot_g.append(br)
        for j in range(ny):
            for i in range(nx):
                bm.faces.new((top_g[j][i], top_g[j][i + 1], top_g[j + 1][i + 1], top_g[j + 1][i]))
                bm.faces.new((bot_g[j][i], bot_g[j + 1][i], bot_g[j + 1][i + 1], bot_g[j][i + 1]))
        for i in range(nx):
            bm.faces.new((top_g[-1][i], bot_g[-1][i], bot_g[-1][i + 1], top_g[-1][i + 1]))
            bm.faces.new((top_g[0][i + 1], bot_g[0][i + 1], bot_g[0][i], top_g[0][i]))
        for j in range(ny):
            bm.faces.new((top_g[j][0], bot_g[j][0], bot_g[j + 1][0], top_g[j + 1][0]))
            bm.faces.new((top_g[j + 1][-1], bot_g[j + 1][-1], bot_g[j][-1], top_g[j][-1]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        from_bm(f"{pre}_brim", bm, HAT, grp)

    hats = ["none", "cap", "beanie", "bucket", "tuque", "crown", "backCap", "cowboy", "topHat", "party", "chef", "viking",
            "pirate", "hardHat", "propeller", "catEars", "sombrero", "wizard", "beret", "headband"]
    for name in hats:
        manifest["hat"].append(name)
        pre = f"hat_{name}"
        grp = empty(pre, (0, 0, 0), head)
        if name == "cap":
            wear_cap(pre, grp)
        elif name == "backCap":
            wear_cap(pre, grp, back=True)
        elif name == "beanie":
            # Smooth ribbed dome + thick folded knit cuff (rotate around HEAD_C, not world origin!) — NO pompom (that is the tuque's mark)
            lathe(f"{pre}_dome", [(0.04, 0.24, 0.23), (0.13, 0.23, 0.22), (0.205, 0.188, 0.178), (0.252, 0.105, 0.1), (0.27, 0.0)], HAT, grp, seg=26,
                  M=T((0, 0.014, hz)) @ R((-0.08, 0, 0)), wave=lambda a, z: 1 + 0.014 * math.cos(24 * a), caps=(False, False))
            lathe(f"{pre}_cuff", [(hz - 0.004, 0.244, 0.234), (hz + 0.01, 0.254, 0.244), (hz + 0.056, 0.256, 0.246), (hz + 0.068, 0.242, 0.232)], HAT2W, grp, seg=26,
                  M=T((0, 0.012, 0)), wave=lambda a, z: 1 + 0.018 * math.cos(24 * a), caps=(True, False))
        elif name == "bucket":
            # Sloped bucket crown clearing the skull/hair top cleanly + stitched band + angled brim
            lathe(f"{pre}_crown", [(hz + 0.04, 0.224, 0.214), (hz + 0.155, 0.205, 0.195), (hz + 0.228, 0.176, 0.168), (hz + 0.242, 0.155, 0.148), (hz + 0.245, 0.0)], HAT, grp, seg=26, M=T((0, 0.01, 0)), caps=(False, False))
            disc(f"{pre}_brim", 0.218, 0.335, hz + 0.045, HAT, grp, lift=lambda a, r: -0.58 * (r - 0.218) - 0.01 * math.sin(a), seg=26, rings=3, thick=0.009)
            lathe(f"{pre}_band", [(hz + 0.048, 0.228, 0.218), (hz + 0.082, 0.224, 0.214)], HAT2I, grp, seg=26, M=T((0, 0.01, 0)), caps=(False, False))
        elif name == "tuque":
            # Curved drooping winter stocking cap + thick plush rolled cuff + tip pompom
            spine = [(0, 0.012, hz + 0.055), (0, 0.03, hz + 0.15), (0, 0.075, hz + 0.245), (0, 0.145, hz + 0.315), (0, 0.225, hz + 0.335)]
            rads = [(0.236, 0.226), (0.202, 0.194), (0.142, 0.138), (0.075, 0.075), (0.0, 0.0)]
            wear_curved_lathe(f"{pre}_cone", spine, rads, HAT, grp, seg=26, wave=lambda a, u: 1 + 0.015 * math.cos(20 * a))
            lathe(f"{pre}_rim", [(hz + 0.024, 0.238, 0.228), (hz + 0.045, 0.256, 0.246), (hz + 0.086, 0.256, 0.246), (hz + 0.105, 0.234, 0.224)], HAT2W, grp, seg=26, M=T((0, 0.012, 0)), wave=lambda a, z: 1 + 0.016 * math.cos(20 * a), caps=(True, False))
            wear_pompom(f"{pre}_pompom", (0, 0.232, hz + 0.335), 0.054, HAT2W, grp)
        elif name == "crown":
            # Royal flared circlet sitting cleanly on hair + plush velvet inner cap + 5 trefoil finials + bezel gems
            lathe(f"{pre}_band", [(hz + 0.145, 0.164, 0.158), (hz + 0.168, 0.17, 0.164), (hz + 0.202, 0.184, 0.178)], GOLD, grp, seg=25, M=T((0, 0.01, 0)), caps=(True, False))
            ellip(f"{pre}_cushion", (0.156, 0.15, 0.065), (0, 0.01, hz + 0.188), HAT, grp, seg=18, rings=8, keep=lambda c: c.z > -0.1)
            for j in range(5):
                a = j / 5 * 2 * math.pi
                cx, cy = math.sin(a) * 0.18, 0.01 + math.cos(a) * 0.174
                c = Vector((cx, cy, hz + 0.198))
                lathe(f"{pre}_point{j}", [(0, 0.036), (0.045, 0.018), (0.072, 0.0)], GOLD, grp, seg=8, M=T(c) @ R((-0.14 * math.cos(a), 0.14 * math.sin(a), 0)), caps=(False, False))
                ellip(f"{pre}_orb{j}", (0.014, 0.014, 0.014), c + Vector((math.sin(a) * 0.01, math.cos(a) * 0.01, 0.074)), GOLD, grp, seg=8, rings=6)
                ga = a + math.pi / 5
                gx, gy = math.sin(ga) * 0.172, 0.01 + math.cos(ga) * 0.166
                ellip(f"{pre}_gem{j}", (0.018, 0.009, 0.018), (gx, gy, hz + 0.174), HAT, grp, seg=8, rings=6, rot=(0, 0, -ga))
        elif name == "cowboy":
            # Cattleman pinch crown (center valley + twin front side dents), curled rolled brim, braided band + buckle
            def cowboy_wave(a, z):
                dz = max(0.0, (z - hz - 0.15) / 0.1)
                center_crease = 0.11 * (math.sin(a) ** 2) * dz
                side_pinch = 0.1 * max(0.0, -math.sin(a)) * (abs(math.cos(a)) ** 2) * dz
                return 1 - center_crease - side_pinch
            lathe(f"{pre}_crown", [(hz + 0.04, 0.222, 0.212), (hz + 0.14, 0.208, 0.198), (hz + 0.215, 0.185, 0.175), (hz + 0.245, 0.14, 0.132), (hz + 0.25, 0.0)], HAT, grp, seg=28, M=T((0, 0.01, 0)), caps=(False, False), wave=cowboy_wave)
            disc(f"{pre}_brim", 0.214, 0.375, hz + 0.052, HAT, grp, lift=lambda a, r: 0.9 * (r - 0.214) ** 1.7 * (0.35 + 1.45 * math.cos(a) ** 2) - 0.025 * max(0.0, -math.sin(a)) * (r - 0.214) / 0.16, seg=28, rings=3, thick=0.01)
            ring(f"{pre}_band", 1.0, 0.011, (0, 0.01, hz + 0.068), HAT2I, grp, n=26, scale=(0.222, 0.212))
            rbox(f"{pre}_buckle", (0.036, 0.012, 0.026), (0, -0.205, hz + 0.068), GOLD, grp, b=0.3, seg=1)
        elif name == "topHat":
            # Bell-flared Victorian stovepipe + curled brim + wide ribbon band with neat side bow
            disc(f"{pre}_brim", 0.198, 0.305, hz + 0.075, HAT, grp, lift=lambda a, r: 0.7 * (r - 0.198) ** 1.8 * (0.5 + 1.2 * math.cos(a) ** 2), seg=28, rings=3, thick=0.01)
            lathe(f"{pre}_tube", [(hz + 0.055, 0.2, 0.192), (hz + 0.18, 0.18, 0.173), (hz + 0.34, 0.208, 0.198), (hz + 0.365, 0.205, 0.195), (hz + 0.362, 0.0)], HAT, grp, seg=28, M=T((0, 0.01, 0)), caps=(False, False))
            lathe(f"{pre}_band", [(hz + 0.082, 0.198, 0.19), (hz + 0.132, 0.191, 0.183)], HAT2A, grp, seg=26, M=T((0, 0.01, 0)), wave=lambda a, z: 1.025, caps=(False, False))
            rbox(f"{pre}_bow", (0.014, 0.044, 0.028), (-0.195, -0.02, hz + 0.106), HAT2A, grp, b=0.35, seg=1, rot=(0, 0, -0.2))
        elif name == "party":
            # Festive tilted cone seated clearly above hair with ruffled frill rim, polka dots, pompom, and chin elastic
            tilt = T((0.025, 0.005, hz + 0.135)) @ R((0, 0.18, 0))
            lathe(f"{pre}_cone", [(0, 0.125), (0.265, 0.0)], HAT, grp, seg=22, M=tilt, caps=(True, False))
            ring(f"{pre}_frill", 0.126, 0.016, (0, 0, 0.008), HAT2W, grp, n=18, minor=5)
            bpy.data.objects[f"{pre}_frill"].data.transform(tilt)
            for k in range(6):
                h = 0.05 + 0.032 * (k % 3) + 0.028 * (k // 3)
                a = k * 2.1
                rr = 0.125 * (1 - h / 0.265) + 0.001
                ellip(f"{pre}_dot{k}", (0.015, 0.015, 0.015), tilt @ Vector((rr * math.cos(a), rr * math.sin(a), h)), HAT2W, grp, seg=8, rings=4)
            wear_pompom(f"{pre}_pompom", tilt @ Vector((0, 0, 0.272)), 0.038, HAT2A, grp)
            tube(f"{pre}_elastic", [(-0.085, 0.0, hz + 0.14), (-0.2, -0.04, hz - 0.03), (-0.1, -0.13, hz - 0.18), (0.0, -0.15, hz - 0.2), (0.1, -0.13, hz - 0.18), (0.2, -0.04, hz - 0.03), (0.135, 0.0, hz + 0.13)], 0.0028, HAT2I, grp, res=2)
        elif name == "chef":
            # Structured tall headband + billowing multi-pleated toque cloud crown
            lathe(f"{pre}_band", [(hz + 0.035, 0.222, 0.212), (hz + 0.135, 0.226, 0.216)], HAT, grp, seg=26, M=T((0, 0.01, 0)), caps=(False, False))
            ring(f"{pre}_seam", 1.0, 0.007, (0, 0.01, hz + 0.135), HAT, grp, n=26, scale=(0.228, 0.218))
            lathe(f"{pre}_puff", [(hz + 0.132, 0.222, 0.212), (hz + 0.19, 0.268, 0.258), (hz + 0.275, 0.262, 0.252), (hz + 0.325, 0.18, 0.172), (hz + 0.34, 0.0)], HAT, grp, seg=32, M=T((0, 0.01, 0)),
                  wave=lambda a, z: 1 + 0.055 * abs(math.sin(7 * a)) * min(1.0, max(0.0, (z - hz - 0.13) / 0.1)), caps=(False, False))
        elif name == "viking":
            # Spangenhelm segmented steel dome + riveted gold brow & cross bands + flanged curved horns
            ellip(f"{pre}_dome", (0.236, 0.228, 0.21), (0, 0.01, hz + 0.042), HAT, grp, seg=28, rings=14, keep=lambda c: c.z > -0.06)
            lathe(f"{pre}_band", [(hz + 0.025, 0.242, 0.234), (hz + 0.058, 0.242, 0.234)], GOLD, grp, seg=26, M=T((0, 0.01, 0)), caps=(False, False))
            for k in range(8):
                a = k * math.pi / 4
                ellip(f"{pre}_rivet{k}", (0.007,) * 3, (math.cos(a) * 0.243, 0.01 + math.sin(a) * 0.235, hz + 0.042), GOLD, grp, seg=6, rings=4)
            wear_ribbon(f"{pre}_ridge", [(0, -0.224, hz + 0.055), (0, -0.17, hz + 0.185), (0, 0.01, hz + 0.254), (0, 0.18, hz + 0.185), (0, 0.244, hz + 0.055)], 0.026, 0.012, GOLD, grp, up=(0, 1, 0))
            wear_ribbon(f"{pre}_cross", [(-0.236, 0.01, hz + 0.055), (-0.17, 0.01, hz + 0.185), (0, 0.01, hz + 0.254), (0.17, 0.01, hz + 0.185), (0.236, 0.01, hz + 0.055)], 0.022, 0.01, GOLD, grp, up=(0, 1, 0))
            for side in (-1, 1):
                ring(f"{pre}_collar{side}", 0.036, 0.011, (side * 0.205, 0.01, hz + 0.105), GOLD, grp, rot=(0, side * 1.15, 0), n=12, minor=4)
                spine = [(side * 0.195, 0.01, hz + 0.1), (side * 0.285, -0.005, hz + 0.145), (side * 0.335, -0.025, hz + 0.235), (side * 0.315, -0.045, hz + 0.325), (side * 0.265, -0.06, hz + 0.365)]
                wear_curved_lathe(f"{pre}_horn{side}", spine, [0.036, 0.031, 0.021, 0.011, 0.0], HAT2H, grp, seg=12)
        elif name == "pirate":
            # Folded tricorn with gold brim piping and crisp skull-and-crossbones badge
            lathe(f"{pre}_crown", [(hz + 0.04, 0.222, 0.212), (hz + 0.16, 0.208, 0.198), (hz + 0.225, 0.175, 0.166), (hz + 0.245, 0.0)], HAT, grp, seg=26, M=T((0, 0.01, 0)), caps=(False, False))
            tri_lift = lambda a, r: ((r - 0.21) / 0.13) ** 1.15 * 0.125 * (1 - 0.88 * max(0.0, math.cos(3 * (a + math.pi / 2))))
            disc(f"{pre}_brim", 0.21, 0.34, hz + 0.055, HAT, grp, lift=tri_lift, seg=30, rings=3, thick=0.01)
            pts_trim = [(0.34 * math.cos(2 * math.pi * k / 30), 0.01 + 0.34 * math.sin(2 * math.pi * k / 30), hz + 0.06 + tri_lift(2 * math.pi * k / 30, 0.34)) for k in range(30)]
            tube(f"{pre}_trim", pts_trim, 0.006, GOLD, grp, cyclic=True, res=1)
            ellip(f"{pre}_skull", (0.028, 0.012, 0.026), (0, -0.216, hz + 0.155), HAT2W, grp, seg=12, rings=8, rot=(0.25, 0, 0))
            rbox(f"{pre}_jaw", (0.024, 0.012, 0.014), (0, -0.218, hz + 0.132), HAT2W, grp, b=0.3, seg=1, rot=(0.25, 0, 0))
            for side in (-1, 1):
                tube(f"{pre}_bone{side}", [(-side * 0.042, -0.212, hz + 0.118), (side * 0.042, -0.222, hz + 0.178)], 0.0055, HAT2W, grp, res=1)
        elif name == "hardHat":
            # Authentic construction helmet: sloped shell, crisp front peak visor, raised top+side stiffening ribs
            lathe(f"{pre}_dome", [(hz + 0.032, 0.238, 0.228), (hz + 0.12, 0.23, 0.22), (hz + 0.2, 0.185, 0.175), (hz + 0.25, 0.1, 0.095), (hz + 0.265, 0.0)], HAT, grp, seg=28, M=T((0, 0.01, 0)), caps=(False, False))
            wear_ribbon(f"{pre}_ridge", [(0, -0.215, hz + 0.09), (0, -0.15, hz + 0.228), (0, 0.01, hz + 0.275), (0, 0.16, hz + 0.228), (0, 0.235, hz + 0.09)], 0.036, 0.016, HAT, grp, up=(0, 1, 0))
            for side in (-1, 1):
                wear_ribbon(f"{pre}_srib{side}", [(side * 0.11, -0.18, hz + 0.08), (side * 0.09, -0.12, hz + 0.21), (side * 0.07, 0.01, hz + 0.255)], 0.016, 0.01, HAT, grp, up=(0, 1, 0))
            disc(f"{pre}_brim", 0.232, lambda a: 0.262 + 0.075 * max(0.0, -math.sin(a)) ** 2.2, hz + 0.032, HAT, grp, lift=lambda a, r: -0.18 * (r - 0.232), seg=26, rings=2, thick=0.009)
        elif name == "propeller":
            # Multi-panel beanie dome + contrast seams + short front bill + brass stalk & twisted airfoil blades
            lathe(f"{pre}_dome", [(hz + 0.04, 0.238, 0.228), (hz + 0.15, 0.205, 0.195), (hz + 0.22, 0.125, 0.12), (hz + 0.25, 0.0)], HAT, grp, seg=28, M=T((0, 0.01, 0)), caps=(False, False))
            for k in range(4):
                a = k * math.pi / 2 + math.pi / 4
                tube(f"{pre}_seam{k}", [(math.cos(a) * 0.238, 0.01 + math.sin(a) * 0.228, hz + 0.045), (math.cos(a) * 0.202, 0.01 + math.sin(a) * 0.192, hz + 0.155), (0, 0.01, hz + 0.25)], 0.005, HAT2A, grp, res=2)
            # Short colorful front peak bill
            disc(f"{pre}_bill", 0.224, lambda a: 0.224 + 0.092 * max(0.0, -math.sin(a)) ** 2.2, hz + 0.048, HAT2A, grp, lift=lambda a, r: -0.08 * (r - 0.224), seg=24, rings=2, thick=0.008)
            tube(f"{pre}_stalk", [(0, 0.01, hz + 0.24), (0, 0.01, hz + 0.315)], 0.008, METAL, grp, res=2)
            ellip(f"{pre}_hub", (0.02, 0.02, 0.015), (0, 0.01, hz + 0.32), HAT2A, grp, seg=10, rings=6)
            blade_prof = [(-0.165, -0.012), (-0.1, -0.028), (0.0, -0.014), (0.1, -0.028), (0.165, -0.012), (0.165, 0.012), (0.1, 0.028), (0.0, 0.014), (-0.1, 0.028), (-0.165, 0.012)]
            for k, m_ in enumerate((HAT2A, HAT2W)):
                wear_poly(f"{pre}_blade{k}", blade_prof, -0.004, 0.004, m_, grp, M=T((0, 0.01, hz + 0.32)) @ R((0, 0, 0.45 + k * math.pi / 2)) @ R((0.22 * (-1) ** k, 0, 0)), smooth=True)
        elif name == "catEars":
            # Sleek padded headband + upright forward-facing plump cat ears with pink inner fluff
            wear_ribbon(f"{pre}_band", [(-0.208, 0.0, hz - 0.005), (-0.18, 0.004, hz + 0.14), (0, 0.01, hz + 0.225), (0.18, 0.004, hz + 0.14), (0.208, 0.0, hz - 0.005)], 0.02, 0.009, HAT, grp, up=(0, 1, 0))
            ear = [(-0.056, 0.0), (0.056, 0.0), (0.042, 0.048), (0.012, 0.095), (0.0, 0.1), (-0.012, 0.095), (-0.042, 0.048)]
            for side in (-1, 1):
                M = T((side * 0.118, -0.015, hz + 0.185)) @ R((-0.18, side * 0.36, -side * 0.1)) @ R((math.pi / 2, 0, 0))
                loft(f"{pre}_ear{side}", ear, [(-0.014, 0.85), (0.0, 1.0), (0.014, 0.85)], HAT, grp, M=M)
                loft(f"{pre}_inner{side}", ear, [(0.01, 0.62, 0, 0.012), (0.017, 0.52, 0, 0.014)], TONGUE, grp, M=M)
        elif name == "sombrero":
            # Tall conical indented crown + sweeping curled brim + braided zigzag trim + chin cord
            lathe(f"{pre}_crown", [(hz + 0.05, 0.214), (hz + 0.19, 0.178), (hz + 0.305, 0.125), (hz + 0.335, 0.075), (hz + 0.315, 0.0)], HAT, grp, seg=26, M=T((0, 0.01, 0)), caps=(False, False))
            disc(f"{pre}_brim", 0.208, 0.47, hz + 0.058, HAT, grp, lift=lambda a, r: 0.95 * max(0.0, r - 0.29) ** 2 - 0.14 * (r - 0.208) * (1 - min(1.0, (r - 0.208) / 0.09)), seg=26, rings=3, thick=0.01)
            ring(f"{pre}_rim", 0.47, 0.016, (0, 0.01, hz + 0.064 + 0.95 * 0.18 ** 2), HAT2A, grp, n=26, minor=5)
            lathe(f"{pre}_band", [(hz + 0.095, 0.208), (hz + 0.155, 0.192)], HAT2A, grp, seg=26, M=T((0, 0.01, 0)), wave=lambda a, z: 1.02 + 0.025 * math.sin(10 * a + 50 * z), caps=(False, False))
            ring(f"{pre}_trim", 0.34, 0.009, (0, 0.01, hz + 0.068 + 0.95 * 0.05 ** 2), HAT2A, grp, n=26, minor=4)
        elif name == "wizard":
            # Floppy wide brim + curved wrinkled S-bend wizard cone + cinched sash with gold buckle + embossed stars
            disc(f"{pre}_brim", 0.175, 0.365, hz + 0.06, HAT, grp, lift=lambda a, r: -0.22 * max(0.0, r - 0.205) ** 1.4 + 0.015 * math.sin(3 * a) * max(0.0, r - 0.22) / 0.15, seg=28, rings=3, thick=0.009)
            spine = [(0, 0.01, hz + 0.05), (0, 0.015, hz + 0.17), (-0.01, 0.03, hz + 0.29), (0.035, 0.075, hz + 0.42), (0.11, 0.15, hz + 0.51), (0.16, 0.21, hz + 0.52)]
            rads = [0.218, 0.175, 0.122, 0.068, 0.025, 0.0]
            wear_curved_lathe(f"{pre}_cone", spine, rads, HAT, grp, seg=24, wave=lambda a, u: 1 + 0.035 * math.sin(18 * u) * max(0.0, 1 - abs(u - 0.5) * 1.8))
            ring(f"{pre}_band", 0.208, 0.014, (0, 0.012, hz + 0.08), HAT2A, grp, n=26, minor=5)
            rbox(f"{pre}_buckle", (0.032, 0.014, 0.028), (0, -0.2, hz + 0.082), GOLD, grp, b=0.3, seg=1)
            for k, (az, h) in enumerate(((0.35, 0.17), (-0.65, 0.25), (1.35, 0.31), (-0.15, 0.35))):
                rr = 0.205 * (1 - (h - 0.05) / 0.35) * 0.96 + 0.01
                star = [((0.024 if j % 2 == 0 else 0.01) * math.cos(math.pi / 2 + j * math.pi / 5), (0.024 if j % 2 == 0 else 0.01) * math.sin(math.pi / 2 + j * math.pi / 5)) for j in range(10)]
                ang = -math.pi / 2 + az
                loft(f"{pre}_star{k}", star, [(-0.003, 1.0), (0.003, 1.0)], GOLD, grp, M=T((rr * math.cos(ang), 0.015 + rr * math.sin(ang), hz + h)) @ R((0, 0, az)) @ R((math.pi / 2, 0, 0)))
        elif name == "beret":
            # Softly draped asymmetric beret tilted stylishly around HEAD_C + crisp dark leather headband + top stem
            ellip(f"{pre}_body", (0.252, 0.244, 0.078), (0.038, 0.022, hz + 0.152), HAT, grp, seg=26, rings=12, rot=(0.06, 0.26, 0),
                  deform=lambda c: Vector((c.x, c.y, c.z * (1 + 0.12 * math.sin(5 * math.atan2(c.y, c.x)) * (1 - abs(c.z))))))
            lathe(f"{pre}_band", [(0.088, 0.222, 0.212), (0.122, 0.218, 0.208)], HAT2I, grp, seg=24, M=T((0.01, 0.01, hz)) @ R((0.06, 0.16, 0)), caps=(False, False))
            tube(f"{pre}_nub", [(0.058, 0.022, hz + 0.222), (0.068, 0.024, hz + 0.258)], 0.007, HAT, grp, res=2)
        elif name == "headband":
            # Wide sculpted athletic/knotted fabric headband rotated cleanly around HEAD_C
            lathe(f"{pre}_band", [(0.045, 0.232, 0.22), (0.068, 0.238, 0.226), (0.092, 0.232, 0.22)], HAT, grp, seg=26, M=T((0, 0.012, hz)) @ R((-0.16, 0, 0)), caps=(False, False))
            ring(f"{pre}_stripe", 1.0, 0.0055, (0, 0.012, hz + 0.068), HAT2W, grp, n=26, minor=4, rot=(-0.16, 0, 0), scale=(0.239, 0.227))
            ellip(f"{pre}_knot", (0.028, 0.014, 0.02), (0, -0.205, hz + 0.078), HAT, grp, seg=10, rings=6, rot=(-0.16, 0, 0))

    # --- glasses (`frame` colour; `lens_*` lenses follow the optional lens colour): lens shape always matches its rim, except the boxed joke pair
    gz = EYE_Z
    GO = 0.022  # how far in front of the face the frame sits

    def gM(side, dx=0.0, dz=0.0, out=GO):
        """Frame space at one eye: u along x (outer side positive after mirroring), v up, w out of the face."""
        p, r = surf(side * EYE_X + dx, gz + dz, out)
        return T(p) @ R((0, 0, r[2])) @ R((math.pi / 2, 0, 0))

    def mirror(pts, side):
        out = [(u * side, v) for u, v in pts]
        return out if side > 0 else out[::-1]

    def rim(name, pts, M, r, material, grp):
        tube(name, [M @ Vector((u, v, 0)) for u, v in pts], r, material, grp, cyclic=True, res=1)

    def lens(name, pts, M, material, grp, k=0.98, thick=0.004):
        loft(name, [(u * k, v * k) for u, v in pts], [(-thick / 2, 1.0), (thick / 2, 1.0)], material, grp, M=M)

    def temples(pre, grp, side, M, edge, dz=0.0, width=0.009, thick=0.005, material=FRAME, ribbon=True):
        """Contoured temple arms with corner endpiece lug, hugging over and hooking behind the ear."""
        p0 = M @ Vector((side * edge, dz, 0))
        p1 = Vector((side * (edge + 0.085), p0.y + 0.032, HEAD_C.z + gz + dz + 0.008))
        p2 = Vector((side * 0.208, -0.025, HEAD_C.z + gz + dz + 0.022))
        p3 = Vector((side * 0.208, 0.024, HEAD_C.z + gz + dz + 0.02))
        p4 = Vector((side * 0.204, 0.05, HEAD_C.z + gz + dz - 0.014))
        if ribbon:
            wear_ribbon(f"{pre}_arm{side}", [p0, p1, p2, p3, p4], width, thick, material, grp, up=(0, 0, 1), taper=[1.1, 1.0, 0.9, 0.75, 0.55])
        else:
            tube(f"{pre}_arm{side}", [p0, p1, p2, p3, p4], width * 0.5, material, grp, res=2)

    def bridge(pre, grp, r=0.005, material=FRAME, lift=0.015, half=0.026):
        tube(f"{pre}_bridge", [face_pt(-half, gz + lift * 0.5, GO), face_pt(0, gz + lift, GO + 0.004), face_pt(half, gz + lift * 0.5, GO)], r, material, grp, res=2)

    def heart(s, n=24):
        pts = [(16 * math.sin(t) ** 3, 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)) for t in [2 * math.pi * k / n for k in range(n)]]
        return [(x * s / 16, (y + 2) * s / 16) for x, y in pts][::-1]

    def star5(ro, ri):
        return [((ro if j % 2 == 0 else ri) * math.cos(math.pi / 2 + j * math.pi / 5), (ro if j % 2 == 0 else ri) * math.sin(math.pi / 2 + j * math.pi / 5)) for j in range(10)]

    def aviator(w, h):
        return [(u + 0.22 * w * max(0.0, -v / h) * (1 if u > 0 else 0.4), v * (1.3 if v < 0 else 1.0)) for u, v in superellipse(w, h, 2.3, 22)]

    def cat_eye(w, h):
        return [(u, v + 0.62 * h * max(0.0, u / w) ** 1.8 * (1 if v > 0 else 0.25)) for u, v in superellipse(w, h, 2.6, 22)]

    def wear_wrap_shield(name, z_lo_fn, z_hi_fn, rx, ry, ang_max, thick, material, grp, seg=24):
        """Curved front wraparound shield around HEAD_C (-Y is front) with custom upper/lower profiles."""
        bm = bmesh.new()
        f_lo, f_hi, b_lo, b_hi = [], [], [], []
        for i in range(seg + 1):
            u = (i / seg) * 2 - 1  # -1..1
            a = -math.pi / 2 + u * ang_max
            ca, sa = math.cos(a), math.sin(a)
            zl, zh = HEAD_C.z + gz + z_lo_fn(u), HEAD_C.z + gz + z_hi_fn(u)
            f_lo.append(bm.verts.new(((rx + thick * 0.5) * ca, (ry + thick * 0.5) * sa, zl)))
            f_hi.append(bm.verts.new(((rx + thick * 0.5) * ca, (ry + thick * 0.5) * sa, zh)))
            b_lo.append(bm.verts.new(((rx - thick * 0.5) * ca, (ry - thick * 0.5) * sa, zl)))
            b_hi.append(bm.verts.new(((rx - thick * 0.5) * ca, (ry - thick * 0.5) * sa, zh)))
        for i in range(seg):
            bm.faces.new((f_lo[i], f_lo[i + 1], f_hi[i + 1], f_hi[i]))
            bm.faces.new((b_hi[i], b_hi[i + 1], b_lo[i + 1], b_lo[i]))
            bm.faces.new((f_hi[i], f_hi[i + 1], b_hi[i + 1], b_hi[i]))
            bm.faces.new((b_lo[i], b_lo[i + 1], f_lo[i + 1], f_lo[i]))
        bm.faces.new((f_lo[0], f_hi[0], b_hi[0], b_lo[0]))
        bm.faces.new((b_lo[-1], b_hi[-1], f_hi[-1], f_lo[-1]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return from_bm(name, bm, material, grp)

    glasses = ["none", "round", "square", "shades", "visor", "boxed", "wire", "aviator", "slim", "cyber", "heart", "star",
               "paper3d", "monocle", "nerd", "goggles", "pixel", "steampunk", "catEye"]
    for name in glasses:
        manifest["glasses"].append(name)
        pre = f"glasses_{name}"
        grp = empty(pre, (0, 0, 0), head)
        if name == "none":
            continue
        if name == "visor":
            # Sleek wraparound curved shield (front only, NOT 360 around skull) + sculpted brow rim + tapered temples
            ang_m = 1.06
            rx, ry = 0.228, 0.218
            wear_wrap_shield(f"{pre}_shield", lambda u: -0.028 + 0.018 * math.exp(-(u / 0.25) ** 2) + 0.01 * u * u,
                             lambda u: 0.036 - 0.008 * u * u, rx, ry, ang_m, 0.005, LENS, grp, seg=24)
            brow_pts = [Vector((0.23 * math.cos(-math.pi / 2 + u * ang_m), 0.22 * math.sin(-math.pi / 2 + u * ang_m), HEAD_C.z + gz + 0.038 - 0.008 * u * u)) for u in [(-1 + 2 * i / 12) for i in range(13)]]
            wear_ribbon(f"{pre}_brow", brow_pts, 0.012, 0.01, FRAME, grp, up=(0, 0, 1))
            rbox(f"{pre}_nosepad", (0.022, 0.012, 0.014), HEAD_C + Vector((0, -0.214, gz - 0.006)), FRAME, grp, b=0.3, seg=1)
            for side in (-1, 1):
                end_a = -math.pi / 2 + side * ang_m
                temples(pre, grp, side, T((0.228 * math.cos(end_a), 0.218 * math.sin(end_a), HEAD_C.z + gz + 0.024)), 0.0, dz=0.0, width=0.013, thick=0.006, material=FRAME)
            continue
        if name == "cyber":
            # Futuristic angular wraparound neon visor with heavy sculpted cyber brow bar, nose bridge, and cyber earpods
            ang_m = 1.08
            rx, ry = 0.23, 0.22
            wear_wrap_shield(f"{pre}_lens", lambda u: -0.024 + 0.02 * math.exp(-(u / 0.2) ** 2) + 0.012 * abs(u),
                             lambda u: 0.028 - 0.008 * abs(u), rx, ry, ang_m, 0.005, NEON, grp, seg=20)
            brow_pts = [Vector((0.232 * math.cos(-math.pi / 2 + u * ang_m), 0.222 * math.sin(-math.pi / 2 + u * ang_m), HEAD_C.z + gz + 0.031 - 0.008 * abs(u))) for u in [(-1 + 2 * i / 10) for i in range(11)]]
            wear_ribbon(f"{pre}_brow", brow_pts, 0.014, 0.011, FRAME, grp, up=(0, 0, 1))
            for side in (-1, 1):
                end_a = -math.pi / 2 + side * ang_m
                p_end = Vector((0.23 * math.cos(end_a), 0.22 * math.sin(end_a), HEAD_C.z + gz + 0.015))
                wear_ribbon(f"{pre}_arm{side}", [p_end, Vector((side * 0.216, -0.04, HEAD_C.z + gz + 0.015)), Vector((side * 0.216, 0.025, HEAD_C.z + gz + 0.012))], 0.018, 0.009, FRAME, grp, up=(0, 0, 1))
                rbox(f"{pre}_pod{side}", (0.018, 0.042, 0.036), (side * 0.218, -0.005, HEAD_C.z + gz + 0.012), FRAME, grp, b=0.35, seg=1)
            continue
        if name == "goggles":
            # Flight goggles: TWO ROUND lenses in a chunky padded band, a vent valve on the top of each, and a head strap
            g_pts = superellipse(0.047, 0.047, 2.0, 20)
            for side in (-1, 1):
                M = gM(side)
                wear_rim_band(f"{pre}_rim{side}", g_pts, 0.012, 0.009, FRAME, grp, M=M, smooth=False)
                lens(f"{pre}_lens{side}", g_pts, M, MIRROR, grp, k=1.0, thick=0.004)
                ellip(f"{pre}_valve{side}", (0.009, 0.009, 0.011), M @ Vector((0, 0.046, 0)), METAL, grp, seg=8, rings=4)
            # padded band joining the two lenses across the nose
            for bx in (-0.012, 0.012):
                rbox(f"{pre}_band{bx}", (0.014, 0.012, 0.052), face_pt(bx, gz, GO), FRAME, grp, b=0.4, seg=1)
            lathe(f"{pre}_strap", [(gz - 0.016, 0.218, 0.208), (gz + 0.016, 0.218, 0.208)], INK, grp, seg=22, M=T(HEAD_C), caps=(False, False))
            for sx in (-1, 1):
                rbox(f"{pre}_end{sx}", (0.018, 0.032, 0.095), (0.234 * math.cos(-math.pi / 2 + sx * 0.9), 0.224 * math.sin(-math.pi / 2 + sx * 0.9), HEAD_C.z + gz), FRAME, grp, b=0.35, seg=1, rot=(0, 0, sx * 0.7))
            continue
        if name == "paper3d":
            # Folded flat cardboard frames with notched nose cutout, red (left) & cyan (right) lenses, folded cardstock arms
            rect_in = [(-0.043, -0.026), (0.043, -0.026), (0.043, 0.026), (-0.043, 0.026)]
            for side in (-1, 1):
                M = T(face_pt(side * EYE_X, gz, GO + 0.002)) @ R((0, 0, -side * 0.1)) @ R((math.pi / 2, 0, 0))
                wear_rim_band(f"{pre}_card{side}", rect_in, 0.015, 0.0045, WHITE, grp, M=M, smooth=False)
                lens(f"{pre}_lens{side}", rect_in, M, RED3D if side < 0 else BLUE3D, grp, k=1.01, thick=0.003)
                # Folded wide flat cardboard temple arm with crisp front hinge fold and bent ear hook
                p_hinge = M @ Vector((side * 0.058, 0.004, 0))
                p_ear = Vector((side * 0.21, 0.01, HEAD_C.z + gz + 0.014))
                p_bend = Vector((side * 0.21, 0.052, HEAD_C.z + gz - 0.018))
                wear_ribbon(f"{pre}_arm{side}", [p_hinge, Vector((side * 0.185, p_hinge.y + 0.02, HEAD_C.z + gz + 0.006)), p_ear, p_bend], 0.022, 0.0045, WHITE, grp, up=(0, 0, 1), taper=[1.0, 0.95, 0.78, 0.55])
            # Flush notched cardboard bridge connecting left/right frames
            br_pts = [(-0.026, -0.018), (-0.014, 0.006), (0.014, 0.006), (0.026, -0.018), (0.026, 0.041), (-0.026, 0.041)]
            wear_poly(f"{pre}_bridge", br_pts, -0.0022, 0.0022, WHITE, grp, M=T(face_pt(0, gz, GO + 0.004)) @ R((math.pi / 2, 0, 0)), smooth=False)
            continue
        if name == "pixel":
            # Crisp 8-bit stepped shades with stepped pixel bridge, diagonal pixel glints, and stepped pixel temples
            bm = bmesh.new()
            px = 0.025
            cells = [(c + 0.5, 0) for c in range(-6, 6)]
            for side in (-1, 1):
                for row, cols in ((1, range(0, 4)), (2, range(0, 4)), (3, range(1, 3))):
                    cells += [(side * (1.5 + c), -row) for c in cols]
            for cx, cz in cells:
                g = bmesh.ops.create_cube(bm, size=px)
                bmesh.ops.transform(bm, matrix=T(face_pt(cx * px, gz + 0.028 + cz * px, GO + 0.006)), verts=g["verts"])
            from_bm(f"{pre}_pixels", bm, FRAME, grp, smooth=False)
            glint = bmesh.new()
            for side in (-1, 1):
                for cx, cz in ((side * 3.5, -1), (side * 2.5, -2)):
                    g = bmesh.ops.create_cube(glint, size=px * 0.6)
                    bmesh.ops.transform(glint, matrix=T(face_pt(cx * px, gz + 0.028 + cz * px, GO + 0.006 + px * 0.5)), verts=g["verts"])
            from_bm(f"{pre}_glint", glint, WHITE, grp, smooth=False)
            for side in (-1, 1):
                temples(pre, grp, side, gM(side, dz=0.022), 0.06, width=0.012, thick=0.006)
            continue
        for side in (-1, 1):
            M = gM(side)
            if name == "monocle":
                if side < 0:
                    continue
                pts = superellipse(0.043, 0.043, 2.0, 20)
                wear_rim_band(f"{pre}_rim", pts, 0.007, 0.007, GOLD, grp, M=M)
                lens(f"{pre}_lens", pts, M, CLEAR, grp)
                ellip(f"{pre}_lug", (0.007, 0.007, 0.007), M @ Vector((0.048, 0, 0)), GOLD, grp, seg=8, rings=4)
                tube(f"{pre}_chain", [M @ Vector((0.048, 0, 0)), face_pt(0.125, -0.06, 0.025), face_pt(0.145, -0.14, 0.022), face_pt(0.155, -0.21, 0.005)], 0.0025, GOLD, grp, res=2)
                continue
            if name == "steampunk":
                Mg = gM(side, out=0.008)
                lathe(f"{pre}_tube{side}", [(0.0, 0.042), (0.026, 0.042), (0.026, 0.032)], METAL, grp, seg=14, M=Mg, caps=(False, False))
                ring(f"{pre}_bezel{side}", 0.042, 0.006, (0, 0, 0), GOLD, grp, n=14, minor=4)
                bpy.data.objects[f"{pre}_bezel{side}"].data.transform(Mg @ T((0, 0, 0.026)))
                for k in range(6):
                    a = k * math.pi / 3
                    ellip(f"{pre}_riv{side}{k}", (0.004, 0.004, 0.004), Mg @ Vector((0.042 * math.cos(a), 0.042 * math.sin(a), 0.031)), GOLD, grp, seg=4, rings=3)
                lathe(f"{pre}_glass{side}", [(0.022, 0.034), (0.025, 0.018), (0.026, 0.0)], AMBER, grp, seg=14, M=Mg, caps=(False, False))
                continue
            if name == "boxed":
                # Upgraded chunky retro square frame with dark rounded inset lenses
                pts_sq = superellipse(0.052, 0.038, 6.0, 20)
                wear_rim_band(f"{pre}_rim{side}", pts_sq, 0.01, 0.008, FRAME, grp, M=M, smooth=False)
                lens(f"{pre}_lens{side}", superellipse(0.046, 0.034, 2.0, 16), M, LENS, grp, k=1.0, thick=0.005)
                temples(pre, grp, side, M, 0.058, width=0.012, thick=0.005)
                continue
            if name == "round":
                pts = superellipse(0.044, 0.044, 2.0, 20)
                wear_rim_band(f"{pre}_rim{side}", pts, 0.0075, 0.006, FRAME, grp, M=M)
                lm, edge, tw = CLEAR, 0.049, 0.009
            elif name == "wire":
                pts, r_, lm, edge, tw = superellipse(0.042, 0.042, 2.0, 20), 0.003, CLEAR, 0.044, 0.005
                rim(f"{pre}_rim{side}", pts, M, r_, FRAME, grp)
                ellip(f"{pre}_pad{side}", (0.003, 0.004, 0.006), M @ Vector((-side * 0.038, -0.005, -0.008)), FRAME, grp, seg=6, rings=4)
            elif name == "square":
                pts = superellipse(0.048, 0.036, 5.0, 20)
                wear_rim_band(f"{pre}_rim{side}", pts, 0.008, 0.006, FRAME, grp, M=M, smooth=False)
                lm, edge, tw = CLEAR, 0.054, 0.009
            elif name == "shades":
                # Wayfarer-style sculpted trapezoid shades with thicker brow + metallic corner pins
                pts = [(u * (1 + 0.1 * max(0.0, v / 0.038)), v) for u, v in superellipse(0.05, 0.036, 5.0, 20)]
                w_var = [0.011 if v > 0 else 0.008 for _, v in pts]
                wear_rim_band(f"{pre}_rim{side}", pts, w_var, 0.0075, FRAME, grp, M=M, smooth=False)
                ellip(f"{pre}_pin{side}", (0.0045, 0.003, 0.0045), M @ Vector((side * 0.054, 0.03, 0.004)), METAL, grp, seg=6, rings=4)
                lm, edge, tw = LENS, 0.056, 0.013
            elif name == "aviator":
                pts = mirror(aviator(0.046, 0.036), side)
                rim(f"{pre}_rim{side}", pts, M, 0.0032, FRAME, grp)
                lm, edge, tw = TINT, 0.048, 0.005
            elif name == "slim":
                M = gM(side, dz=0.003)
                pts = mirror([(u, v - 0.1 * u) for u, v in superellipse(0.048, 0.015, 3.5, 20)], side)
                wear_rim_band(f"{pre}_rim{side}", pts, 0.0055, 0.006, FRAME, grp, M=M)
                lm, edge, tw = LENS, 0.051, 0.009
            elif name == "heart":
                pts = heart(0.048)
                wear_rim_band(f"{pre}_rim{side}", pts, 0.008, 0.0065, FRAME, grp, M=M)
                lm, edge, tw = PINK, 0.052, 0.008
            elif name == "star":
                pts = star5(0.054, 0.025)
                wear_rim_band(f"{pre}_rim{side}", pts, 0.007, 0.006, FRAME, grp, M=M, smooth=False)
                lm, edge, tw = AMBER, 0.055, 0.008
            elif name == "nerd":
                pts = superellipse(0.05, 0.04, 4.5, 20)
                wear_rim_band(f"{pre}_rim{side}", pts, 0.012, 0.008, FRAME, grp, M=M)
                lm, edge, tw = CLEAR, 0.058, 0.011
            else:  # catEye: bold flared upswept brow wings
                pts = mirror(cat_eye(0.05, 0.034), side)
                w_var = [0.007 + 0.007 * max(0.0, v / 0.04) + 0.006 * max(0.0, (side * u) / 0.05) * max(0.0, v / 0.04) for u, v in pts]
                wear_rim_band(f"{pre}_rim{side}", pts, w_var, 0.007, FRAME, grp, M=M)
                ellip(f"{pre}_riv{side}", (0.004, 0.003, 0.004), M @ Vector((side * 0.052, 0.036, 0.004)), METAL, grp, seg=6, rings=4)
                lm, edge, tw = CLEAR, 0.056, 0.009
            lens(f"{pre}_lens{side}", pts, M, lm, grp)
            temples(pre, grp, side, M, edge, width=tw, thick=0.0045)
        if name == "monocle":
            continue
        if name == "steampunk":
            lathe(f"{pre}_strap", [(gz - 0.016, 0.218, 0.208), (gz + 0.016, 0.218, 0.208)], INK, grp, seg=22, M=T(HEAD_C), caps=(False, False))
            bridge(pre, grp, r=0.006, material=GOLD, lift=0.008, half=0.034)
            for sx in (-1, 1):
                rbox(f"{pre}_sbuck{sx}", (0.012, 0.022, 0.038), HEAD_C + Vector((sx * 0.214, -0.02, gz)), GOLD, grp, b=0.3, seg=1)
            continue
        if name == "aviator":
            bridge(pre, grp, r=0.0028, lift=0.012)
            tube(f"{pre}_brow", [face_pt(-0.034, gz + 0.036, GO), face_pt(0, gz + 0.038, GO + 0.004), face_pt(0.034, gz + 0.036, GO)], 0.0028, FRAME, grp, res=2)
        elif name == "slim":
            bridge(pre, grp, r=0.0035, lift=0.008)
        else:
            bridge(pre, grp, r=0.007 if name == "nerd" else 0.0045, material=FRAME, lift=0.012 if name == "nerd" else 0.014)
        if name == "nerd":
            # Crisp layered white tape wrap around the center bridge
            rbox(f"{pre}_tape", (0.024, 0.018, 0.016), face_pt(0, gz + 0.012, GO + 0.004), WHITE, grp, b=0.25, seg=1)

    # --- extras (accessory slot; `extra` colour, `extra2_*` trims). Face/head pieces hang off the head pivot; body
    # pieces are fitted per body group (`_B<group>`) and sit ≈2 mm proud of the thickest top. Every mesh carries a baked
    # greyscale "Color" shade (0.4–1.0) that the app multiplies into the chosen colour: folds, knit ribs, stripes, borders.
    accessories = ["none", "backpack", "scarf", "headphones", "chain", "cape", "earrings", "bandana", "mask", "facePaint",
                   "freckles", "beard", "goatee", "moustache", "handlebar", "scar", "bowTie", "tie", "pearls", "wings",
                   "halo", "antennae", "tail", "eyePatch", "blush", "horns"]
    back = max(b[1] for b in BODIES.values()) + 0.02
    PROUD = 0.026  # thickest top shell (jacket, t = 0.024) + 2 mm, so body pieces also clear per-body fitted tops
    acc_tube = globals()["tube"]  # round section even when thin (the avatar override squares thin tubes off)

    def acc_ss(e0, e1, x):
        k = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
        return k * k * (3 - 2 * k)

    def acc_vc(o, ks=None, fn=None):
        """Bake the greyscale shade: a per-vertex list `ks`, or fn(co, normal), or a soft top light."""
        me = o.data
        if "Color" in me.color_attributes:
            return o
        at = me.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
        me.color_attributes.active_color = at
        for v in me.vertices:
            k = ks[v.index] if ks is not None else fn(v.co, v.normal) if fn else 0.86 + 0.14 * v.normal.z
            k = min(1.0, max(0.4, k))
            at.data[v.index].color = (k, k, k, 1.0)
        return o

    def acc_sheet(name, nu, nv, fn, material, parent, inside, closed_u=False, kf=None):
        """Smooth grid surface fn(u, v) over [0, 1]², faces turned away from `inside`; kf(u, v) bakes the shade."""
        bm = bmesh.new()
        cols = nu if closed_u else nu + 1
        uv = [(i / nu, j / nv) for j in range(nv + 1) for i in range(cols)]
        vs = [bm.verts.new(fn(u, v)) for u, v in uv]
        for j in range(nv):
            for i in range(nu):
                i2 = (i + 1) % cols
                bm.faces.new((vs[j * cols + i], vs[j * cols + i2], vs[(j + 1) * cols + i2], vs[(j + 1) * cols + i]))
        bm.normal_update()
        if sum(f.normal.dot(f.calc_center_median() - Vector(inside)) * f.calc_area() for f in bm.faces) < 0:
            for f in bm.faces:
                f.normal_flip()
        o = from_bm(name, bm, material, parent)
        return acc_vc(o, ks=[kf(u, v) for u, v in uv] if kf else None)

    def acc_strip(name, centre, width, n, out, material, parent, across=2, kf=None):
        """Decal laid on the face along centre(t) -> head-relative (x, z), full width(t); out(u) lifts it off the skin."""
        def fn(u, v):
            x, z = centre(v)
            x1, z1 = centre(min(1.0, v + 0.01))
            x0, z0 = centre(max(0.0, v - 0.01))
            L = math.hypot(x1 - x0, z1 - z0) or 1.0
            w = width(v) * (u - 0.5)
            return face_on(x - (z1 - z0) / L * w, z + (x1 - x0) / L * w, out(u) if callable(out) else out)
        return acc_sheet(name, across, n, fn, material, parent, HEAD_C, kf=kf)

    def acc_dot(name, x, z, rx, rz, out, material, parent, n=8, rings=1, rot=0.0, kf=None):
        """Flat oval decal on the face."""
        def fn(u, v):
            a = 2 * math.pi * u
            ex, ez = rx * v * math.cos(a), rz * v * math.sin(a)
            return face_on(x + ex * math.cos(rot) - ez * math.sin(rot), z + ex * math.sin(rot) + ez * math.cos(rot), out)
        return acc_sheet(name, n, rings, fn, material, parent, HEAD_C, closed_u=True, kf=kf)

    def acc_skull(th, ph, out=0.0):
        """Point on the jaw-shaped skull at azimuth th (0 = front, + toward +x) and elevation ph, `out` along the normal."""
        p = jaw(Vector((math.cos(ph) * math.sin(th), -math.cos(ph) * math.cos(th), math.sin(ph))))
        nrm = Vector((p.x / HR[0], p.y / HR[1], p.z / HR[2])).normalized()
        return HEAD_C + Vector((p.x * HR[0], p.y * HR[1], p.z * HR[2])) + nrm * out

    def face_on(x, z, out=0.0):
        """Point exactly on the skull mesh (same jaw shaping) at head-relative (x, z), `out` along its normal: decals
        neither sink into the skin nor float."""
        ph = math.asin(max(-1.0, min(1.0, z / HR[2])))
        k = 1.0
        for _ in range(4):
            th = math.asin(max(-1.0, min(1.0, x / (HR[0] * max(0.05, math.cos(ph)) * k))))
            c = Vector((math.cos(ph) * math.sin(th), -math.cos(ph) * math.cos(th), math.sin(ph)))
            k = jaw(c.copy()).x / c.x if abs(c.x) > 1e-6 else 1.0
        return acc_skull(th, ph, out)

    def acc_body(fit, x, z, out, sgn=-1):
        """Point on a fitted torso shell `out` off the skin at lateral x and height z; sgn -1 front, +1 back."""
        _, rx, ry = prof_at(torso_prof(*fit[:4], t=out), z)
        a = math.acos(max(-1.0, min(1.0, x / rx)))
        return Vector((rx * math.cos(a), sgn * ry * math.sin(a), z))

    def acc_spline(pts, sub=3):
        """Catmull-Rom resample through pts."""
        P = [Vector(p) for p in pts]
        P = [2 * P[0] - P[1]] + P + [2 * P[-1] - P[-2]]
        out = []
        for i in range(1, len(P) - 2):
            p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
            for k in range(sub):
                t = k / sub
                out.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
        return out + [P[-2]]

    def acc_band(name, pts, nrms, width, thick, material, parent, kf=None):
        """Padded strap through pts lying on a surface with normals nrms: rounded six-sided section."""
        sec = ((-0.5, 0.0), (-0.38, 0.5), (0.38, 0.5), (0.5, 0.0), (0.38, -0.5), (-0.38, -0.5))
        bm = bmesh.new()
        rings, ks = [], []
        n = len(pts)
        for i, (p, nr) in enumerate(zip(pts, nrms)):
            p = Vector(p)
            t = (Vector(pts[min(n - 1, i + 1)]) - Vector(pts[max(0, i - 1)])).normalized()
            s = t.cross(Vector(nr)).normalized()
            nr = s.cross(t).normalized()
            w = width(i / (n - 1)) if callable(width) else width
            rings.append([bm.verts.new(p + s * (a * w) + nr * (b * thick)) for a, b in sec])
            ks += [kf(i / (n - 1), b) if kf else 0.84 + 0.3 * b for a, b in sec]
        for r0, r1 in zip(rings, rings[1:]):
            for j in range(6):
                bm.faces.new((r0[j], r0[(j + 1) % 6], r1[(j + 1) % 6], r1[j]))
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return acc_vc(from_bm(name, bm, material, parent), ks=ks)

    def acc_frame(o, tng, up):
        """4x4 frame at o: local y along tng, local x across, local z = x × y (out of the piece)."""
        yv = Vector(tng).normalized()
        xv = yv.cross(Vector(up)).normalized()
        zv = xv.cross(yv)
        return Matrix(((xv.x, yv.x, zv.x, o[0]), (xv.y, yv.y, zv.y, o[1]), (xv.z, yv.z, zv.z, o[2]), (0, 0, 0, 1)))

    def beard_sheet(name, th_max, top, bot, thick, nu, nv, parent, kf=None):
        """Facial hair as one sheet over the skull: azimuth ±th_max, elevation top(th) down to bot(th), lifted off the
        skin by thick(th, v); thickness 0 at the edges so it grows out of the skin with no gaps."""
        def fn(u, v):
            th = (2 * u - 1) * th_max
            return acc_skull(th, top(th) + (bot(th) - top(th)) * v, thick(th, v))
        return acc_sheet(name, nu, nv, fn, EXTRA, parent, HEAD_C, kf=kf)

    def stache(pre, parent, r, half, radii):
        """Bushy two-lobed moustache: each side tapers from the parting to a drooping tip."""
        for side in (-1, 1):
            acc_tube(f"{pre}_stache{side}", [face_pt(side * x, z, -0.002) for x, z in half], r, EXTRA, parent, radii=radii, res=3, bev=2)

    def zlip(z):
        return math.asin(max(-1.0, min(1.0, z / HR[2])))

    for name in accessories:
        manifest["accessory"].append(name)
        pre = f"acc_{name}"
        before = set(bpy.data.objects)
        grp = empty(pre, (0, 0, 0), root)
        hg = empty(f"{pre}_head", (0, 0, 0), head) if name not in ("none", "backpack", "scarf", "chain", "cape", "bandana", "bowTie", "tie", "pearls", "wings", "tail") else None
        if name == "backpack":
            # Puffy school pack wider than the torso and peeking over the shoulders: a lighter top flap, a zipped front
            # pocket, a grab loop; dark padded straps hug each fitted torso over the shoulders and under the arms
            by, bz = back + 0.004, 0.44
            M = T((0, by, bz)) @ R((math.pi / 2, 0, 0))
            acc_vc(loft(f"{pre}_bag", superellipse(0.135, 0.145, 3.2, 24), [(0.0, 0.84), (-0.016, 0.96), (-0.045, 1.0), (-0.075, 0.96), (-0.092, 0.82)], EXTRA, grp, M=M),
                   fn=lambda c, n: 0.8 + 0.12 * n.z)
            acc_vc(loft(f"{pre}_flap", superellipse(0.118, 0.058, 2.6, 16), [(0.0, 0.92), (-0.012, 1.0), (-0.02, 0.86)], EXTRA, grp,
                        M=T((0, by + 0.07, bz + 0.098)) @ R((math.pi / 2 - 0.22, 0, 0))), fn=lambda c, n: 0.98 + 0.1 * n.z)
            acc_vc(loft(f"{pre}_pocket", superellipse(0.085, 0.05, 3.0, 14), [(0.0, 0.9), (-0.018, 1.0), (-0.03, 0.84)], EXTRA, grp,
                        M=T((0, by + 0.076, bz - 0.06)) @ R((math.pi / 2, 0, 0))), fn=lambda c, n: 0.92 + 0.08 * n.z)
            acc_tube(f"{pre}_zip", [(-0.062, by + 0.103, bz - 0.022), (0, by + 0.107, bz - 0.019), (0.062, by + 0.103, bz - 0.022)], 0.003, EXT2G, grp, res=2, bev=0)
            acc_tube(f"{pre}_handle", [(-0.034, by + 0.04, bz + 0.13), (0, by + 0.04, bz + 0.166), (0.034, by + 0.04, bz + 0.13)], 0.0065, EXT2I, grp, res=3, bev=1)
            for bn, fit in FITS.items():
                sw, tg, out = fit[0], f"{pre}_B{bn}", PROUD + 0.007
                for side in (-1, 1):
                    x0 = side * sw * 0.6
                    keys = [acc_body(fit, side * sw * 0.9, 0.36, out), acc_body(fit, side * sw * 0.68, 0.42, out), acc_body(fit, x0, 0.5, out),
                            acc_body(fit, x0, 0.565, out), Vector((x0, 0.0, 0.618)), acc_body(fit, x0, 0.565, out, 1), Vector((x0 * 0.9, by + 0.012, 0.53))]
                    pts = acc_spline(keys, 2)
                    nrms = [Vector((p.x, p.y, 0)).normalized() + Vector((0, 0, 2.0 * acc_ss(0.57, 0.615, p.z))) for p in pts]
                    acc_band(f"{tg}_strap{side}", pts, nrms, 0.03, 0.011, EXT2I, grp)
        elif name == "scarf":
            # Chunky knit wrap: two stacked ribbed rolls round the neck and two hanging ends of unequal length, each with
            # two darker bands and a fringe
            for bn, fit in FITS.items():
                sw, d, tg = fit[0], fit[1], f"{pre}_B{bn}"
                nx, ny = sw * 0.68 + PROUD + 0.006, d * 0.74 + PROUD + 0.006
                prof = [(0.532, nx - 0.012, ny - 0.012), (0.546, nx + 0.012, ny + 0.012), (0.563, nx + 0.017, ny + 0.017), (0.579, nx + 0.006, ny + 0.006),
                        (0.594, nx + 0.013, ny + 0.013), (0.609, nx + 0.003, ny + 0.003), (0.618, nx - 0.022, ny - 0.022)]
                acc_vc(lathe(f"{tg}_wrap", prof, EXTRA, grp, seg=24, wave=lambda a, z: 1 + 0.035 * math.cos(12 * a), caps=(False, False)),
                       fn=lambda c, n, nx=nx, ny=ny: 0.84 + 0.13 * math.cos(12 * math.atan2(c.y * nx, c.x * ny)) + 0.05 * n.z)
                for k, (x0, x1, z1, lift) in enumerate(((-0.03, -0.045, 0.355, 0.0), (0.0, 0.034, 0.425, 0.013))):
                    keys = [Vector((x0, -ny - 0.012 - lift, 0.57))] + [acc_body(fit, x0 + (x1 - x0) * f, 0.57 - (0.57 - z1) * f, PROUD + 0.012 + lift) for f in (0.3, 0.65, 1.0)]
                    pts = acc_spline(keys, 4)
                    acc_band(f"{tg}_end{k}", pts, [Vector((0, -1, 0))] * len(pts), lambda t: 0.046 + 0.01 * t, 0.014, EXTRA, grp,
                             kf=lambda t, b: (0.62 if 0.66 < t < 0.76 or 0.84 < t < 0.93 else 0.92) + 0.08 * b)
                    for j in range(5):
                        fx = pts[-1].x + (j - 2) * 0.011
                        acc_tube(f"{tg}_fringe{k}{j}", [(fx, pts[-1].y, pts[-1].z), (fx + 0.002, pts[-1].y - 0.002, pts[-1].z - 0.026)], 0.0032, EXTRA, grp, res=1, bev=0)
        elif name == "headphones":
            # Over-ear studio cans: a padded arched band with a dark cushion under its crown, metal sliders, big round
            # cups with plush dark pads
            arc = [Vector((0.238 * math.sin(t), 0.008, hz + 0.045 + 0.192 * math.cos(t))) for t in [(-1 + 2 * k / 12) * math.pi / 2 for k in range(13)]]
            nr = [Vector((p.x, 0, p.z - hz - 0.045)) for p in arc]
            acc_band(f"{pre}_band", arc, nr, 0.038, 0.014, EXTRA, hg, kf=lambda t, b: 0.82 + 0.3 * b)
            acc_band(f"{pre}_cushion", [p - n.normalized() * 0.013 for p, n in zip(arc[4:9], nr[4:9])], nr[4:9], 0.03, 0.012, EXT2I, hg)
            for side in (-1, 1):
                c = Vector((side * 0.214, 0.008, hz - 0.012))
                M = T(c) @ R((0, side * math.pi / 2, 0))
                acc_vc(lathe(f"{pre}_cup{side}", [(0.0, 0.053), (0.012, 0.061), (0.03, 0.058), (0.04, 0.045), (0.044, 0.0)], EXTRA, hg, seg=18, M=M, caps=(False, False)),
                       fn=lambda c_, n, c=c, side=side: 0.8 + 0.2 * acc_ss(0.0, 0.035, (c_.x - c.x) * side))
                pad = [(-0.009 + 0.011 * math.sin(math.radians(a)), 0.044 + 0.014 * math.cos(math.radians(a))) for a in (120, 205, 270, 335, 420)]
                lathe(f"{pre}_pad{side}", pad, EXT2I, hg, seg=18, M=M, caps=(False, False))
                rbox(f"{pre}_slider{side}", (0.014, 0.03, 0.03), (side * 0.236, 0.008, hz + 0.058), METAL, hg, b=0.35, seg=1)
        elif name == "chain":
            # Chunky gold curb chain: big interlocking links alternating flat and upright, dipping to a domed medallion
            for bn, fit in FITS.items():
                sw, d, tg = fit[0], fit[1], f"{pre}_B{bn}"
                nx, ny = sw * 0.68 + PROUD + 0.012, d * 0.74 + PROUD + 0.012

                def cpt(t, fit=fit, nx=nx, ny=ny):
                    dip = 0.062 * max(0.0, -math.sin(t)) ** 1.5
                    p = Vector((math.cos(t) * nx, math.sin(t) * ny, 0.572 - dip))
                    if p.y < 0 and abs(p.x) < 0.1:
                        p.y = min(p.y, acc_body(fit, p.x, p.z, PROUD + 0.008).y)
                    return p
                bm = bmesh.new()
                n_links = 15
                for k in range(n_links):
                    t = -math.pi / 2 + 2 * math.pi * (k + 0.5) / n_links
                    c, tng = cpt(t), cpt(t + 0.01) - cpt(t - 0.01)
                    outw = Vector((c.x, c.y, 0.25 * c.length)).normalized()
                    axis = outw if k % 2 else tng.normalized().cross(outw)
                    X = tng.normalized()
                    Z = (axis - X * axis.dot(X)).normalized()
                    Y = Z.cross(X)
                    grid = []
                    for i in range(8):
                        a = 2 * math.pi * i / 8
                        rad = Vector((0.8 * math.cos(a), 1.35 * math.sin(a))).normalized()
                        grid.append([bm.verts.new(c + X * (0.0235 * math.cos(a) + rad.x * 0.0058 * math.cos(b)) + Y * (0.014 * math.sin(a) + rad.y * 0.0058 * math.cos(b)) + Z * (0.0058 * math.sin(b)))
                                     for b in (2 * math.pi * j / 3 + math.pi / 3 for j in range(3))])
                    for i in range(8):
                        for j in range(3):
                            bm.faces.new((grid[i][j], grid[(i + 1) % 8][j], grid[(i + 1) % 8][(j + 1) % 3], grid[i][(j + 1) % 3]))
                bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
                acc_vc(from_bm(f"{tg}_links", bm, EXT2G, grp))
                mz = 0.572 - 0.062 - 0.036
                mc = acc_body(fit, 0, mz, PROUD + 0.006)
                acc_vc(lathe(f"{tg}_med", [(0.0, 0.0), (0.0, 0.027), (0.004, 0.029), (0.007, 0.025), (0.006, 0.016), (0.009, 0.0)], EXT2G, grp, seg=14,
                             M=T(mc) @ R((math.pi / 2 - 0.12, 0, 0))), fn=lambda c, n, mc=mc: 0.7 + 0.3 * acc_ss(0.012, 0.024, (c - mc).length))
        elif name == "cape":
            # Hero cape: a tall flared collar standing behind the head, a full drape wrapping the shoulders and flaring to
            # the calves with deep folds and a waved hem, gold clasps tied to its corners
            for bn, fit in FITS.items():
                sw, d, tg = fit[0], fit[1], f"{pre}_B{bn}"
                y0 = d + PROUD + 0.006

                def cfn(u, v, sw=sw, y0=y0):
                    a = (u - 0.5) * 2 * (1.75 - 0.5 * acc_ss(0.0, 0.35, v) - 0.15 * v)
                    w = sw * 0.92 + 0.17 * v
                    fold = 0.02 * math.cos(u * 6 * math.pi) * (0.2 + 0.8 * v)
                    return Vector((math.sin(a) * w * 1.08, y0 - (1 - math.cos(a)) * 0.1 * (1 - 0.3 * v) + 0.09 * v + fold, 0.588 - 0.47 * v + 0.016 * v * v * math.sin(u * 6 * math.pi)))
                acc_sheet(f"{tg}_cloth", 16, 10, cfn, EXTRA, grp, (0, 0, 0.35), kf=lambda u, v: 0.9 - (0.26 * v + 0.06) * (0.5 - 0.5 * math.cos(u * 6 * math.pi)))
                ry0 = d * 0.74 + PROUD + 0.006
                acc_sheet(f"{tg}_collar", 12, 3, lambda u, v, ry0=ry0: Vector((math.sin((u - 0.5) * 2.3) * (ry0 + 0.1 * v) * 1.3, math.cos((u - 0.5) * 2.3) * (ry0 + 0.1 * v) + 0.06 * v, 0.565 + 0.17 * v)),
                          EXTRA, grp, (0, 0, 0.62), kf=lambda u, v: 0.74 + 0.26 * v)
                for side in (-1, 1):
                    cl = acc_body(fit, side * sw * 0.55, 0.56, PROUD + 0.006)
                    lathe(f"{tg}_clasp{side}", [(0.0, 0.0), (0.0, 0.016), (0.004, 0.015), (0.007, 0.0)], EXT2G, grp, seg=12, M=T(cl) @ R((math.pi / 2, 0, 0)))
                    corner = cfn(0.0 if side < 0 else 1.0, 0.0)
                    acc_tube(f"{tg}_tie{side}", [corner, corner.lerp(cl, 0.5) + Vector((0, 0, 0.012)), cl], 0.0035, EXT2G, grp, res=3, bev=0)
                acc_tube(f"{tg}_cord", [acc_body(fit, -sw * 0.55, 0.555, PROUD + 0.01), acc_body(fit, 0, 0.535, PROUD + 0.01), acc_body(fit, sw * 0.55, 0.555, PROUD + 0.01)], 0.003, EXT2G, grp, res=3, bev=0)
        elif name == "earrings":
            # Big gold hoops hanging from a gem stud at each lobe, a small gem drop swinging inside each hoop
            for side in (-1, 1):
                lobe = Vector((side * 0.204, 0.012, hz - 0.064))
                ellip(f"{pre}_stud{side}", (0.0075,) * 3, lobe, EXTRA, hg, seg=10, rings=6)
                ring(f"{pre}_hoop{side}", 0.032, 0.0045, lobe + Vector((side * 0.006, 0, -0.034)), EXT2G, hg, rot=(0, math.pi / 2, 0), n=24, minor=5)
                ellip(f"{pre}_drop{side}", (0.006, 0.006, 0.0095), lobe + Vector((side * 0.006, 0, -0.056)), EXTRA, hg, seg=8, rings=6)
        elif name == "mask":
            # Pleated cloth face mask: a taut panel from the nose bridge to under the chin, three pleats, a hem and ear loops
            def mtop(th):
                return zlip(-0.036 - 0.024 * acc_ss(0.0, 0.42, abs(th)) + 0.012 * acc_ss(0.55, 1.08, abs(th)))

            def mbot(th):
                return zlip(-0.178 + 0.05 * acc_ss(0.3, 1.08, abs(th)))

            def mfn(u, v):
                # taut panel: an ellipsoid in front of the nose and chin, blended onto the skin at the sides and cheeks
                th = (2 * u - 1) * 1.08
                sk = acc_skull(th, mtop(th) + (mbot(th) - mtop(th)) * v, 0.003)
                z = sk.z - HEAD_C.z + 0.06
                sp = max(-1.0, min(1.0, z / 0.17))
                cp = math.sqrt(1 - sp * sp)
                el = HEAD_C + Vector((0.19 * cp * math.sin(th), 0.01 - 0.222 * cp * math.cos(th), z - 0.06))
                w = max(acc_ss(0.6, 1.0, abs(th) / 1.08), acc_ss(0.22, 0.0, v) * acc_ss(0.12, 0.4, abs(th)))
                p = el.lerp(sk, w)
                return p if (p - HEAD_C).length > (sk - HEAD_C).length else sk
            acc_sheet(f"{pre}_cloth", 16, 12, mfn, EXTRA, hg, HEAD_C,
                      kf=lambda u, v: 0.8 if v < 0.09 or v > 0.91 else 0.72 + 0.28 * ((v * 3.0) % 1.0))
            for side in (-1, 1):
                pts = [acc_skull(side * 1.06, mtop(1.06), 0.004), acc_skull(side * 1.48, zlip(0.006), 0.008), acc_skull(side * 1.86, zlip(0.012), 0.004),
                       acc_skull(side * 1.86, zlip(-0.05), 0.004), acc_skull(side * 1.06, mbot(1.06) + 0.06, 0.004)]
                acc_tube(f"{pre}_loop{side}", pts, 0.0028, EXTRA, hg, res=3, bev=0)
        elif name == "facePaint":
            # Bold war paint: a tapered double stripe under each eye and a stripe down the nose bridge
            for side in (-1, 1):
                for k, (z0, z1) in enumerate(((-0.064, -0.058), (-0.086, -0.08))):
                    acc_strip(f"{pre}_stripe{side}{k}", lambda t, z0=z0, z1=z1, side=side: (side * (0.052 + 0.082 * t), z0 + (z1 - z0) * t - 0.006 * math.sin(math.pi * t)),
                              lambda t: 0.016 * math.sin(math.pi * (0.12 + 0.82 * t)) ** 0.5 * (1.0 - 0.35 * t), 10, 0.0025, EXTRA, hg)
            acc_strip(f"{pre}_bridge", lambda t: (0.0, 0.056 - 0.076 * t), lambda t: 0.013 * math.sin(math.pi * (0.06 + 0.88 * t)) ** 0.3, 8, 0.0025, EXTRA, hg)
        elif name == "freckles":
            # A dusting of darker dots: a loose cluster on each cheek and three across the nose bridge
            spots = ((-0.03, 0.004, 1.0), (-0.015, 0.0, 0.85), (0.0, 0.007, 1.1), (0.016, 0.002, 0.9), (0.031, -0.004, 1.0),
                     (-0.022, -0.014, 0.8), (-0.006, -0.012, 1.05), (0.01, -0.016, 0.85), (0.025, -0.018, 0.95))
            for side in (-1, 1):
                for k, (dx, dz, s) in enumerate(spots):
                    acc_dot(f"{pre}_dot{side}{k}", side * (0.086 + dx), -0.07 + dz, 0.0062 * s, 0.0056 * s, 0.002, EXTRA, hg, kf=lambda u, v: 0.58)
            for k, x in enumerate((-0.012, 0.0, 0.012)):
                acc_dot(f"{pre}_nose{k}", x, -0.018 - 0.004 * abs(x) / 0.012, 0.0045, 0.0042, 0.002, EXTRA, hg, kf=lambda u, v: 0.58)
        elif name == "beard":
            # Full beard: one volume from sideburn to sideburn, clean cheek line, thickest and rounded under the chin,
            # joined to a bushy moustache
            beard_sheet(f"{pre}_beard", 1.45, lambda th: zlip(-0.113) + 0.75 * acc_ss(0.22, 1.32, abs(th)), lambda th: math.radians(-80),
                        lambda th, v: (0.011 + 0.026 * math.cos(th / 1.45 * math.pi / 2) ** 1.5) * acc_ss(1.45, 1.3, abs(th)) * math.sin(math.pi * v) ** 0.45 * (0.7 + 0.5 * v),
                        22, 10, hg, kf=lambda u, v: 0.74 + 0.26 * acc_ss(0.0, 0.5, v) - 0.1 * acc_ss(0.7, 1.0, v))
            stache(pre, hg, 0.0135, ((0.0, -0.067), (0.024, -0.068), (0.046, -0.08), (0.06, -0.1)), [0.8, 1.0, 0.85, 0.45])
        elif name == "goatee":
            # Circle beard: a pointed chin tuft joined round the mouth by a thin moustache that drops at the corners
            beard_sheet(f"{pre}_chin", 0.62, lambda th: zlip(-0.11 - 0.014 * abs(th) / 0.62), lambda th: math.radians(-82),
                        lambda th, v: 0.034 * math.cos(th / 0.62 * math.pi / 2) ** 1.3 * math.sin(math.pi * v ** 1.6) ** 0.55, 12, 9, hg,
                        kf=lambda u, v: 0.78 + 0.22 * acc_ss(0.0, 0.6, v))
            ring_pts = ((-0.043, -0.122), (-0.05, -0.096), (-0.034, -0.073), (0.0, -0.07), (0.034, -0.073), (0.05, -0.096), (0.043, -0.122))
            acc_tube(f"{pre}_stache", [face_pt(x, z, -0.001) for x, z in ring_pts], 0.009, EXTRA, hg, radii=[0.45, 0.7, 0.95, 0.85, 0.95, 0.7, 0.45], res=3, bev=1)
        elif name == "moustache":
            # Thick chevron moustache: two bushy lobes parted at the centre, drooping past the mouth corners
            stache(pre, hg, 0.0155, ((0.0, -0.066), (0.025, -0.067), (0.048, -0.079), (0.062, -0.097)), [0.75, 1.0, 0.85, 0.4])
        elif name == "handlebar":
            # Waxed handlebar: thick at the centre, thin arms sweeping out past the cheeks and curling up into loops
            half = ((0.0, -0.069), (0.014, -0.066), (0.035, -0.071), (0.062, -0.076), (0.085, -0.075), (0.097, -0.064), (0.096, -0.052), (0.087, -0.049), (0.083, -0.058))
            pts = [(-x, z) for x, z in half[::-1]] + list(half[1:])
            radh = [1.0, 0.95, 0.8, 0.6, 0.45, 0.36, 0.3, 0.26, 0.22]
            acc_tube(f"{pre}_stache", [face_pt(x, z, -0.001) for x, z in pts], 0.0125, EXTRA, hg, radii=radh[::-1] + radh[1:], res=3, bev=1)
        elif name == "scar":
            # A raised slash straight down through the brow and eye to the cheek, crossed by dark stitches
            ctr = lambda t: (0.099 - 0.042 * t + 0.008 * math.sin(math.pi * t), 0.105 - 0.18 * t)
            acc_strip(f"{pre}_slash", ctr, lambda t: 0.012 * math.sin(math.pi * (0.06 + 0.88 * t)) ** 0.5, 14, lambda u: 0.002 + 0.003 * math.sin(math.pi * u), EXTRA, hg,
                      kf=lambda u, v: 0.85 + 0.15 * math.sin(math.pi * u))
            for k, t in enumerate((0.12, 0.3, 0.84, 0.96)):
                (x0, z0), (x1, z1) = ctr(t - 0.01), ctr(t + 0.01)
                L = math.hypot(x1 - x0, z1 - z0)
                cx, cz = ctr(t)
                nx_, nz_ = -(z1 - z0) / L, (x1 - x0) / L
                acc_strip(f"{pre}_stitch{k}", lambda s, cx=cx, cz=cz, nx_=nx_, nz_=nz_: (cx + nx_ * 0.013 * (2 * s - 1), cz + nz_ * 0.013 * (2 * s - 1)), lambda s: 0.0036, 2, 0.0055, EXT2I, hg, across=1)
        elif name == "eyePatch":
            # Pirate patch: a domed shield over one eye, two dark straps round the head meeting at the back
            def pfn(u, v):
                a = 2 * math.pi * u
                ex = 0.05 * sgnpow(math.cos(a), 0.85) * v
                ez = (0.058 if math.sin(a) > 0 else 0.054) * sgnpow(math.sin(a), 0.85) * v
                return face_on(EYE_X + ex, EYE_Z + 0.006 + ez, 0.003 + 0.017 * acc_ss(1.0, 0.72, v))
            acc_sheet(f"{pre}_patch", 20, 4, pfn, EXTRA, hg, HEAD_C, closed_u=True, kf=lambda u, v: 0.4 if v > 0.9 else 0.52)
            for k, keys in enumerate((((0.26, 0.2), (0.0, 0.42), (-0.6, 0.62), (-1.6, 0.6), (-2.4, 0.45), (-math.pi, 0.3)),
                                      ((0.66, 0.06), (1.2, 0.2), (1.62, 0.4), (2.2, 0.4), (2.75, 0.33), (math.pi, 0.3)))):
                pts = [acc_skull(p.x, p.y, 0.006) for p in acc_spline([(a, b, 0) for a, b in keys], 3)]
                acc_band(f"{pre}_strap{k}", pts, [p - HEAD_C for p in pts], 0.011, 0.004, EXT2I, hg)
        elif name == "blush":
            # Rosy anime blush: a soft oval on each cheek with three darker hatch strokes
            for side in (-1, 1):
                acc_dot(f"{pre}_cheek{side}", side * 0.098, -0.071, 0.031, 0.019, 0.002, EXTRA, hg, n=16, rings=2, kf=lambda u, v: 1.0 - 0.12 * v)
                for k, dx in enumerate((-0.014, 0.0, 0.014)):
                    cx = side * 0.098 + dx
                    acc_strip(f"{pre}_hatch{side}{k}", lambda t, cx=cx: (cx - 0.004 + 0.008 * t, -0.078 + 0.014 * t), lambda t: 0.0036, 2, 0.0034, EXTRA, hg, across=1, kf=lambda u, v: 0.5)
        elif name == "halo":
            # Floating halo: a thick tilted ring with a thin golden inner glow band
            ring(f"{pre}_ring", 0.132, 0.016, (0, 0.015, hz + 0.325), EXTRA, hg, rot=(0.14, 0, 0), n=32, minor=6)
            ring(f"{pre}_inner", 0.11, 0.005, (0, 0.015, hz + 0.325), EXT2G, hg, rot=(0.14, 0, 0), n=28, minor=4)
        elif name == "antennae":
            # Bouncy alien feelers: two tapering stalks arching out and forward from the crown, big glossy bobbles
            for side in (-1, 1):
                spine = acc_spline([(side * 0.05, 0.0, hz + 0.17), (side * 0.07, -0.012, hz + 0.25), (side * 0.1, -0.032, hz + 0.31), (side * 0.135, -0.056, hz + 0.345), (side * 0.158, -0.072, hz + 0.34)], 3)
                wear_curved_lathe(f"{pre}_stalk{side}", spine, [0.0105 - 0.005 * k / (len(spine) - 1) for k in range(len(spine))], EXTRA, hg, seg=8)
                ellip(f"{pre}_ball{side}", (0.028,) * 3, (side * 0.163, -0.076, hz + 0.345), EXT2G, hg, seg=12, rings=8)
        elif name == "tail":
            # Devil tail: a thick S-curve from the small of the back swinging out past the hip, a spade tip
            keys = [(0.0, back - 0.03, 0.31), (0.02, back + 0.05, 0.27), (0.07, back + 0.12, 0.26), (0.13, back + 0.15, 0.31), (0.165, back + 0.13, 0.39), (0.16, back + 0.09, 0.46), (0.142, back + 0.062, 0.5)]
            spine = acc_spline(keys, 3)
            wear_curved_lathe(f"{pre}_tail", spine, [0.021 - 0.013 * k / (len(spine) - 1) for k in range(len(spine))], EXTRA, grp, seg=10, caps=(True, False))
            spade = [(0.0, -0.01), (0.016, -0.002), (0.03, 0.016), (0.034, 0.03), (0.022, 0.042), (0.008, 0.054), (0.0, 0.07),
                     (-0.008, 0.054), (-0.022, 0.042), (-0.034, 0.03), (-0.03, 0.016), (-0.016, -0.002)]
            acc_vc(loft(f"{pre}_tip", spade, [(-0.007, 0.8), (0.0, 1.0), (0.007, 0.8)], EXTRA, grp, M=acc_frame(spine[-1], spine[-1] - spine[-3], (1, 0, 0))), fn=lambda c, n: 0.95)
        elif name == "wings":
            # Feathered angel wings swept out behind the shoulders and cupped backwards: an arched leading edge, six long
            # round-tipped primaries, a lighter row of round coverts on the back face
            def wing_outline(sc, tips, top):
                piv = Vector((0.05, 0.06))
                pts = [Vector(p) for p in top]
                for k, tp in enumerate(tips):
                    tp = Vector(tp)
                    dr = (tp - piv).normalized()
                    pr = Vector((-dr.y, dr.x))
                    pts += [tp - dr * 0.03 + pr * 0.019, tp - dr * 0.006 + pr * 0.014, tp, tp - dr * 0.006 - pr * 0.014, tp - dr * 0.03 - pr * 0.019]
                    if k + 1 < len(tips):
                        pts.append(piv + ((tp + Vector(tips[k + 1])) / 2 - piv) * 0.78)
                pts.append(Vector((0.0, -0.03)))
                return [(p.x * sc, p.y * sc) for p in pts]

            def wing_mesh(oname, outline, layers, M, kf):
                o = loft(oname, outline, layers, EXTRA, grp)
                for v in o.data.vertices:
                    c = v.co.copy()
                    c.z -= 0.05 * (max(0.0, c.x) / 0.36) ** 2  # cup the tips backwards
                    v.co = M @ c
                o.data.update()
                return acc_vc(o, fn=kf)
            primaries = ((0.34, 0.07), (0.31, -0.03), (0.26, -0.11), (0.19, -0.16), (0.12, -0.17), (0.055, -0.13))
            arch = ((0.0, 0.03), (0.05, 0.1), (0.11, 0.15), (0.18, 0.18), (0.25, 0.175), (0.3, 0.145))
            coverts = ((0.27, 0.07), (0.21, 0.0), (0.14, -0.04), (0.07, -0.04))
            for side in (-1, 1):
                s_ax = Vector((side * math.cos(0.2), math.sin(0.2), 0))
                h_ax = Vector((0, 0.18, 1)).normalized()
                n_ax = s_ax.cross(h_ax).normalized()
                org = Vector((side * 0.03, back - 0.01, 0.5))
                M = Matrix(((s_ax.x, h_ax.x, n_ax.x, org.x), (s_ax.y, h_ax.y, n_ax.y, org.y), (s_ax.z, h_ax.z, n_ax.z, org.z), (0, 0, 0, 1)))
                wing_mesh(f"{pre}_wing{side}", wing_outline(1.15, primaries, arch), [(-0.008, 0.96), (0.0, 1.0), (0.008, 0.96)], M,
                          lambda c, n, org=org: 0.6 + 0.26 * acc_ss(0.05, 0.3, (c - org).length))
                wing_mesh(f"{pre}_covert{side}", wing_outline(1.15, coverts, arch[:5]), [(-0.006, 1.0), (-0.016, 0.97)], M, lambda c, n: 1.0)
        elif name == "horns":
            # Devil horns: thick ridged bases on the brow corners sweeping out, up and back to sharp tips
            for side in (-1, 1):
                p0 = acc_skull(side * 0.62, 0.85, -0.012)
                n0 = (acc_skull(side * 0.62, 0.85, 0.01) - p0).normalized()
                p1 = p0 + n0 * 0.042
                p2 = p1 + Vector((side * 0.035, 0.008, 0.045))
                p3 = p2 + Vector((side * 0.028, 0.034, 0.034))
                p4 = p3 + Vector((side * 0.012, 0.03, 0.016))
                spine = acc_spline([p0, p1, p2, p3, p4], 3)
                N = len(spine) - 1
                o = wear_curved_lathe(f"{pre}_horn{side}", spine, [0.034 * (1 - k / N) ** 0.85 for k in range(N + 1)], EXTRA, hg, seg=12, caps=(True, False))
                acc_vc(o, fn=lambda c, n, spine=spine, N=N: (lambda k: 0.84 + 0.16 * (k / N) + 0.12 * math.cos(2 * math.pi * 3 * k / N) * (1 - k / N))(min(range(N + 1), key=lambda i: (spine[i] - c).length)))
        elif name in ("bandana", "bowTie", "tie", "pearls"):
            # pieces that sit on the collar: fitted per body
            for bn, fit in FITS.items():
                sw, d, tg = fit[0], fit[1], f"{pre}_B{bn}"
                if name == "bandana":
                    # Cowboy neckerchief: a big draped triangle with a darker border, a band round the back of the neck and a
                    # knot with two short tails at the front
                    nx, ny = sw * 0.68 + PROUD + 0.008, d * 0.74 + PROUD + 0.008
                    tip = acc_body(fit, 0.0, 0.43, PROUD + 0.01)

                    def bfn(u, v, fit=fit, nx=nx, ny=ny, tip=tip):
                        a = math.radians(-170 + 160 * u)
                        q = Vector((math.cos(a) * nx, math.sin(a) * ny, 0.565)).lerp(tip, v ** 0.9)
                        if abs(q.x) < 0.14:
                            q.y = min(q.y, acc_body(fit, q.x, q.z, PROUD + 0.01).y)
                        q.y -= 0.007 * math.sin(u * math.pi * 5) * math.sin(math.pi * v)
                        return q
                    acc_sheet(f"{tg}_cloth", 12, 8, bfn, EXTRA, grp, (0, 0, 0.5), kf=lambda u, v: 0.6 if min(u, 1 - u) < 0.1 or v > 0.86 else 0.95)
                    ring_pts = [Vector((math.cos(a) * nx, math.sin(a) * ny, 0.567)) for a in [math.radians(-12 + 204 * k / 10) for k in range(11)]]
                    acc_band(f"{tg}_band", ring_pts, [Vector((p.x, p.y, 0)) for p in ring_pts], 0.022, 0.008, EXTRA, grp)
                    kc = Vector((-0.03, -ny - 0.012, 0.566))
                    ellip(f"{tg}_knot", (0.017, 0.013, 0.015), kc, EXTRA, grp, seg=10, rings=6)
                    for k, dx in enumerate((-0.022, 0.006)):
                        tp = [kc + Vector((0, -0.004, -0.008)), kc + Vector((dx * 0.6, -0.008, -0.03)), kc + Vector((dx, -0.006, -0.05))]
                        acc_band(f"{tg}_tail{k}", tp, [Vector((0, -1, 0))] * 3, lambda t: 0.02 * (1 - 0.5 * t), 0.007, EXTRA, grp)
                elif name == "bowTie":
                    # Puffy bow tie: two big pinched loops either side of a wrapped knot, folds darker towards the knot
                    c = acc_body(fit, 0.0, 0.553, PROUD + 0.014)
                    loop = [(0.0, -0.011), (0.022, -0.024), (0.045, -0.034), (0.064, -0.033), (0.073, -0.018), (0.075, 0.0),
                            (0.073, 0.018), (0.064, 0.033), (0.045, 0.034), (0.022, 0.024), (0.0, 0.011), (-0.004, 0.0)]
                    for side in (-1, 1):
                        M = T(c + Vector((side * 0.006, 0, 0))) @ R((0, 0, -side * 0.1)) @ R((math.pi / 2, 0, 0))
                        acc_vc(loft(f"{tg}_lobe{side}", [(side * u, v) for u, v in loop], [(-0.009, 0.72), (-0.004, 0.95), (0.0, 1.0), (0.005, 0.95), (0.01, 0.72)], EXTRA, grp, M=M),
                               fn=lambda c_, n, c=c: 0.6 + 0.4 * acc_ss(0.006, 0.045, abs(c_.x - c.x)))
                    acc_vc(ellip(f"{tg}_knot", (0.015, 0.012, 0.018), c + Vector((0, -0.009, 0)), EXTRA, grp, seg=10, rings=6), fn=lambda c_, n: 0.82)
                elif name == "tie":
                    # Striped necktie: a tapered Windsor knot and a long blade that widens down the chest to a pointed tip
                    zk = 0.553
                    kc = acc_body(fit, 0.0, zk, PROUD + 0.012)
                    ellip(f"{tg}_knot", (0.017, 0.012, 0.016), kc, EXTRA, grp, seg=10, rings=6, deform=lambda c: Vector((c.x * (1 + 0.25 * c.z), c.y, c.z)))

                    def tw(v):
                        return 0.011 + 0.017 * acc_ss(0.0, 0.75, v)

                    def tfn(u, v, fit=fit):
                        x = (u - 0.5) * 2 * tw(v)
                        z = zk - 0.012 - 0.2 * v - 0.024 * (1 - abs(2 * u - 1)) * acc_ss(0.86, 1.0, v)
                        p = acc_body(fit, x, z, PROUD + 0.004)
                        p.y -= 0.003 * (1 - (2 * u - 1) ** 2)
                        return p
                    acc_sheet(f"{tg}_blade", 4, 24, tfn, EXTRA, grp, (0, 0, 0.45),
                              kf=lambda u, v: 0.64 + 0.36 * acc_ss(-0.25, 0.25, math.sin(2 * math.pi * (((u - 0.5) * 2 * tw(v)) * 0.7 - 0.2 * v) / 0.038)))
                else:
                    # Graduated pearl strand: nineteen pearls, biggest at the front, and a drop pearl at the centre
                    nx, ny = sw * 0.68 + PROUD + 0.012, d * 0.74 + PROUD + 0.012

                    def ppt(t, fit=fit, nx=nx, ny=ny):
                        dip = 0.036 * max(0.0, -math.sin(t)) ** 1.8
                        p = Vector((math.cos(t) * nx, math.sin(t) * ny, 0.568 - dip))
                        if p.y < 0 and abs(p.x) < 0.1:
                            p.y = min(p.y, acc_body(fit, p.x, p.z, PROUD + 0.01).y)
                        return p
                    ts = [-math.pi / 2 + 1.75 * (k / 400 * 2 - 1) for k in range(401)]
                    path = [ppt(t) for t in ts]
                    cum = [0.0]
                    for a_, b_ in zip(path, path[1:]):
                        cum.append(cum[-1] + (b_ - a_).length)
                    mid = cum[200]
                    rads = [0.0115 - 0.0035 * (abs(k - 9) / 9) ** 1.2 for k in range(19)]
                    offs = [0.0]
                    for k in range(1, 10):
                        offs.append(offs[-1] + rads[9 + k - 1] + rads[9 + k])
                    for k in range(19):
                        s = mid + (offs[k - 9] if k >= 9 else -offs[9 - k])
                        i = min(range(401), key=lambda j: abs(cum[j] - s))
                        ellip(f"{tg}_pearl{k}", (rads[k],) * 3, path[i], EXTRA, grp, seg=6, rings=4)
                    ellip(f"{tg}_drop", (0.009, 0.009, 0.012), path[200] + Vector((0, -0.004, -0.024)), EXTRA, grp, seg=8, rings=6)
        for o in bpy.data.objects:
            if o not in before and o.type == "MESH":
                acc_vc(o)

    # triangle budget: shared parts + the heaviest variant of every slot (a per-body fit counts once: one body shows)
    prefixes = {"body": "body", "face": "face", "hair": "hair", "top": "top", "bottom": "bottom", "shoes": "shoes", "hat": "hat", "glasses": "glasses", "accessory": "acc"}

    def variant_of(name):
        for key, pre in prefixes.items():
            for v in manifest[key]:
                if name == f"{pre}_{v}" or name.startswith(f"{pre}_{v}_"):
                    return f"{pre}_{v}"
        return ""

    consolidate(variant_of)
    per_variant, base = {}, 0
    for o in bpy.data.objects:
        n = tris(o)
        for key, pre in prefixes.items():
            hit = next((v for v in manifest[key] if o.name == f"{pre}_{v}" or o.name.startswith(f"{pre}_{v}_")), None)
            if hit:
                tag = VARIANT_TAG.search(o.name)
                k = (key, hit, tag.group(1) if tag else "")
                per_variant[k] = per_variant.get(k, 0) + n
                break
        else:
            base += n

    def variant_tris(k, v):
        own = per_variant.get((k, v, ""), 0)
        fits = [n for (k2, v2, t), n in per_variant.items() if k2 == k and v2 == v and t.startswith("B")]
        return own + max(fits or [0]) + max(per_variant.get((k, v, "H"), 0), per_variant.get((k, v, "W"), 0))

    heaviest = {k: max((variant_tris(k, v), v) for v in manifest[k]) for k in manifest}
    print("CREWMAP_AVATAR_SLOTS", json.dumps({"base": base, **{k: list(h) for k, h in heaviest.items()}}))
    worst = base + sum(h[0] for h in heaviest.values())
    export(os.path.join(OUT, "avatar.glb"))
    return manifest, {"worstCaseTris": worst}


# ----------------------------------------------------------------------------------------------------------------
# cars — sculpted multi-station bodies, flared wheel arches, stepped-rim wheels, glass cabins; length along -Y (front)
#
# Every vehicle registers a ride: its map scale, the rider's hip position in vehicle-local Blender units, the rider's
# scale and a pose. Written to manifest.json; the app (apps/mobile/src/avatar3d/kit.ts) and preview.py both read it,
# so the preview shows exactly what the sprite bake composes.
# Pose angles are three.js pivot rotations (radians): [x, z] per limb. x < 0 swings a limb forward (-1.57 =
# horizontal, -2.9 = overhead); z spreads it outward (mirrored per side here). lean pitches the rider forward about
# the hip, yaw turns the rider on the vehicle (skateboard stance).

RIDES = {}


def pose(legs=(0.0, 0.0), arms=(0.0, 0.0), lean=0.0, yaw=0.0, armR=None, legR=None):
    lr, ar = legR or legs, armR or arms
    return {"legL": [legs[0], -legs[1]], "legR": [lr[0], lr[1]], "armL": [arms[0], -arms[1]], "armR": [ar[0], ar[1]], "lean": lean, "yaw": yaw}


SEAT = pose(legs=(-1.45, 0.08), arms=(-1.1, -0.2))
# closed cars: standing up through the sunroof, one forearm on the roof, the other waving
ROOF = pose(legs=(-0.5, 0.06), arms=(-0.2, 1.3), armR=(-2.8, 0.3))
WAVE = pose(legs=(-1.45, 0.08), arms=(-1.1, -0.2), armR=(-2.8, 0.3))
CONV = pose(legs=(-1.3, 0.08), arms=(-1.25, -0.15), armR=(-2.75, 0.32), lean=0.05)
MOTO = pose(legs=(-1.18, 0.34), arms=(-1.3, -0.12), lean=0.4)
ASTRIDE = pose(legs=(-0.95, 0.56), arms=(-1.42, -0.16), lean=0.44)
SKATE = pose(legs=(0.0, 0.24), arms=(0.1, 1.15), yaw=math.pi / 2)
SCOOT = pose(legs=(0.0, 0.05), legR=(0.3, 0.05), arms=(-1.15, -0.12), lean=0.18)
CART = pose(legs=(-1.35, 0.25), arms=(-2.85, 0.35))
TUB = pose(legs=(-1.38, 0.16), arms=(-0.32, 1.18), lean=-0.22)
CARPET = pose(legs=(-1.48, 0.55), arms=(-0.38, 0.52), armR=(-2.7, 0.3))


def ride(model, scale, seat, rider, p):
    RIDES[model] = {"scale": round(scale, 4), "seat": [round(c, 4) for c in seat], "rider": round(rider, 4), "pose": {k: ([round(a, 4) for a in v] if isinstance(v, list) else round(v, 4)) for k, v in p.items()}}


# Rider forward kinematics, mirrored by packages/shared/test/avatar-assets.test.ts: a limb pivot rotates by three.js
# Euler XYZ (x, z) = Blender Rx(x) @ Ry(-z); the rider is posed about the hip: seat + Rz(yaw) @ Rx(lean) @ k(p - hip).
ARM_PIVOT = {-1: Vector((-0.13, 0, SHOULDER_Z)), 1: Vector((0.13, 0, SHOULDER_Z))}
HAND_OFF = (0.026, -0.217)  # regular body: hand centre relative to its shoulder pivot (x outward, z)
CHIN = HEAD_C.z - 0.22 - HIP_Z  # lowest point of the head (skull + hair volume) above the hip, avatar units


def limb_rot(rx, rz):
    return Matrix.Rotation(rx, 3, "X") @ Matrix.Rotation(-rz, 3, "Y")


def rider_point(scale, seat, rider, p, local):
    k = rider / scale
    return Vector(seat) + (Matrix.Rotation(p["yaw"], 3, "Z") @ Matrix.Rotation(p["lean"], 3, "X")) @ (k * (Vector(local) - Vector((0, 0, HIP_Z))))


def hand(scale, seat, rider, p, side):
    rx, rz = p["armL" if side < 0 else "armR"]
    return rider_point(scale, seat, rider, p, ARM_PIVOT[side] + limb_rot(rx, rz) @ Vector((side * HAND_OFF[0], 0, HAND_OFF[1])))


# per-ride part boxes (vehicle units) for the manifest sanity tests: head clearance, wheels attached, hands on grips
GEOM = {}


def car_from_bm(name, bm, material, parent, sharp=38):
    if sharp is not None:
        rad = math.radians(sharp)
        for e in bm.edges:
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > rad:
                e.smooth = False
    return from_bm(name, bm, material, parent)


def car_loft_y(name, stations, material, parent, caps=(True, True), sharp=38, mirror=True):
    """Loft cross-sections along Y. When mirror=True, each station (y, [(x, z), ...]) defines x>=0 from bottom center to top center."""
    bm = bmesh.new()
    rings = []
    for y, pts in stations:
        full = [(x, y, z) for x, z in pts] + ([(-x, y, z) for x, z in reversed(pts[1:-1])] if mirror else [])
        rings.append([bm.verts.new(co) for co in full])
    n = len(rings[0])
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
    for idx, on in ((0, caps[0]), (-1, caps[1])):
        if on:
            rr = rings[idx]
            c = bm.verts.new(sum((v.co for v in rr), Vector()) / n)
            for i in range(n):
                j = (i + 1) % n
                bm.faces.new((c, rr[i], rr[j]) if idx == -1 else (c, rr[j], rr[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return car_from_bm(name, bm, material, parent, sharp=sharp)


def car_grid_loft(name, xs, ys, z_fn, material, parent, thick=0.0, sharp=35):
    """Build a sculpted surface grid over xs x ys using z_fn(x, y), optionally solidified."""
    bm = bmesh.new()
    grid = [[bm.verts.new((x, y, z_fn(x, y))) for x in xs] for y in ys]
    for iy in range(len(ys) - 1):
        for ix in range(len(xs) - 1):
            bm.faces.new((grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]))
    if thick > 0:
        bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=thick)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return car_from_bm(name, bm, material, parent, sharp=sharp)


def car_spokes(name, x, y, r, w, side, material, parent, n=5):
    """Lightweight 5-spoke star mesh inside a wheel rim without bevel bloat."""
    bm = bmesh.new()
    sx = 1 if side > 0 else -1
    xo = x + sx * (w * 0.34)
    xi = x + sx * (w * 0.24)
    for k in range(n):
        a = k * 2 * math.pi / n + 0.25
        dy, dz = math.cos(a), math.sin(a)
        py, pz = -dz, dy
        r0, r1 = r * 0.14, r * 0.56
        w0, w1 = r * 0.085, r * 0.06
        v0 = bm.verts.new((xo, y + dy * r0 + py * w0, r + dz * r0 + pz * w0))
        v1 = bm.verts.new((xo, y + dy * r0 - py * w0, r + dz * r0 - pz * w0))
        v2 = bm.verts.new((xo, y + dy * r1 - py * w1, r + dz * r1 - pz * w1))
        v3 = bm.verts.new((xo, y + dy * r1 + py * w1, r + dz * r1 + pz * w1))
        b0 = bm.verts.new((xi, y + dy * r0 + py * w0, r + dz * r0 + pz * w0))
        b1 = bm.verts.new((xi, y + dy * r0 - py * w0, r + dz * r0 - pz * w0))
        b2 = bm.verts.new((xi, y + dy * r1 - py * w1, r + dz * r1 - pz * w1))
        b3 = bm.verts.new((xi, y + dy * r1 + py * w1, r + dz * r1 + pz * w1))
        for q in ((v0, v1, v2, v3), (b3, b2, b1, b0), (v0, v3, b3, b0), (v1, v0, b0, b1), (v2, v1, b1, b2), (v3, v2, b2, b3)):
            bm.faces.new(q)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return from_bm(name, bm, material, parent, smooth=False)


def car_arch(name, sx, wy, wr, wx, material, parent, flare=0.068, thick=0.055):
    """Flared wheel-arch eyebrow hugging the fender around (sx*wx, wy, wr)."""
    bm = bmesh.new()
    ri, ro = wr + 0.025, wr + 0.025 + thick
    xin, xout = sx * (wx - 0.08), sx * (wx + flare)
    angs = [math.radians(a) for a in (10, 35, 65, 90, 115, 145, 170)]
    rings = []
    for a in angs:
        cy, cz = wy + math.cos(a) * ri, wr + math.sin(a) * ri
        oy, oz = wy + math.cos(a) * ro, wr + math.sin(a) * ro
        rings.append([bm.verts.new((xin, cy, cz)), bm.verts.new((xout, cy, cz)), bm.verts.new((xout, oy, oz)), bm.verts.new((xin, oy, oz))])
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(4):
            j = (i + 1) % 4
            bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
    for idx in (0, -1):
        rr = rings[idx]
        bm.faces.new((rr[0], rr[1], rr[2], rr[3]) if idx == -1 else (rr[3], rr[2], rr[1], rr[0]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return car_from_bm(name, bm, material, parent, sharp=35)


def build_cars():
    reset()
    RIDES.clear()
    GEOM.clear()
    PAINT = mat("paint", (0.12, 0.53, 0.9), rough=0.32, metal=0.35, coat=1.0)
    GLASS = mat("glass", (0.06, 0.09, 0.13), rough=0.05, metal=0.3, coat=1.0)
    TRIM = mat("trim", (0.07, 0.07, 0.08), rough=0.55)
    TYRE = mat("tyre", (0.05, 0.05, 0.05), rough=0.85)
    RIM = mat("rim", (0.82, 0.83, 0.86), rough=0.2, metal=1.0)
    CHROME = mat("chrome", (0.9, 0.9, 0.92), rough=0.1, metal=1.0)
    LIGHT = mat("light", (1.0, 0.96, 0.82), emit=3.0)
    TAIL = mat("taillight", (0.95, 0.08, 0.1), rough=0.2, emit=2.0)
    BUN = mat("bun", (0.9, 0.62, 0.3), rough=0.75, sheen=0.4)
    SAUSAGE = mat("sausage", (0.68, 0.2, 0.14), rough=0.35, coat=0.6)
    MUSTARD = mat("mustard", (1.0, 0.8, 0.08), rough=0.4)
    KETCHUP = mat("ketchup", (0.85, 0.08, 0.06), rough=0.3)
    URETHANE = mat("accent_urethane", (1.0, 0.86, 0.42), rough=0.5)
    FLAME = mat("flame", (1.0, 0.45, 0.08), emit=4.0)
    WHITE = mat("white", (0.95, 0.95, 0.94), rough=0.4)
    GOLD_C = mat("gold", (1.0, 0.77, 0.3), rough=0.25, metal=1.0)
    ACCENT = mat("accent", (0.96, 0.96, 0.95), rough=0.35, coat=0.6)  # optional stripes/trim, recoloured apart from paint

    def own(prefix, m):
        """Copy of a fixed material that a ride colour may repaint: `accent_<name>` takes the optional accent (unset,
        it keeps the built-in look); `paint_<name>` is a natural material (bun, wood, rug) softly tinted by the paint
        only when the rider asked for a tint."""
        name = f"{prefix}_{m.name}"
        if name not in MATS:
            k = m.copy()
            k.name = name
            MATS[name] = k
        return MATS[name]

    ACC_RIM, ACC_TRIM, ACC_CHROME, ACC_GOLD = own("accent", RIM), own("accent", TRIM), own("accent", CHROME), own("accent", GOLD_C)
    NAT_BUN = own("paint", BUN)
    NAT_WOOD = mat("paint_wood", (0.78, 0.56, 0.32), rough=0.6)
    NAT_RUG = mat("paint_rug", (0.58, 0.1, 0.13), rough=0.8, sheen=0.4)

    def wheel(pre, x, y, r, parent, w=0.28, side=1, offroad=False, dish=0.0):
        M = T((x, y, r)) @ R((0, math.pi / 2 * side, 0))
        t_wave = (lambda a, z: 1.0 + (0.042 if abs(z) < w * 0.4 else 0.0) * math.cos(a * 14)) if offroad else None
        lathe(f"{pre}_tyre", [(-w * 0.48, r * 0.56), (-w * 0.54, r * 0.8), (-w * 0.36, r), (w * 0.36, r), (w * 0.54, r * 0.8), (w * 0.48, r * 0.56)], TYRE, parent, seg=14, M=M, wave=t_wave, caps=(False, False))
        lathe(f"{pre}_rim", [(-w * 0.45, r * 0.58), (w * 0.36, r * 0.58), (w * 0.45, r * 0.54), (w * 0.26 - dish, r * 0.45), (w * 0.24 - dish, r * 0.17), (w * 0.45, 0.0)], ACC_RIM, parent, seg=14, M=M, caps=(True, False))
        car_spokes(f"{pre}_spokes", x, y, r, w, side, ACC_RIM, parent)
        rbox(f"{pre}_caliper", (w * 0.22, r * 0.24, r * 0.28), (x + side * w * 0.1, y + r * 0.26, r + r * 0.22), ACCENT, parent, seg=0)

    def smallwheel(pre, x, y, z, r, w, parent, tyre=None, rim=None):
        M = T((x, y, z)) @ R((0, math.pi / 2, 0))
        lathe(f"{pre}_tyre", [(-w / 2, r * 0.56), (-w * 0.54, r * 0.85), (-w * 0.26, r), (w * 0.26, r), (w * 0.54, r * 0.85), (w / 2, r * 0.56)], tyre or TYRE, parent, seg=14, M=M, caps=(False, False))
        lathe(f"{pre}_hub", [(-w * 0.46, r * 0.58), (w * 0.38, r * 0.58), (w * 0.46, r * 0.24), (w * 0.5, 0.0)], rim or ACC_RIM, parent, seg=12, M=M, caps=(True, False))

    def car_body_stations(L, W, wr, hood, belt, nose, deck, ws, rb, nose_taper=0.76, rear_taper=0.84, fender_flare=0.05, hood_crown=0.055, deck_crown=0.03):
        """Build 9 sculpted automotive Y-stations with tapered nose, flared fender haunches, belt crease, and crowned hood/deck."""
        h, hw, t = L / 2, W / 2, wr * 0.52
        wyf, wyr = -L * 0.32, L * 0.32
        def prof(y, xw, zb, zf, z_top, crown, tuck=0.92):
            return [(0.0, zb), (xw * tuck, zb + 0.02), (xw, zf), (xw * 0.96, z_top - 0.04), (xw * 0.82, z_top), (0.0, z_top + crown)]
        return [
            (-h, prof(-h, hw * nose_taper, t + 0.04, (nose + t) * 0.52, nose, hood_crown * 0.4, 0.86)),
            (-h + 0.22, prof(-h + 0.22, hw * (0.9 + nose_taper * 0.1), t + 0.01, hood * 0.58, hood - 0.02, hood_crown * 0.85, 0.9)),
            (wyf, prof(wyf, hw + fender_flare, t, hood * 0.65, hood + 0.02, hood_crown, 0.91)),
            (ws, prof(ws, hw * 0.99, t, belt * 0.62, belt, 0.02, 0.92)),
            (0.0, prof(0.0, hw * 0.98, t, belt * 0.62, belt, 0.015, 0.92)),
            (wyr - 0.3, prof(wyr - 0.3, hw + fender_flare * 0.85, t, belt * 0.64, belt + 0.01, deck_crown * 0.5, 0.92)),
            (rb, prof(rb, hw + fender_flare * 0.4, t + 0.01, deck * 0.65, deck, deck_crown, 0.91)),
            (h - 0.18, prof(h - 0.18, hw * (0.92 + rear_taper * 0.08), t + 0.03, deck * 0.68, deck - 0.02, deck_crown * 0.8, 0.9)),
            (h, prof(h, hw * rear_taper, t + 0.06, deck * 0.72, deck - 0.08, deck_crown * 0.4, 0.86)),
        ]

    def car_fascia(pre, root, L, W, wr, nose, deck, belt, grille_h=None, round_hl=False, slats=3, bullbar=False, splitter=True, quad_ex=False):
        h, hw, t = L / 2, W / 2, wr * 0.52
        gh = grille_h or (nose - t) * 0.46
        gz = (nose + t) * 0.5 + 0.04
        # Sculpted front & rear bumpers + lower splitter/diffuser
        rbox(f"{pre}_bumperF", (W * 0.88, 0.16, 0.15), (0, -h - 0.015, t + 0.07), TRIM, root, b=0.4, seg=1)
        if splitter:
            rbox(f"{pre}_lipF", (W * 0.84, 0.12, 0.045), (0, -h - 0.055, t + 0.015), ACCENT, root, b=0.35, seg=1)
        rbox(f"{pre}_bumperR", (W * 0.9, 0.16, 0.16), (0, h + 0.015, t + 0.08), TRIM, root, b=0.4, seg=1)
        # Recessed front grille + chrome surround + slats
        rbox(f"{pre}_grille", (W * 0.46, 0.07, gh), (0, -h - 0.004, gz), TRIM, root, b=0.3, seg=1)
        for k in range(slats):
            sz = gz + (k - (slats - 1) / 2) * (gh * 0.65 / max(1, slats - 1)) if slats > 1 else gz
            rbox(f"{pre}_slat{k}", (W * 0.42, 0.024, 0.02), (0, -h - 0.036, sz), CHROME, root, seg=0)
        rbox(f"{pre}_badge", (0.11, 0.024, 0.055), (0, -h - 0.042, gz), ACCENT, root, b=0.35, seg=1)
        if bullbar:
            tube(f"{pre}_bullbar", [(-W * 0.34, -h - 0.09, t + 0.05), (-W * 0.3, -h - 0.12, gz + gh * 0.55), (W * 0.3, -h - 0.12, gz + gh * 0.55), (W * 0.34, -h - 0.09, t + 0.05)], 0.032, CHROME, root, res=2)
            rbox(f"{pre}_skid", (W * 0.42, 0.12, 0.08), (0, -h - 0.04, t + 0.01), ACC_RIM, root, b=0.3, seg=1, rot=(0.45, 0, 0))
        # Headlights & taillights
        hl_z = max(t + 0.16, nose - 0.12)
        tl_z = max(t + 0.2, deck - 0.14)
        for sx in (-1, 1):
            if round_hl:
                M_hl = T((sx * (hw * 0.66), -h + 0.02, hl_z)) @ R((math.pi / 2, 0, 0))
                lathe(f"{pre}_hlb{sx}", [(-0.04, 0.11), (0.04, 0.115), (0.05, 0.0)], CHROME, root, seg=12, M=M_hl, caps=(True, False))
                lathe(f"{pre}_hl{sx}", [(0.02, 0.085), (0.055, 0.085), (0.065, 0.0)], LIGHT, root, seg=12, M=M_hl, caps=(True, False))
            else:
                rbox(f"{pre}_hlb{sx}", (0.34, 0.08, 0.13), (sx * (hw * 0.64), -h + 0.01, hl_z), TRIM, root, b=0.35, seg=1, rot=(0, 0, sx * 0.16))
                rbox(f"{pre}_hl{sx}", (0.29, 0.07, 0.09), (sx * (hw * 0.64), -h - 0.012, hl_z), LIGHT, root, b=0.4, seg=1, rot=(0, 0, sx * 0.16))
            rbox(f"{pre}_fog{sx}", (0.14, 0.05, 0.06), (sx * (hw * 0.62), -h - 0.04, t + 0.09), LIGHT, root, b=0.35, seg=0)
            rbox(f"{pre}_tl{sx}", (0.32, 0.07, 0.1), (sx * (hw * 0.64), h - 0.005, tl_z), TAIL, root, b=0.35, seg=1, rot=(0, 0, -sx * 0.1))
            if quad_ex:
                for dx in (-0.06, 0.06):
                    lathe(f"{pre}_ex{sx}{dx}", [(-0.05, 0.036), (0.06, 0.036)], CHROME, root, seg=6, M=T((sx * (W * 0.28) + dx, h + 0.05, t + 0.04)) @ R((math.pi / 2, 0, 0)), caps=(True, True))
            else:
                lathe(f"{pre}_ex{sx}", [(-0.05, 0.04), (0.06, 0.04)], CHROME, root, seg=6, M=T((sx * (W * 0.28), h + 0.05, t + 0.04)) @ R((math.pi / 2, 0, 0)), caps=(True, True))
        rbox(f"{pre}_tbar", (W * 0.56, 0.03, 0.035), (0, h + 0.01, tl_z), TAIL, root, seg=0)
        for sy in (-1, 1):
            rbox(f"{pre}_plate{sy}", (0.4, 0.03, 0.11), (0, sy * (h + 0.09), t + 0.095), WHITE, root, b=0.3, seg=1)

    def car_cabin_open(pre, root, W, belt, roof, ws, rf, rr, rb, cabin_w=0.86, tumble=0.82, max_z=None, arch_trim=TRIM, seat_y=None, wheel_y=0.32, L=4.0, wr=0.32, rider=0.65, upright_c=False):
        """Glass cabin with genuine open sunroof, interior silhouette, A/B/C pillars, and mirrors."""
        sy_pos = seat_y if seat_y is not None else (rf + min(0.55, (rr - rf) * 0.4))
        g = [(ws - 0.02, belt - 0.03), (rf, roof), (rr, roof), (rb + 0.02, belt - 0.03)]
        cab = extrude_profile(f"{pre}_cabin", g, W * cabin_w, GLASS, root, top_taper=tumble, z_split=belt + 0.02, bevel=0.07, seg=2)
        bm = bmesh.new()
        bm.from_mesh(cab.data)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z > 0.6 and f.calc_center_median().z > roof - 0.06], context="FACES")
        bm.to_mesh(cab.data)
        bm.free()
        rw = W * cabin_w * tumble + 0.05
        hole_w, hole_l = min(0.84, rw - 0.22), 0.74
        y0, y1 = sy_pos - hole_l / 2, sy_pos + hole_l / 2
        for a, b_ in ((rf + 0.01, y0), (y1, rr - 0.01)):
            if b_ - a > 0.04:
                rbox(f"{pre}_roof{a:.2f}", (rw, b_ - a, 0.075), (0, (a + b_) / 2, roof), PAINT, root, b=0.35, seg=1)
        for side in (-1, 1):
            rbox(f"{pre}_rail{side}", ((rw - hole_w) / 2, hole_l + 0.02, 0.075), (side * (rw + hole_w) / 4, sy_pos, roof), PAINT, root, b=0.35, seg=1)
            rbox(f"{pre}_srfx{side}", (0.04, hole_l + 0.06, 0.04), (side * (hole_w / 2 + 0.01), sy_pos, roof + 0.018), TRIM, root, seg=0)
            xb, xr = side * (W * cabin_w / 2 - 0.01), side * (W * cabin_w * tumble / 2 - 0.01)
            tube(f"{pre}_apillar{side}", [(xb, ws, belt), (xr, rf, roof)], 0.036, PAINT, root, res=1, bev=0)
            tube(f"{pre}_cpillar{side}", [(xr, rr, roof), (xb, rb, belt)], 0.046 if not upright_c else 0.055, PAINT, root, res=1, bev=0)
            mid = (rf + rr) / 2
            rbox(f"{pre}_pillar{side}", (0.05, 0.1, roof - belt), (side * (W * cabin_w * (1 + tumble) / 4 + 0.005), mid, (roof + belt) / 2), PAINT, root, b=0.3, seg=0, rot=(0, -side * math.atan((1 - tumble) * W * cabin_w / 2 / (roof - belt)), 0))
            rbox(f"{pre}_sill{side}", (0.05, rb - ws, 0.04), (xb, (rb + ws) / 2, belt), TRIM, root, seg=0)
            # Sculpted wing mirrors on angled stalks
            tube(f"{pre}_mstalk{side}", [(side * (W * 0.46), ws + 0.1, belt), (side * (W / 2 + 0.06), ws + 0.14, belt + 0.06)], 0.018, TRIM, root, res=1, bev=0)
            rbox(f"{pre}_mirror{side}", (0.16, 0.095, 0.09), (side * (W / 2 + 0.075), ws + 0.15, belt + 0.07), PAINT, root, b=0.4, seg=1)
            rbox(f"{pre}_mglass{side}", (0.1, 0.012, 0.06), (side * (W / 2 + 0.08), ws + 0.195, belt + 0.07), CHROME, root, seg=0)
            # Side skirt, handle, accent stripe, and door seams
            rbox(f"{pre}_skirt{side}", (0.06, L * 0.42, 0.085), (side * (W / 2 + 0.01), 0, wr * 0.52 + 0.045), TRIM, root, b=0.35, seg=1)
            tube(f"{pre}_handle{side}", [(side * (W / 2 + 0.005), sy_pos - 0.05, belt - 0.12), (side * (W / 2 + 0.012), sy_pos + 0.08, belt - 0.12)], 0.022, CHROME, root, res=1, bev=0)
            rbox(f"{pre}_stripe{side}", (0.022, L * 0.56, 0.05), (side * (W / 2 + 0.002), 0.04, belt - 0.16), ACCENT, root, seg=0)
            for dy in (ws + 0.06, sy_pos + 0.36):
                rbox(f"{pre}_door{side}{dy:.2f}", (0.014, 0.016, belt - wr * 0.52 - 0.14), (side * (W / 2 - 0.002), dy, (belt + wr * 0.52) / 2), TRIM, root, seg=0)
        for ay in (y0, y1):
            rbox(f"{pre}_srfy{ay:.2f}", (hole_w + 0.06, 0.04, 0.04), (0, ay, roof + 0.018), TRIM, root, seg=0)
        # Interior dark dash + seatback behind rider so transparent glass reads with depth
        rbox(f"{pre}_dash", (W * cabin_w * 0.8, 0.24, 0.16), (0, ws + 0.16, belt - 0.02), TRIM, root, b=0.3, seg=1)
        rbox(f"{pre}_seatback", (0.48, 0.14, 0.32), (0, sy_pos + 0.22, belt - 0.02), TRIM, root, b=0.35, seg=1)
        # Wheels + flared arches + wheel-well backing drums
        for sx in (-1, 1):
            for sy in (-1, 1):
                wy = sy * L * wheel_y
                wheel(f"{pre}_w{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", sx * (W / 2 - 0.06), wy, wr, root, w=0.32, side=sx, offroad=(arch_trim == TRIM and wr > 0.38))
                car_arch(f"{pre}_arch{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", sx, wy, wr, W / 2, arch_trim, root)
                lathe(f"{pre}_well{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", [(-0.16, wr + 0.04), (0.16, wr + 0.04)], TRIM, root, seg=8, M=T((sx * (W / 2 - 0.16), wy, wr)) @ R((0, math.pi / 2, 0)), caps=(True, True))
        top_z = max_z if max_z is not None else (roof + 0.038)
        hip = top_z + 0.035 - CHIN * rider / 0.3
        ride(pre[4:], 0.3, (0, sy_pos, hip), rider, ROOF)
        return sy_pos

    # 1. compact: nimble rounded city hatch with oval headlights, cheek arches, roof lip
    cp_root = empty("car_compact")
    car_loft_y("car_compact_body", car_body_stations(3.45, 1.66, 0.31, 0.78, 0.84, 0.66, 0.86, -0.72, 1.32, nose_taper=0.72, rear_taper=0.8, fender_flare=0.055, hood_crown=0.065), PAINT, cp_root)
    car_fascia("car_compact", cp_root, 3.45, 1.66, 0.31, 0.66, 0.86, 0.84, round_hl=True, slats=2)
    car_cabin_open("car_compact", cp_root, 1.66, 0.84, 1.44, -0.72, -0.22, 0.76, 1.32, cabin_w=0.86, tumble=0.8, max_z=1.50, arch_trim=PAINT, L=3.45, wr=0.31)
    rbox("car_compact_lip", (1.06, 0.18, 0.045), (0, 0.78, 1.46), PAINT, cp_root, b=0.4, seg=1, rot=(0.14, 0, 0))

    # 2. hatchback: sporty hot hatch with hood vent, swept headlights, two-tone rear wing & diffuser
    hb_root = empty("car_hatchback")
    car_loft_y("car_hatchback_body", car_body_stations(3.95, 1.76, 0.33, 0.8, 0.88, 0.64, 0.98, -0.82, 1.74, nose_taper=0.76, rear_taper=0.84, fender_flare=0.06, hood_crown=0.05), PAINT, hb_root)
    rbox("car_hatchback_hoodvent", (0.58, 0.34, 0.04), (0, -1.25, 0.78), TRIM, hb_root, b=0.35, seg=1)
    car_fascia("car_hatchback", hb_root, 3.95, 1.76, 0.33, 0.64, 0.98, 0.88, slats=3)
    car_cabin_open("car_hatchback", hb_root, 1.76, 0.88, 1.48, -0.82, -0.24, 1.38, 1.74, cabin_w=0.86, tumble=0.81, max_z=1.55, arch_trim=TRIM, L=3.95, wr=0.33)
    rbox("car_hatchback_wing", (1.26, 0.24, 0.045), (0, 1.4, 1.51), ACCENT, hb_root, b=0.4, seg=1, rot=(0.14, 0, 0))
    for k in (-1, 0, 1):
        rbox(f"car_hatchback_diff{k}", (0.04, 0.12, 0.09), (k * 0.22, 1.97, 0.24), TRIM, hb_root, seg=0)

    # 3. suv: rugged 4x4 with bull bar, knobby tyres, roof rack + light bar, rear spare wheel
    sv_root = empty("car_suv")
    car_loft_y("car_suv_body", car_body_stations(4.45, 1.94, 0.43, 1.14, 1.2, 0.98, 1.22, -0.96, 2.04, nose_taper=0.86, rear_taper=0.9, fender_flare=0.06, hood_crown=0.055), PAINT, sv_root)
    car_fascia("car_suv", sv_root, 4.45, 1.94, 0.43, 0.98, 1.22, 1.2, grille_h=0.28, slats=4, bullbar=True, splitter=False)
    car_cabin_open("car_suv", sv_root, 1.94, 1.2, 1.92, -0.96, -0.45, 1.76, 2.04, cabin_w=0.88, tumble=0.86, max_z=2.03, arch_trim=TRIM, L=4.45, wr=0.43, upright_c=True)
    for side in (-1, 1):
        rbox(f"car_suv_rack{side}", (0.06, 1.95, 0.055), (side * 0.62, 0.66, 1.95), TRIM, sv_root, seg=0)
        rbox(f"car_suv_step{side}", (0.12, 1.75, 0.05), (side * 1.01, 0.0, 0.34), TRIM, sv_root, b=0.3, seg=1)
    for ybar in (-0.36, 0.8, 1.56):
        rbox(f"car_suv_xbar{ybar:.2f}", (1.28, 0.05, 0.04), (0, ybar, 1.95), TRIM, sv_root, seg=0)
    rbox("car_suv_lightbar", (1.16, 0.09, 0.07), (0, -0.36, 1.99), LIGHT, sv_root, b=0.35, seg=1)
    M_sp = T((0, 2.28, 0.98)) @ R((math.pi / 2, 0, 0))
    lathe("car_suv_spare_tyre", [(-0.11, 0.19), (-0.11, 0.33), (0.11, 0.33), (0.11, 0.19)], TYRE, sv_root, seg=14, M=M_sp, caps=(False, False))
    lathe("car_suv_spare_cover", [(0.08, 0.21), (0.12, 0.12), (0.13, 0.0)], ACCENT, sv_root, seg=14, M=M_sp, caps=(True, False))

    # 4. sports: low-slung mid-engine coupe with sculpted fender arches, side scoops, GT wing & quad exhausts
    sp_root = empty("car_sports")
    sp_st = car_body_stations(4.36, 1.92, 0.34, 0.64, 0.74, 0.44, 0.8, -0.55, 1.42, nose_taper=0.72, rear_taper=0.86, fender_flare=0.08, hood_crown=0.01)
    # Sculpt raised front fender arches & low center hood valley directly into stations 1 & 2
    for idx, bump in ((1, 0.045), (2, 0.065)):
        y_st, pts = sp_st[idx]
        sp_st[idx] = (y_st, [pts[0], pts[1], pts[2], (pts[3][0], pts[3][1] + bump * 0.7), (pts[4][0], pts[4][1] + bump), (0.0, pts[5][1] - 0.04)])
    car_loft_y("car_sports_body", sp_st, PAINT, sp_root)
    for sx in (-1, 1):
        rbox(f"car_sports_intake{sx}", (0.05, 0.48, 0.15), (sx * 0.96, 0.88, 0.5), TRIM, sp_root, b=0.35, seg=1)
        rbox(f"car_sports_strut{sx}", (0.045, 0.1, 0.24), (sx * 0.58, 1.9, 0.86), TRIM, sp_root, seg=0)
    car_fascia("car_sports", sp_root, 4.36, 1.92, 0.34, 0.44, 0.8, 0.74, grille_h=0.14, slats=2, quad_ex=True)
    car_cabin_open("car_sports", sp_root, 1.92, 0.74, 1.18, -0.55, 0.02, 0.72, 1.42, cabin_w=0.78, tumble=0.76, max_z=1.22, arch_trim=PAINT, L=4.36, wr=0.34)
    rbox("car_sports_wing", (1.78, 0.3, 0.045), (0, 1.92, 0.98), ACCENT, sp_root, b=0.4, seg=1, rot=(-0.14, 0, 0))
    for yl in (1.46, 1.6, 1.74):
        rbox(f"car_sports_louver{yl:.2f}", (0.86, 0.04, 0.03), (0, yl, 0.79), TRIM, sp_root, seg=0)
    for k in (-1, 0, 1):
        rbox(f"car_sports_diff{k}", (0.04, 0.14, 0.11), (k * 0.22, 2.16, 0.22), TRIM, sp_root, seg=0)

    # 5. van: tall retro-modern camper van with panoramic cab-over nose, roof pod, sliding door
    vn_root = empty("car_van")
    car_loft_y("car_van_body", car_body_stations(4.95, 1.98, 0.37, 1.04, 1.32, 0.88, 1.4, -1.65, 2.4, nose_taper=0.84, rear_taper=0.92, fender_flare=0.04, hood_crown=0.04), PAINT, vn_root)
    car_fascia("car_van", vn_root, 4.95, 1.98, 0.37, 0.88, 1.4, 1.32, round_hl=True, slats=3, splitter=False)
    car_cabin_open("car_van", vn_root, 1.98, 1.32, 2.14, -1.65, -1.18, 2.26, 2.4, cabin_w=0.92, tumble=0.9, max_z=2.25, arch_trim=TRIM, wheel_y=0.34, L=4.95, wr=0.37, upright_c=True)
    rbox("car_van_camperbox", (1.16, 1.75, 0.14), (0, 1.05, 2.18), ACCENT, vn_root, b=0.4, seg=1)
    for side in (-1, 1):
        rbox(f"car_van_track{side}", (0.03, 1.65, 0.035), (side * 1.0, 0.6, 1.22), TRIM, vn_root, seg=0)
        rbox(f"car_van_seam{side}", (0.015, 0.02, 0.78), (side * 0.995, 1.4, 0.9), TRIM, vn_root, seg=0)
    rbox("car_van_barnseam", (0.02, 0.02, 0.88), (0, 2.47, 0.94), TRIM, vn_root, seg=0)

    # 6. pickup: crew-cab 4x4 with genuine recessed open cargo bed, ribbed floor, rollbar & spotlights
    pk_root = empty("car_pickup")
    # Front + crew cab hull from y = -2.6 to y = 0.56
    h_pk = 2.6
    t_pk = 0.42 * 0.52
    pk_hull = [
        (-h_pk, [(0.0, t_pk + 0.04), (0.76, t_pk + 0.06), (0.86, 0.64), (0.82, 0.96), (0.68, 1.0), (0.0, 1.02)]),
        (-2.35, [(0.0, t_pk + 0.01), (0.88, t_pk + 0.02), (0.96, 0.7), (0.92, 1.1), (0.78, 1.14), (0.0, 1.17)]),
        (-1.66, [(0.0, t_pk), (0.92, t_pk + 0.01), (1.03, 0.72), (0.97, 1.14), (0.82, 1.16), (0.0, 1.21)]),
        (-1.02, [(0.0, t_pk), (0.9, t_pk + 0.01), (0.98, 0.72), (0.96, 1.16), (0.82, 1.19), (0.0, 1.21)]),
        (0.56, [(0.0, t_pk), (0.9, t_pk + 0.01), (0.98, 0.72), (0.96, 1.16), (0.82, 1.19), (0.0, 1.2)]),
    ]
    car_loft_y("car_pickup_body", pk_hull, PAINT, pk_root)
    # Recessed cargo bed (floor + outer sculpted walls + tailgate) from y = 0.54 to y = 2.6
    rbox("car_pickup_bedfloor", (1.92, 2.04, 0.56), (0, 1.57, 0.52), PAINT, pk_root, b=0.25, seg=1)
    rbox("car_pickup_bedliner", (1.62, 1.92, 0.06), (0, 1.54, 0.8), TRIM, pk_root, seg=0)
    for k in range(-3, 4):
        rbox(f"car_pickup_bedrib{k}", (0.04, 1.84, 0.025), (k * 0.2, 1.54, 0.835), TRIM, pk_root, seg=0)
    for side in (-1, 1):
        rbox(f"car_pickup_bedwall{side}", (0.16, 2.04, 0.44), (side * 0.89, 1.57, 1.0), PAINT, pk_root, b=0.35, seg=1)
        rbox(f"car_pickup_bedrail{side}", (0.06, 1.98, 0.06), (side * 0.9, 1.57, 1.24), CHROME, pk_root, b=0.4, seg=1)
    rbox("car_pickup_tailgate", (1.92, 0.14, 0.45), (0, 2.53, 1.0), PAINT, pk_root, b=0.35, seg=1)
    rbox("car_pickup_gatehandle", (0.26, 0.03, 0.06), (0, 2.61, 1.04), CHROME, pk_root, seg=0)
    car_fascia("car_pickup", pk_root, 5.2, 1.96, 0.42, 1.0, 1.18, 1.18, grille_h=0.32, slats=4, bullbar=False, splitter=False)
    for sx in (-1, 1):
        rbox(f"car_pickup_tow{sx}", (0.06, 0.1, 0.05), (sx * 0.44, -2.66, 0.29), ACCENT, pk_root, b=0.3, seg=0)
    car_cabin_open("car_pickup", pk_root, 1.96, 1.18, 1.88, -1.02, -0.58, 0.34, 0.52, cabin_w=0.88, tumble=0.85, max_z=1.92, arch_trim=TRIM, L=5.2, wr=0.42, upright_c=True)
    tube("car_pickup_rollbar", [(-0.78, 0.66, 1.2), (-0.68, 0.66, 1.72), (0.68, 0.66, 1.72), (0.78, 0.66, 1.2)], 0.044, CHROME, pk_root, res=1, bev=0)
    for sx in (-1, 1):
        lathe(f"car_pickup_spot{sx}", [(-0.04, 0.075), (0.03, 0.08), (0.04, 0.0)], LIGHT, pk_root, seg=10, M=T((sx * 0.36, 0.62, 1.78)) @ R((math.pi / 2, 0, 0)), caps=(True, False))

    # 7. convertible: classic/sporty roadster with recessed open cockpit, bucket seats, raked chrome screen & roll hoops
    cv_root = empty("car_convertible")
    h_cv, hw_cv, t_cv = 2.1, 0.92, 0.33 * 0.52
    # Front hood body (-2.1 to -0.55)
    cv_front = [
        (-h_cv, [(0.0, t_cv + 0.04), (0.64, t_cv + 0.05), (0.72, 0.42), (0.68, 0.54), (0.56, 0.57), (0.0, 0.6)]),
        (-1.82, [(0.0, t_cv + 0.01), (0.78, t_cv + 0.02), (0.88, 0.48), (0.85, 0.68), (0.72, 0.71), (0.0, 0.75)]),
        (-1.34, [(0.0, t_cv), (0.84, t_cv + 0.01), (0.98, 0.5), (0.93, 0.72), (0.78, 0.74), (0.0, 0.78)]),
        (-0.55, [(0.0, t_cv), (0.84, t_cv + 0.01), (0.92, 0.52), (0.89, 0.79), (0.76, 0.8), (0.0, 0.82)]),
    ]
    car_loft_y("car_convertible_front", cv_front, PAINT, cv_root)
    # Recessed cockpit tub (-0.57 to 0.72): floor + low cut-down side doors
    rbox("car_convertible_floor", (1.76, 1.32, 0.22), (0, 0.08, 0.28), PAINT, cv_root, b=0.25, seg=1)
    rbox("car_convertible_carpet", (1.46, 1.18, 0.04), (0, 0.08, 0.39), TRIM, cv_root, seg=0)
    rbox("car_convertible_console", (0.2, 1.1, 0.24), (0, 0.06, 0.49), TRIM, cv_root, b=0.35, seg=1)
    for side in (-1, 1):
        rbox(f"car_convertible_door{side}", (0.14, 1.32, 0.44), (side * 0.84, 0.08, 0.58), PAINT, cv_root, b=0.35, seg=1)
        rbox(f"car_convertible_skirt{side}", (0.06, 1.7, 0.08), (side * 0.92, 0.0, t_cv + 0.045), TRIM, cv_root, b=0.35, seg=1)
        rbox(f"car_convertible_stripe{side}", (0.022, 2.3, 0.05), (side * 0.91, 0.04, 0.64), ACCENT, cv_root, seg=0)
        tube(f"car_convertible_handle{side}", [(side * 0.915, 0.05, 0.7), (side * 0.922, 0.18, 0.7)], 0.02, CHROME, cv_root, res=1, bev=0)
    # Rear deck (+0.68 to +2.1)
    cv_rear = [
        (0.68, [(0.0, t_cv), (0.84, t_cv + 0.01), (0.93, 0.54), (0.9, 0.8), (0.76, 0.82), (0.0, 0.83)]),
        (1.34, [(0.0, t_cv), (0.85, t_cv + 0.01), (0.98, 0.56), (0.93, 0.82), (0.78, 0.84), (0.0, 0.86)]),
        (1.9, [(0.0, t_cv + 0.02), (0.82, t_cv + 0.03), (0.9, 0.58), (0.85, 0.82), (0.72, 0.84), (0.0, 0.85)]),
        (h_cv, [(0.0, t_cv + 0.05), (0.74, t_cv + 0.06), (0.8, 0.62), (0.76, 0.78), (0.64, 0.8), (0.0, 0.8)]),
    ]
    car_loft_y("car_convertible_rear", cv_rear, PAINT, cv_root)
    car_fascia("car_convertible", cv_root, 4.2, 1.84, 0.33, 0.56, 0.84, 0.8, slats=2)
    for sx in (-1, 1):
        for sy in (-1, 1):
            wy = sy * 4.2 * 0.32
            wheel(f"car_convertible_w{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", sx * 0.86, wy, 0.33, cv_root, w=0.32, side=sx)
            car_arch(f"car_convertible_arch{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", sx, wy, 0.33, 0.92, PAINT, cv_root)
            lathe(f"car_convertible_well{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", [(-0.16, 0.37), (0.16, 0.37)], TRIM, cv_root, seg=8, M=T((sx * 0.76, wy, 0.33)) @ R((0, math.pi / 2, 0)), caps=(True, True))
        tube(f"car_convertible_mstalk{sx}", [(sx * 0.82, -0.58, 0.8), (sx * 0.96, -0.52, 0.86)], 0.018, TRIM, cv_root, res=1, bev=0)
        rbox(f"car_convertible_mirror{sx}", (0.15, 0.09, 0.085), (sx * 0.98, -0.51, 0.87), PAINT, cv_root, b=0.4, seg=1)
        rbox(f"car_convertible_mglass{sx}", (0.09, 0.012, 0.055), (sx * 0.98, -0.465, 0.87), CHROME, cv_root, seg=0)
    rbox("car_convertible_screen", (1.48, 0.04, 0.34), (0, -0.64, 0.96), GLASS, cv_root, b=0.3, seg=1, rot=(-0.58, 0, 0))
    tube("car_convertible_frame", [(-0.75, -0.56, 0.8), (-0.74, -0.73, 1.12), (0.74, -0.73, 1.12), (0.75, -0.56, 0.8)], 0.026, CHROME, cv_root, res=2)
    rbox("car_convertible_dash", (1.54, 0.24, 0.16), (0, -0.52, 0.76), TRIM, cv_root, b=0.35, seg=1)
    ring("car_convertible_wheel", 0.145, 0.022, (-0.36, -0.34, 0.84), TRIM, cv_root, rot=(1.08, 0, 0), n=16, minor=5)
    tube("car_convertible_col", [(-0.36, -0.46, 0.76), (-0.36, -0.34, 0.84)], 0.02, TRIM, cv_root, res=1, bev=0)
    for x in (-0.36, 0.36):
        rbox(f"car_convertible_seat{x}", (0.44, 0.42, 0.16), (x, 0.08, 0.48), ACC_TRIM, cv_root, b=0.35, seg=1)
        rbox(f"car_convertible_back{x}", (0.42, 0.13, 0.38), (x, 0.34, 0.68), ACC_TRIM, cv_root, b=0.4, seg=1, rot=(0.2, 0, 0))
        rbox(f"car_convertible_headrest{x}", (0.24, 0.1, 0.14), (x, 0.4, 0.9), ACCENT, cv_root, b=0.4, seg=1)
        tube(f"car_convertible_hoop{x}", [(x - 0.17, 0.66, 0.82), (x - 0.14, 0.7, 1.14), (x + 0.14, 0.7, 1.14), (x + 0.17, 0.66, 0.82)], 0.032, CHROME, cv_root, res=2)
    ride("convertible", 0.3, (-0.36, 0.08, 0.62), 0.52, CONV)

    # 8. motorcycle: café/sport-naked bike with sculpted tank, twin USD forks, finned engine, megaphone exhaust, spoked wheels
    mc = empty("car_motorcycle")
    for y, n, tw in ((-0.78, "F", 0.095), (0.78, "B", 0.125)):
        M = T((0, y, 0.34)) @ R((0, math.pi / 2, 0))
        lathe(f"car_motorcycle_tyre{n}", [(-tw, 0.23), (-tw * 1.1, 0.295), (-tw * 0.52, 0.34), (tw * 0.52, 0.34), (tw * 1.1, 0.295), (tw, 0.23)], TYRE, mc, seg=18, M=M, caps=(False, False))
        lathe(f"car_motorcycle_rim{n}", [(-tw * 0.8, 0.0), (-tw * 0.72, 0.24), (-tw * 0.42, 0.21), (tw * 0.42, 0.21), (tw * 0.72, 0.24), (tw * 0.8, 0.0)], ACC_RIM, mc, seg=16, M=M, caps=(False, False))
        for side in (-1, 1):
            car_spokes(f"car_motorcycle_spokes{n}{side}", 0.0, y, 0.34, tw * 1.2, side, ACC_RIM, mc)
    tube("car_motorcycle_frame", [(0, 0.78, 0.36), (0, 0.3, 0.56), (0, -0.25, 0.72), (0, -0.5, 0.86)], 0.052, CHROME, mc, res=2)
    for fx in (-0.08, 0.08):
        tube(f"car_motorcycle_forkL{fx}", [(fx, -0.78, 0.34), (fx, -0.66, 0.62)], 0.028, CHROME, mc, res=1, bev=0)
        tube(f"car_motorcycle_forkU{fx}", [(fx, -0.66, 0.62), (fx * 0.65, -0.52, 0.99)], 0.035, ACC_GOLD, mc, res=1, bev=0)
        tube(f"car_motorcycle_swing{fx}", [(fx * 1.35, 0.78, 0.34), (fx * 1.25, 0.22, 0.42)], 0.024, TRIM, mc, res=1, bev=0)
        tube(f"car_motorcycle_shock{fx}", [(fx * 1.35, 0.7, 0.4), (fx * 1.2, 0.42, 0.68)], 0.022, ACCENT, mc, res=1, bev=0)
    rbox("car_motorcycle_clamp", (0.2, 0.08, 0.035), (0, -0.53, 0.96), TRIM, mc, b=0.3, seg=1, rot=(-0.38, 0, 0))
    for side in (-1, 1):
        rbox(f"car_motorcycle_peg{side}", (0.13, 0.045, 0.032), (side * 0.19, 0.14, 0.4), TRIM, mc, seg=0)
        rbox(f"car_motorcycle_fairing{side}", (0.055, 0.44, 0.23), (side * 0.165, -0.32, 0.67), PAINT, mc, b=0.4, seg=1, rot=(0.14, side * 0.12, side * 0.15))
        rbox(f"car_motorcycle_fin{side}", (0.035, 0.34, 0.024), (side * 0.17, 0.0, 0.56), TRIM, mc, seg=0)
    lathe("car_motorcycle_disc", [(0.082, 0.175), (0.094, 0.175), (0.094, 0.0)], RIM, mc, seg=16, M=T((0, -0.78, 0.34)) @ R((0, math.pi / 2, 0)), caps=(False, False))
    rbox("car_motorcycle_caliper", (0.04, 0.08, 0.09), (0.085, -0.66, 0.44), ACCENT, mc, seg=0)
    rbox("car_motorcycle_stripe", (0.055, 0.5, 0.025), (0, -0.27, 0.995), ACCENT, mc, seg=0)
    mh = [hand(0.5, (0, 0.12, 0.9), 0.55, MOTO, s) for s in (-1, 1)]
    tube("car_motorcycle_bars", [(mh[0].x, mh[0].y, mh[0].z), (-0.12, -0.5, 1.0), (0.12, -0.5, 1.0), (mh[1].x, mh[1].y, mh[1].z)], 0.025, TRIM, mc, res=2)
    for side, hp in zip((-1, 1), mh):
        tube(f"car_motorcycle_grip{side}", [(hp.x - side * 0.05, hp.y - 0.02, hp.z), (hp.x + side * 0.05, hp.y + 0.02, hp.z)], 0.036, TYRE, mc, res=1, bev=0)
        rbox(f"car_motorcycle_mirror{side}", (0.09, 0.04, 0.055), (hp.x + side * 0.06, hp.y + 0.02, hp.z + 0.05), TRIM, mc, b=0.35, seg=1)
    GEOM["motorcycle"] = {"grips": [[round(c, 4) for c in hp] for hp in mh]}
    ellip("car_motorcycle_tank", (0.23, 0.33, 0.165), (0, -0.26, 0.85), PAINT, mc, seg=18, rings=10, deform=lambda c: Vector((c.x * (1 - 0.32 * max(0.0, c.y)), c.y, c.z)))
    lathe("car_motorcycle_cap", [(0.0, 0.04), (0.015, 0.04), (0.02, 0.0)], CHROME, mc, seg=10, M=T((0, -0.3, 1.01)), caps=(True, False))
    ellip("car_motorcycle_cowl", (0.16, 0.17, 0.14), (0, -0.54, 0.93), PAINT, mc, seg=14, rings=8)
    rbox("car_motorcycle_flyscreen", (0.21, 0.035, 0.15), (0, -0.58, 1.05), GLASS, mc, b=0.4, seg=1, rot=(-0.55, 0, 0))
    rbox("car_motorcycle_seat", (0.26, 0.56, 0.095), (0, 0.18, 0.8), ACC_TRIM, mc, b=0.45, seg=1, rot=(0.08, 0, 0))
    ellip("car_motorcycle_tailcowl", (0.16, 0.25, 0.095), (0, 0.67, 0.74), PAINT, mc, seg=14, rings=8)
    ellip("car_motorcycle_fender", (0.135, 0.31, 0.21), (0, 0.78, 0.42), PAINT, mc, seg=14, rings=8, keep=lambda c: c.z > 0.3)
    ellip("car_motorcycle_ffender", (0.125, 0.25, 0.17), (0, -0.8, 0.46), PAINT, mc, seg=14, rings=8, keep=lambda c: c.z > 0.3)
    rbox("car_motorcycle_engine", (0.32, 0.44, 0.31), (0, 0.0, 0.5), RIM, mc, b=0.3, seg=1)
    tube("car_motorcycle_exhaust", [(0.18, -0.08, 0.44), (0.22, 0.36, 0.37), (0.23, 0.88, 0.5)], 0.048, CHROME, mc, radii=[0.7, 0.9, 1.25], res=2)
    lathe("car_motorcycle_hlbezel", [(-0.02, 0.115), (0.03, 0.12), (0.04, 0.0)], CHROME, mc, seg=14, M=T((0, -0.63, 0.92)) @ R((math.pi / 2, 0, 0)), caps=(True, False))
    lathe("car_motorcycle_hl", [(0, 0.095), (0.045, 0.098), (0.06, 0.0)], LIGHT, mc, seg=14, M=T((0, -0.645, 0.92)) @ R((math.pi / 2, 0, 0)), caps=(True, False))
    rbox("car_motorcycle_tl", (0.17, 0.045, 0.06), (0, 0.91, 0.72), TAIL, mc, b=0.4, seg=1)
    ride("motorcycle", 0.5, (0, 0.12, 0.9), 0.55, MOTO)

    # 9. hotdog: iconic Wienermobile with split toasted bun, grilled sausage, char marks, mustard/ketchup, kart chassis & fenders
    hd = empty("car_hotdog")
    for side in (-1, 1):
        ellip(f"car_hotdog_bun{side}", (0.56, 2.26, 0.38), (side * 0.38, 0, 0.74), NAT_BUN, hd, seg=18, rings=10, rot=(0, side * 0.12, 0), deform=lambda c: Vector((c.x, c.y, c.z * (1 + 0.18 * max(0.0, c.z)))))
    lathe("car_hotdog_sausage", [(-2.58, 0.0), (-2.5, 0.22), (-2.34, 0.33), (2.34, 0.33), (2.5, 0.22), (2.58, 0.0)], SAUSAGE, hd, seg=18, M=T((0, 0, 1.02)) @ R((math.pi / 2, 0, 0)), caps=(False, False))
    for gy in (-1.75, -1.25, 0.45, 0.95, 1.45, 1.95):
        rbox(f"car_hotdog_sear{gy:.2f}", (0.48, 0.06, 0.04), (0, gy, 1.335), TRIM, hd, seg=0, rot=(0, 0, 0.22))
    tube("car_hotdog_mustard", [(math.sin(i * 1.55) * 0.18, 0.38 + i * 0.21, 1.35) for i in range(9)], 0.052, MUSTARD, hd, res=2)
    tube("car_hotdog_ketchup", [(math.sin(i * 1.6 + 1.5) * 0.17, -2.12 + i * 0.16, 1.34) for i in range(7)], 0.046, KETCHUP, hd, res=2)
    ring("car_hotdog_collar", 0.28, 0.045, (0, -0.38, 1.32), TRIM, hd, n=16, scale=(0.92, 1.25), minor=6)
    rbox("car_hotdog_screen", (0.68, 0.04, 0.24), (0, -0.92, 1.45), GLASS, hd, b=0.35, seg=1, rot=(-0.52, 0, 0))
    tube("car_hotdog_scrim", [(-0.32, -0.84, 1.32), (-0.31, -0.97, 1.55), (0.31, -0.97, 1.55), (0.32, -0.84, 1.32)], 0.022, CHROME, hd, res=2)
    rbox("car_hotdog_chassis", (1.64, 4.35, 0.18), (0, 0, 0.44), PAINT, hd, b=0.4, seg=1)
    for sy in (-1, 1):
        tube(f"car_hotdog_nudge{sy}", [(-0.68, sy * 2.15, 0.4), (-0.64, sy * 2.28, 0.4), (0.64, sy * 2.28, 0.4), (0.68, sy * 2.15, 0.4)], 0.04, CHROME, hd, res=2)
    for side in (-1, 1):
        M_hhl = T((side * 0.52, -2.18, 0.52)) @ R((math.pi / 2, 0, 0))
        lathe(f"car_hotdog_hlb{side}", [(-0.02, 0.115), (0.03, 0.12), (0.04, 0.0)], CHROME, hd, seg=12, M=M_hhl, caps=(True, False))
        lathe(f"car_hotdog_hl{side}", [(0, 0.095), (0.04, 0.1), (0.055, 0.0)], LIGHT, hd, seg=12, M=M_hhl, caps=(True, False))
        rbox(f"car_hotdog_tl{side}", (0.22, 0.055, 0.11), (side * 0.52, 2.17, 0.52), TAIL, hd, b=0.4, seg=1)
        lathe(f"car_hotdog_ex{side}", [(-0.05, 0.042), (0.06, 0.042)], CHROME, hd, seg=8, M=T((side * 0.34, 2.22, 0.38)) @ R((math.pi / 2, 0, 0)), caps=(True, True))
    for sx in (-1, 1):
        for sy in (-1, 1):
            wy = sy * 1.4
            wheel(f"car_hotdog_w{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", sx * 0.84, wy, 0.35, hd, w=0.36, side=sx, dish=0.03)
            car_arch(f"car_hotdog_arch{'L' if sx < 0 else 'R'}{'F' if sy < 0 else 'B'}", sx, wy, 0.35, 0.88, PAINT, hd, flare=0.1, thick=0.05)
    ride("hotdog", 0.3, (0, -0.4, 1.24), 0.52, WAVE)

    # --- fun rides, modelled at map scale (1 unit = 1 avatar height)

    # 10. skateboard: continuous concave popsicle deck with kicktails, grip tape, detailed trucks & conical urethane wheels
    sk = empty("car_skateboard")
    sk_us = [-1.0, -0.6, -0.25, 0.0, 0.25, 0.6, 1.0]
    sk_ys = [-0.41, -0.35, -0.28, -0.21, -0.1, 0.0, 0.1, 0.21, 0.28, 0.35, 0.41]
    def sk_w(y):
        t = max(0.0, (abs(y) - 0.24) / 0.17)
        return 0.105 * (1.0 - 0.62 * t * t)
    def sk_z(u, y):
        kick = max(0.0, (abs(y) - 0.20) / 0.21) ** 1.65
        return 0.092 + 0.008 * u * u + 0.052 * kick
    # Build continuous popsicle deck & contoured grip tape
    bm_d = bmesh.new()
    g_d = [[bm_d.verts.new((u * sk_w(y), y, sk_z(u, y))) for u in sk_us] for y in sk_ys]
    for iy in range(len(sk_ys) - 1):
        for ix in range(len(sk_us) - 1):
            bm_d.faces.new((g_d[iy][ix], g_d[iy][ix + 1], g_d[iy + 1][ix + 1], g_d[iy + 1][ix]))
    bm_d.normal_update()
    bmesh.ops.solidify(bm_d, geom=bm_d.faces[:], thickness=0.014)
    bmesh.ops.recalc_face_normals(bm_d, faces=bm_d.faces[:])
    car_from_bm("car_skateboard_deck", bm_d, NAT_WOOD, sk, sharp=35)
    bm_g = bmesh.new()
    g_g = [[bm_g.verts.new((u * sk_w(y) * 0.93, y * 0.95, sk_z(u, y * 0.95) + 0.0015)) for u in sk_us] for y in sk_ys]
    for iy in range(len(sk_ys) - 1):
        for ix in range(len(sk_us) - 1):
            bm_g.faces.new((g_g[iy][ix], g_g[iy][ix + 1], g_g[iy + 1][ix + 1], g_g[iy + 1][ix]))
    bm_g.normal_update()
    bmesh.ops.solidify(bm_g, geom=bm_g.faces[:], thickness=-0.003)
    bmesh.ops.recalc_face_normals(bm_g, faces=bm_g.faces[:])
    car_from_bm("car_skateboard_grip", bm_g, TRIM, sk, sharp=35)
    rbox("car_skateboard_graphic", (0.16, 0.42, 0.005), (0, 0, 0.076), ACCENT, sk, seg=0)
    for s in (-1, 1):
        rbox(f"car_skateboard_base{s}", (0.06, 0.075, 0.012), (0, s * 0.2, 0.074), RIM, sk, b=0.25, seg=1)
        tube(f"car_skateboard_king{s}", [(0, s * 0.2, 0.072), (0, s * 0.185, 0.036)], 0.011, ACCENT, sk, res=1, bev=0)
        tube(f"car_skateboard_hanger{s}", [(-0.088, s * 0.2, 0.038), (0.0, s * 0.2, 0.044), (0.088, s * 0.2, 0.038)], 0.013, CHROME, sk, res=1, bev=0)
        for bx in (-0.018, 0.018):
            rbox(f"car_skateboard_bolt{s}{bx}", (0.008, 0.028, 0.004), (bx, s * 0.2, 0.097), ACCENT, sk, seg=0)
        for x in (-1, 1):
            smallwheel(f"car_skateboard_w{s}{x}", x * 0.09, s * 0.2, 0.038, 0.038, 0.036, sk, tyre=URETHANE, rim=ACC_RIM)
    ride("skateboard", 1.0, (0, 0, 0.098 + 0.3 * 0.8), 0.8, SKATE)

    # 11. scooter: sculpted deck + gusset neck, twin fork, double clamp, spoked core wheels, LED headlight & grips
    sc = empty("car_scooter")
    rbox("car_scooter_deck", (0.135, 0.5, 0.032), (0, 0.02, 0.082), PAINT, sc, b=0.4, seg=1)
    rbox("car_scooter_neck", (0.055, 0.14, 0.055), (0, -0.21, 0.115), PAINT, sc, b=0.3, seg=1, rot=(-0.55, 0, 0))
    rbox("car_scooter_grip", (0.12, 0.42, 0.006), (0, 0.03, 0.099), TRIM, sc, b=0.3, seg=1)
    rbox("car_scooter_stripe", (0.04, 0.34, 0.007), (0, 0.03, 0.101), ACCENT, sc, seg=0)
    for y, n in ((-0.28, "F"), (0.3, "B")):
        smallwheel(f"car_scooter_w{n}", 0, y, 0.072, 0.072, 0.036, sc)
        rbox(f"car_scooter_core{n}", (0.04, 0.08, 0.022), (0, y, 0.072), ACCENT, sc, seg=0)
    ellip("car_scooter_fender", (0.04, 0.09, 0.055), (0, 0.3, 0.105), TRIM, sc, seg=12, rings=8, keep=lambda c: c.z > 0.0)
    rbox("car_scooter_brake", (0.055, 0.09, 0.022), (0, 0.28, 0.155), ACCENT, sc, b=0.35, seg=1)
    sc_seat = (0, 0.0, 0.098 + 0.3 * 0.75)
    hands = [hand(1.0, sc_seat, 0.75, SCOOT, s) for s in (-1, 1)]
    by, bz = (hands[0].y + hands[1].y) / 2, (hands[0].z + hands[1].z) / 2
    for fx in (-0.026, 0.026):
        tube(f"car_scooter_fork{fx}", [(fx, -0.28, 0.072), (fx * 0.5, -0.24, 0.17)], 0.01, ACC_CHROME, sc, res=1, bev=0)
    tube("car_scooter_stem", [(0, -0.24, 0.16), (0, (by - 0.24) / 2, (bz + 0.16) / 2), (0, by, bz)], 0.02, PAINT, sc, res=2)
    rbox("car_scooter_collar", (0.052, 0.052, 0.048), (0, -0.235, 0.19), ACCENT, sc, b=0.35, seg=1)
    tube("car_scooter_bars", [(hands[0].x - 0.02, by, bz), (0, by, bz - 0.01), (hands[1].x + 0.02, by, bz)], 0.015, ACC_CHROME, sc, res=2)
    for side, hp in zip((-1, 1), hands):
        tube(f"car_scooter_grip{side}", [(hp.x - side * 0.032, hp.y, hp.z), (hp.x + side * 0.032, hp.y, hp.z)], 0.022, PAINT, sc, res=1, bev=0)
        rbox(f"car_scooter_flange{side}", (0.01, 0.05, 0.05), (hp.x - side * 0.03, hp.y, hp.z), ACCENT, sc, seg=0)
    rbox("car_scooter_clamp", (0.054, 0.054, 0.042), (0, by, bz - 0.018), TRIM, sc, b=0.4, seg=1)
    hy = -0.24 + (0.44 - 0.16) / (bz - 0.16) * (by + 0.24)
    rbox("car_scooter_hlbody", (0.055, 0.06, 0.05), (0, hy - 0.02, 0.44), TRIM, sc, b=0.35, seg=1)
    lathe("car_scooter_hl", [(0, 0.022), (0.015, 0.024), (0.022, 0.0)], LIGHT, sc, seg=12, M=T((0, hy - 0.045, 0.44)) @ R((math.pi / 2, 0, 0)), caps=(True, False))
    ride("scooter", 1.0, sc_seat, 0.75, SCOOT)
    GEOM["scooter"] = {"grips": [[round(c, 4) for c in hp] for hp in hands]}

    # 12. rocket: retro-atomic fuselage with stepped nose spire, cockpit saddle, recessed portholes, 4 delta fins & thruster bell
    rk = empty("car_rocket")
    axis = T((0, 0, 0.34)) @ R((math.pi / 2, 0, 0))
    lathe("car_rocket_hull", [(-0.47, 0.095), (-0.42, 0.122), (-0.16, 0.14), (0.14, 0.132), (0.32, 0.1), (0.43, 0.048), (0.49, 0.0)], PAINT, rk, seg=24, M=axis, caps=(True, False))
    lathe("car_rocket_nose", [(0.35, 0.088), (0.44, 0.045), (0.505, 0.0)], ACCENT, rk, seg=20, M=axis, caps=(False, False))
    lathe("car_rocket_spire", [(0.49, 0.014), (0.57, 0.006), (0.59, 0.0)], CHROME, rk, seg=10, M=axis, caps=(False, False))
    lathe("car_rocket_band", [(0.17, 0.136), (0.24, 0.126)], ACCENT, rk, seg=24, M=axis, caps=(False, False))
    lathe("car_rocket_collar", [(-0.37, 0.13), (-0.32, 0.135)], CHROME, rk, seg=20, M=axis, caps=(False, False))
    lathe("car_rocket_nozzle", [(-0.6, 0.096), (-0.52, 0.072), (-0.46, 0.088)], RIM, rk, seg=20, M=axis, caps=(False, False))
    lathe("car_rocket_nring", [(-0.61, 0.098), (-0.59, 0.098)], CHROME, rk, seg=20, M=axis, caps=(False, False))
    lathe("car_rocket_flame", [(-0.92, 0.0), (-0.75, 0.06), (-0.61, 0.086), (-0.58, 0.0)], FLAME, rk, seg=16, M=axis, caps=(False, False))
    lathe("car_rocket_core", [(-0.78, 0.0), (-0.66, 0.042), (-0.59, 0.056), (-0.58, 0.0)], LIGHT, rk, seg=12, M=axis, caps=(False, False))
    rbox("car_rocket_saddle", (0.14, 0.28, 0.06), (0, 0.05, 0.465), TRIM, rk, b=0.45, seg=1)
    tube("car_rocket_grab", [(-0.08, -0.18, 0.44), (-0.06, -0.22, 0.51), (0.06, -0.22, 0.51), (0.08, -0.18, 0.44)], 0.012, CHROME, rk, res=1, bev=0)
    for side in (-1, 1):
        ring(f"car_rocket_port{side}", 0.042, 0.012, (side * 0.13, -0.15, 0.35), CHROME, rk, rot=(0, math.pi / 2, 0), n=14)
        ellip(f"car_rocket_backing{side}", (0.008, 0.036, 0.036), (side * 0.125, -0.15, 0.35), TRIM, rk, seg=10, rings=6)
        ellip(f"car_rocket_glass{side}", (0.013, 0.038, 0.038), (side * 0.132, -0.15, 0.35), GLASS, rk, seg=12, rings=6)
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        c = Vector((math.cos(a) * 0.165, 0.36, 0.34 + math.sin(a) * 0.165))
        rbox(f"car_rocket_fin{k}", (0.024, 0.25, 0.165), c, PAINT if k % 2 else ACCENT, rk, b=0.4, seg=1, rot=(0, -a + math.pi / 2, 0), taper=(1.0, 0.42))
        lathe(f"car_rocket_pod{k}", [(-0.08, 0.0), (-0.06, 0.018), (0.06, 0.018), (0.09, 0.0)], CHROME, rk, seg=10, M=T((math.cos(a) * 0.245, 0.4, 0.34 + math.sin(a) * 0.245)) @ R((math.pi / 2, 0, 0)), caps=(False, False))
    ride("rocket", 1.0, (0, 0.05, 0.34 + 0.14 + 0.032), 0.62, ASTRIDE)

    # 13. cart: tapered wire-grid shopping cart with child seat, corner bumpers, under-tray & 4 swivel casters
    ct = empty("car_cart")
    # Tapered trapezoidal wire basket: narrower front (-Y) than rear (+Y)
    def cart_x(y, z):
        t = (z - 0.3) / 0.25
        w = 0.165 + 0.042 * ((y + 0.25) / 0.5)
        return w + 0.022 * t
    rbox("car_cart_floor", (0.34, 0.48, 0.016), (0, 0, 0.3), PAINT, ct, b=0.35, seg=1, taper=(0.92, 0.96))
    for k, (zw, sx, sy) in enumerate(((0.365, 0.185, 0.245), (0.455, 0.196, 0.256), (0.55, 0.208, 0.268))):
        ring(f"car_cart_wire{k}", 1.0, 0.0085 if k < 2 else 0.012, (0, 0, zw), ACC_CHROME, ct, n=16, minor=5, scale=(sx, sy))
    for s in (-1, 1):
        for k in range(5):
            yk = -0.18 + k * 0.09
            tube(f"car_cart_rib{s}{k}", [(s * cart_x(yk, 0.3), yk, 0.3), (s * cart_x(yk, 0.55), yk, 0.55)], 0.0065, ACC_CHROME, ct, res=1, bev=0)
        rbox(f"car_cart_cornerF{s}", (0.044, 0.044, 0.25), (s * 0.175, -0.24, 0.425), PAINT, ct, b=0.4, seg=1)
        rbox(f"car_cart_cornerB{s}", (0.044, 0.044, 0.25), (s * 0.195, 0.24, 0.425), PAINT, ct, b=0.4, seg=1)
    for k in range(-2, 3):
        tube(f"car_cart_frib{k}", [(k * 0.072, -0.24, 0.3), (k * 0.078, -0.26, 0.55)], 0.0065, ACC_CHROME, ct, res=1, bev=0)
        tube(f"car_cart_brib{k}", [(k * 0.078, 0.24, 0.3), (k * 0.084, 0.26, 0.55)], 0.0065, ACC_CHROME, ct, res=1, bev=0)
    # Folding child seat & rear flap inside rear of basket
    rbox("car_cart_seatflap", (0.34, 0.11, 0.016), (0, 0.18, 0.38), ACCENT, ct, b=0.3, seg=1)
    rbox("car_cart_seatback", (0.34, 0.018, 0.16), (0, 0.23, 0.45), PAINT, ct, b=0.3, seg=1)
    tube("car_cart_handle", [(-0.205, 0.34, 0.625), (0.205, 0.34, 0.625)], 0.025, ACCENT, ct, res=1, bev=1)
    for s in (-1, 1):
        tube(f"car_cart_post{s}", [(s * 0.195, 0.25, 0.3), (s * 0.195, 0.3, 0.48), (s * 0.195, 0.34, 0.625)], 0.014, ACC_CHROME, ct, res=2, bev=0)
        tube(f"car_cart_leg{s}", [(s * 0.17, -0.22, 0.092), (s * 0.18, 0.0, 0.18), (s * 0.185, 0.2, 0.3)], 0.013, ACC_CHROME, ct, res=1, bev=0)
        tube(f"car_cart_rail{s}", [(s * 0.17, -0.25, 0.092), (s * 0.175, 0.25, 0.092)], 0.013, ACC_CHROME, ct, res=1, bev=0)
        tube(f"car_cart_rear{s}", [(s * 0.175, 0.24, 0.092), (s * 0.19, 0.25, 0.3)], 0.013, ACC_CHROME, ct, res=1, bev=0)
        for y in (-0.22, 0.22):
            rbox(f"car_cart_plate{s}{y}", (0.042, 0.042, 0.012), (s * 0.172, y, 0.082), ACC_CHROME, ct, b=0.3, seg=0)
            for f in (-1, 1):
                rbox(f"car_cart_fork{s}{y}{f}", (0.006, 0.018, 0.052), (s * 0.172 + f * 0.017, y, 0.056), ACC_CHROME, ct, seg=0)
            smallwheel(f"car_cart_w{s}{y}", s * 0.172, y, 0.036, 0.036, 0.026, ct)
    for k in range(-2, 3):
        tube(f"car_cart_tray{k}", [(k * 0.065, -0.24, 0.094), (k * 0.065, 0.24, 0.094)], 0.0055, ACC_CHROME, ct, res=1, bev=0)
    tube("car_cart_axle", [(-0.175, 0.25, 0.092), (0.175, 0.25, 0.092)], 0.011, ACC_CHROME, ct, res=1, bev=0)
    tube("car_cart_crossF", [(-0.17, -0.25, 0.092), (0.17, -0.25, 0.092)], 0.011, ACC_CHROME, ct, res=1, bev=0)
    rbox("car_cart_bumper", (0.39, 0.042, 0.058), (0, -0.275, 0.32), ACCENT, ct, b=0.4, seg=1)
    ride("cart", 1.0, (0, 0.05, 0.42), 0.7, CART)

    # 14. bathtub: roll-top Victorian clawfoot tub with gold lion-paw feet, gooseneck taps, lush bubbles & ducky
    bt = empty("car_bathtub")
    PORC = mat("porcelain", (0.95, 0.96, 0.97), rough=0.25, double=True)
    WATER = mat("water", (0.45, 0.76, 0.96), rough=0.1)
    DUCK = mat("duck", (1.0, 0.82, 0.12), rough=0.45)
    BEAK = mat("beak", (1.0, 0.45, 0.1), rough=0.45)
    lathe("car_bathtub_shell", [(0.095, 0.145, 0.29), (0.16, 0.215, 0.4), (0.3, 0.242, 0.452), (0.425, 0.252, 0.464)], PAINT, bt, seg=28, caps=(True, False))
    lathe("car_bathtub_inner", [(0.19, 0.19, 0.38), (0.33, 0.226, 0.428), (0.425, 0.234, 0.446)], PORC, bt, seg=28, caps=(True, False))
    ring("car_bathtub_rim", 1.0, 0.017, (0, 0, 0.42), own("accent", PORC), bt, n=28, minor=6, scale=(0.244, 0.456))
    ring("car_bathtub_waist", 1.0, 0.009, (0, 0, 0.32), ACC_GOLD, bt, n=26, minor=5, scale=(0.243, 0.452))
    lathe("car_bathtub_water", [(0.34, 0.226, 0.428), (0.345, 0.0)], WATER, bt, seg=24, caps=(False, False))
    bubbles = ((0.12, -0.22, 0.048), (0.16, -0.14, 0.038), (0.06, -0.28, 0.036), (-0.13, 0.18, 0.044), (-0.08, 0.28, 0.034),
               (0.11, 0.3, 0.038), (-0.15, -0.24, 0.034), (0.17, 0.12, 0.032), (-0.16, -0.08, 0.036), (0.02, 0.34, 0.032), (-0.04, -0.34, 0.03))
    for k, (x, y, r) in enumerate(bubbles):
        ellip(f"car_bathtub_foam{k}", (r, r, r * 0.78), (x, y, 0.355), PORC, bt, seg=10, rings=6)
    for sx in (-1, 1):
        for sy in (-1, 1):
            tube(f"car_bathtub_clawleg{sx}{sy}", [(sx * 0.13, sy * 0.28, 0.12), (sx * 0.17, sy * 0.32, 0.065), (sx * 0.175, sy * 0.33, 0.024)], 0.02, ACC_GOLD, bt, radii=[1.1, 0.85, 0.9], res=2, bev=0)
            ellip(f"car_bathtub_paw{sx}{sy}", (0.028, 0.034, 0.022), (sx * 0.175, sy * 0.335, 0.022), ACC_GOLD, bt, seg=10, rings=6)
    tube("car_bathtub_tap", [(0, 0.45, 0.41), (0, 0.47, 0.52), (0, 0.41, 0.54)], 0.015, CHROME, bt, res=2)
    for sx in (-1, 1):
        tube(f"car_bathtub_tapstem{sx}", [(sx * 0.06, 0.445, 0.42), (sx * 0.06, 0.455, 0.47)], 0.01, CHROME, bt, res=1, bev=0)
        rbox(f"car_bathtub_knob{sx}", (0.032, 0.014, 0.014), (sx * 0.06, 0.455, 0.475), ACC_GOLD, bt, seg=0)
    ellip("car_bathtub_drain", (0.02, 0.01, 0.02), (0, 0.43, 0.38), CHROME, bt, seg=10, rings=5)
    ellip("car_bathtub_duck", (0.044, 0.056, 0.038), (0.14, -0.37, 0.458), DUCK, bt, seg=12, rings=8)
    ellip("car_bathtub_ducktail", (0.018, 0.028, 0.02), (0.14, -0.325, 0.48), DUCK, bt, seg=8, rings=5, rot=(0.45, 0, 0))
    ellip("car_bathtub_duckhead", (0.028, 0.028, 0.028), (0.14, -0.405, 0.5), DUCK, bt, seg=10, rings=6)
    ellip("car_bathtub_beak", (0.014, 0.018, 0.008), (0.14, -0.432, 0.496), BEAK, bt, seg=8, rings=4)
    for ex in (-1, 1):
        ellip(f"car_bathtub_duckeye{ex}", (0.005, 0.005, 0.005), (0.14 + ex * 0.015, -0.426, 0.508), TRIM, bt, seg=6, rings=4)
    ride("bathtub", 1.0, (0, 0.05, 0.325), 0.66, TUB)

    # 15. carpet: billowing Persian magic carpet with curled front corners, braided gold trim, inner frame & tassels
    cp = empty("car_carpet")
    PATTERN = mat("pattern", (1.0, 0.77, 0.3), rough=0.6, sheen=0.4)

    def rug_z(x, y, W=0.62, L=0.96, z0=0.24):
        nx, ny = abs(x) / (W / 2), y / (L / 2)
        curl_f = 0.048 * max(0.0, (-ny - 0.45) / 0.55) ** 1.6 * (0.4 + 0.6 * nx * nx)
        curl_b = 0.022 * max(0.0, (ny - 0.55) / 0.45) ** 1.5 * nx * nx
        return z0 + 0.024 * math.sin(y * 8.5 + 0.6) + 0.018 * nx * nx + curl_f + curl_b

    def rug(name, L, W, z0, material, thick, nx=10, ny=14):
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=nx, y_segments=ny, size=0.5)
        for v in bm.verts:
            x, y = v.co.x * W, v.co.y * L
            v.co = Vector((x, y, rug_z(x, y, z0=z0)))
        bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=thick)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return car_from_bm(name, bm, material, cp, sharp=35)

    rug("car_carpet_rug", 0.96, 0.62, 0.24, NAT_RUG, 0.02)
    rug("car_carpet_frame", 0.76, 0.44, 0.252, PATTERN, 0.005, nx=8, ny=10)
    rug("car_carpet_medallion", 0.52, 0.26, 0.258, ACCENT, 0.006, nx=6, ny=8)
    for sx in (-1, 1):
        tube(f"car_carpet_edge{sx}", [(sx * 0.31, -0.48 + i * 0.096, rug_z(sx * 0.31, -0.48 + i * 0.096, z0=0.248)) for i in range(11)], 0.013, ACC_GOLD, cp, res=2)
    for sy in (-1, 1):
        y_end = sy * 0.48
        tube(f"car_carpet_edgeY{sy}", [(-0.31 + i * 0.062, y_end, rug_z(-0.31 + i * 0.062, y_end, z0=0.248)) for i in range(11)], 0.013, ACC_GOLD, cp, res=2)
        for sx in (-1, 1):
            cx, cy = sx * 0.31, y_end
            cz = rug_z(cx, cy, z0=0.248)
            ellip(f"car_carpet_knot{sx}{sy}", (0.018, 0.018, 0.018), (cx, cy, cz), ACC_GOLD, cp, seg=8, rings=5)
            tube(f"car_carpet_ctassel{sx}{sy}", [(cx, cy, cz), (cx + sx * 0.025, cy + sy * 0.065, cz - 0.025)], 0.01, ACC_GOLD, cp, radii=[1.1, 0.6], res=1, bev=0)
            for k in range(3):
                x = sx * (0.08 + k * 0.085)
                tz = rug_z(x, sy * 0.47, z0=0.246)
                tube(f"car_carpet_tassel{sx}{sy}{k}", [(x, sy * 0.47, tz), (x, sy * 0.54, tz - 0.015)], 0.009, ACC_GOLD, cp, res=1, bev=0)
    ride("carpet", 1.0, (0, 0.05, 0.305), 0.7, CARPET)

    counts = {}
    for o in bpy.data.objects:
        if o.parent is None and o.name.startswith("car_"):
            counts[o.name[4:]] = sum(tris(c) for c in o.children_recursive)
            parts = []
            for c in o.children_recursive:
                if c.type != "MESH" or not c.data.vertices:
                    continue
                ws = [c.matrix_world @ v.co for v in c.data.vertices]
                lo = [min(w[i] for w in ws) for i in range(3)]
                hi = [max(w[i] for w in ws) for i in range(3)]
                parts.append({"n": c.name[len(o.name) + 1:], "min": [round(a, 4) for a in lo], "max": [round(a, 4) for a in hi]})
            GEOM.setdefault(o.name[4:], {})["parts"] = parts
    # not bundled by the app: read by packages/shared/test/avatar-assets.test.ts
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "rides-geometry.json"), "w") as f:
        json.dump(GEOM, f, separators=(",", ":"))
    consolidate(lambda _n: "")
    export(os.path.join(OUT, "cars.glb"))
    return counts


# optional second arg: "avatar" or "cars" rebuilds one kit and keeps the other's manifest entries
ONLY = argv[1] if len(argv) > 1 else None
MPATH = os.path.join(OUT, "manifest.json")
out = json.load(open(MPATH)) if ONLY and os.path.exists(MPATH) else {}
if ONLY != "cars":
    out["avatar"], out["avatarTris"] = build_avatar()
if ONLY != "avatar":
    out["cars"] = build_cars()
    out["rides"] = RIDES
with open(MPATH, "w") as f:
    json.dump(out, f, indent=2)
print("CREWMAP_ASSETS_OK", json.dumps({"avatarTris": out.get("avatarTris"), "cars": out.get("cars")}))
