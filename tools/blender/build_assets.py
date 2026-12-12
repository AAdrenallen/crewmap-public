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


def blob(name, elems, material, parent=None, res=0.003, tris=None, stiff=2.0):
    """One smooth surface melted from ellipsoids [(loc, (sx, sy, sz))] (metaballs): soft creases where they meet.
    sx/sy/sz are the semi-axes of a lone element's surface; `tris` decimates to about that many triangles."""
    mb = bpy.data.metaballs.new(name + "_mb")
    mb.resolution = mb.render_resolution = res
    mb.threshold = 0.6
    for loc, (sx, sy, sz) in elems:
        e = mb.elements.new(type="ELLIPSOID")
        e.co, e.stiffness = loc, stiff
        e.radius = 1.0
        k = 1.17 / math.sqrt(1 - (0.6 / stiff) ** 0.5)  # measured: a lone element then has about the given semi-axes
        e.size_x, e.size_y, e.size_z = sx * k, sy * k, sz * k
    tmp = bpy.data.objects.new(name + "_mbo", mb)
    bpy.context.collection.objects.link(tmp)
    if tris:
        dg = bpy.context.evaluated_depsgraph_get()
        me0 = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
        n0 = sum(len(p.vertices) - 2 for p in me0.polygons)
        tmp2 = bpy.data.objects.new(name + "_dec", me0)
        bpy.context.collection.objects.link(tmp2)
        d = tmp2.modifiers.new("d", "DECIMATE"); d.ratio = min(1.0, tris / max(1, n0))
        dg = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(tmp2.evaluated_get(dg))
        bpy.data.objects.remove(tmp2); bpy.data.meshes.remove(me0)
    else:
        dg = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp); bpy.data.metaballs.remove(mb)
    bm = bmesh.new(); bm.from_mesh(me); bpy.data.meshes.remove(me)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    return from_bm(name, bm, material, parent)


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
BODIES = {"slim": (0.104, 0.082, 0.086, 0.094), "regular": (0.128, 0.094, 0.106, 0.112), "broad": (0.164, 0.108, 0.13, 0.12), "curvy": (0.118, 0.098, 0.088, 0.144)}
# Clothes are fitted per group of bodies (tag `_B<a>-<b>`): the largest torso of the group, sleeves on the group's mean
# arm line (each arm stays inside its sleeve). One group per body: a shared fit widens every tee hem to the widest hips,
# so slim, regular and curvy read the same under a top.
FIT_GROUPS = (("slim",), ("regular",), ("broad",), ("curvy",))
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
    # Per body: arm girth, leg girth (legs stay inside the slimmest leggings, which every body shares), hand size, and
    # a chest cross-section that the fitted tops follow too (curvy bust, broad square pecs/lats).
    LIMBS = {"slim": (0.7, 0.86, 0.86), "regular": (1.0, 1.0, 1.0), "broad": (1.38, 1.05, 1.18), "curvy": (0.88, 1.04, 0.94)}

    def chest_k(bn, a, z):
        side, front = math.cos(a) ** 2, max(0.0, -math.sin(a)) ** 2
        if bn == "curvy":  # bust + a pinched waist
            return 1 + 0.07 * front * math.exp(-((z - 0.462) / 0.034) ** 2) - 0.13 * side * math.exp(-((z - 0.4) / 0.035) ** 2)
        if bn == "broad":  # square chest corners and pecs
            return 1 + 0.06 * abs(math.sin(2 * a)) * math.exp(-((z - 0.49) / 0.055) ** 2) + 0.03 * front * math.exp(-((z - 0.48) / 0.04) ** 2)
        if bn == "slim":  # narrow flat ribcage
            return 1 - 0.06 * side * math.exp(-((z - 0.44) / 0.06) ** 2) - 0.04 * front * math.exp(-((z - 0.45) / 0.06) ** 2)
        return 1.0

    def arm_prof(bn):
        """Arm lathe profile in arm space: slim straight, broad with a bicep and forearm swell, curvy soft."""
        g = LIMBS[bn][0]
        bulge = {"broad": (1.0, 1.04, 1.08, 1.06, 1.0), "slim": (1.0, 0.98, 0.97, 0.98, 1.0)}.get(bn, (1.0,) * 5)
        base = [(-ARM_LEN, 0.023), (-0.145, 0.025), (-0.095, 0.029), (-0.04, 0.034), (-0.005, 0.034)]
        return [(z, r * g * b) for (z, r), b in zip(base, bulge)] + [(0.015, 0.028 * g), (0.026, 0.018 * g), (0.032, 0.0)]

    for name, (sw, d, ww, hw) in BODIES.items():
        manifest["body"].append(name)
        grp = empty(f"body_{name}", (0, 0, 0), root)
        ag, lg, hs = LIMBS[name]
        lathe(f"body_{name}_torso", body_prof(sw, d, ww, hw), SKIN, grp, seg=24, caps=(True, False), wave=lambda a, z, bn=name: chest_k(bn, a, z))
        for side, sp, hp in ((-1, shL, hipL), (1, shR, hipR)):
            s = "L" if side < 0 else "R"
            lathe(f"body_{name}_arm{s}", arm_prof(name), SKIN, sp, seg=14, M=arm_M(side, sw), caps=(True, False))
            h = hand_pos(side, sw) + Vector((0, 0, -0.03 * (hs - 1)))
            ellip(f"body_{name}_hand{s}", (0.029 * hs, 0.024 * hs, 0.039 * hs), h, SKIN, sp, seg=14, rings=8, rot=(0, -side * ARM_TILT, 0),
                  deform=lambda c: Vector((c.x * (0.82 if c.z > 0.35 else 1.0), c.y * (0.85 if c.z < -0.2 else 1.0) - 0.08 * max(0.0, -c.z), c.z)))
            ellip(f"body_{name}_thumb{s}", (0.012 * hs, 0.012 * hs, 0.019 * hs), h + Vector((-side * 0.013, -0.016, 0.009)) * hs, SKIN, sp, seg=8, rings=6, rot=(0.45, side * 0.35, 0))
            leg_p = [(0.04, 0.033), (0.085, 0.035), (0.135, 0.040), (0.185, 0.040), (0.245, 0.046), (0.295, 0.046), (0.318, 0.036), (0.332, 0.0)]
            # curvy: fuller thighs only (the calves keep inside skinny jeans and leggings)
            leg_p = [(z, r * (lg if name != "curvy" or z > 0.2 else 1.0)) for z, r in leg_p]
            lathe(f"body_{name}_leg{s}", leg_p, SKIN, hp, seg=14, M=T((side * LEG_X, 0, 0)), caps=(True, False))

    # --- faces
    EYE_X, EYE_Z = 0.074, -0.006

    BLUSH = mat("blush", (0.98, 0.52, 0.5), rough=0.6)

    def eye_open(pre, grp, side, big=1.0, iris_k=1.0, lash=True):
        """Sclera, iris, pupil and two catch-lights; iris_k < 1 shrinks iris and pupil (shock), lash=False for lidded eyes."""
        x = side * EYE_X
        p, r = surf(x, EYE_Z, -0.004)
        ellip(f"{pre}_sclera", (0.038 * big, 0.013, 0.047 * big), p, WHITE, grp, seg=14, rings=8, rot=r)
        p, r = surf(x + side * 0.002, EYE_Z - 0.003, 0.002)
        ellip(f"{pre}_iris", (0.029 * big * iris_k, 0.009, 0.036 * big * iris_k), p, IRIS, grp, seg=14, rings=8, rot=r)
        p, r = surf(x + side * 0.002, EYE_Z - 0.004, 0.006)
        ellip(f"{pre}_pupil", (0.015 * big * iris_k, 0.005, 0.019 * big * iris_k), p, INK, grp, seg=10, rings=6, rot=r)
        ellip(f"{pre}_shine", (0.0098 * big,) * 3, face_pt(x - 0.01, EYE_Z + (0.014 if lash else -0.01), 0.012), SHINE, grp, seg=6, rings=4)
        ellip(f"{pre}_shine2", (0.0048 * big,) * 3, face_pt(x + 0.011, EYE_Z - 0.017, 0.011), SHINE, grp, seg=6, rings=4)
        if not lash:
            return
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
            tube(f"{pre}_closed", pts, 0.0066 if style == "happy" else 0.0058, INK, grp, radii=[0.5, 1.0, 1.15, 1.05, 0.85, 0.35])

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

    # Each face: its own eyes (open / happy arcs / lidded / wink / closed / shocked), brows and mouth; blush on the happy ones
    faces = ["smile", "grin", "cool", "wink", "calm", "surprised"]
    for name in faces:
        manifest["face"].append(name)
        pre = f"face_{name}"
        grp = empty(pre, (0, 0, 0), head)
        for side in (-1, 1):
            s = f"{pre}_{'L' if side < 0 else 'R'}"
            if name == "calm":
                eye_closed(s, grp, side, style="calm")
            elif name == "grin" or (name == "wink" and side > 0):
                eye_closed(s, grp, side, style="happy")
            elif name == "surprised":
                eye_open(s, grp, side, big=1.16, iris_k=0.68)
            else:
                eye_open(s, grp, side, lash=name != "cool")
            if name == "cool":
                # heavy upper lid down over the top of the iris, a straight bold lid line, a faint lower lid
                p, r = surf(side * EYE_X, EYE_Z + 0.026, 0.003)
                ellip(f"{s}_lid", (0.044, 0.012, 0.028), p, SKIN, grp, seg=12, rings=6, rot=r,
                      deform=lambda c: Vector((c.x, c.y * 0.75, max(-0.55, c.z))))
                lid_pts = [face_pt(side * EYE_X + dx, EYE_Z + 0.011 + (0.004 if dx * side > 0 else 0.0) - 0.003 * (dx == 0), 0.011) for dx in (-0.044, 0, 0.046)]
                tube(f"{s}_lidline", lid_pts, 0.0068, INK, grp, radii=[0.6, 1.0, 0.75])
                tube(f"{s}_lower", [face_pt(side * EYE_X + dx, EYE_Z - 0.04 + 0.006 * abs(dx) / 0.03, 0.004) for dx in (-0.026, 0, 0.026)], 0.0028, INK, grp, radii=[0.4, 1.0, 0.4])
            brow(s, grp, side,
                 z={"surprised": 0.1, "grin": 0.082, "cool": 0.064, "calm": 0.07}.get(name, 0.074),
                 tilt={"cool": (-0.004 if side < 0 else -0.018), "calm": 0.006, "surprised": 0.004}.get(name, 0.0),
                 arch={"surprised": 0.016, "grin": 0.01, "cool": 0.004}.get(name, 0.007),
                 dz={"cool": 0.012 if side < 0 else -0.002, "wink": 0.008 if side < 0 else -0.006}.get(name, 0.0))
            if name in ("smile", "grin", "wink"):
                p, r = surf(side * 0.118, -0.06, 0.0)
                ellip(f"{s}_blush", (0.026 if name == "grin" else 0.022, 0.005, 0.015), p, BLUSH, grp, seg=10, rings=6, rot=r)
        if name == "smile":
            # closed smile with small curled corners
            mouth_line(pre, grp, [(-0.046, -0.074), (-0.036, -0.083), (-0.019, -0.095), (0.0, -0.099), (0.019, -0.095), (0.036, -0.083), (0.046, -0.074)],
                       r=0.0058, radii=[0.4, 0.85, 1.0, 1.05, 1.0, 0.85, 0.4])
        elif name == "grin":
            mouth_open(pre, grp, w=0.052, h=0.036, z=-0.092, teeth=True)
        elif name == "cool":
            # lopsided smirk: flat on one side, hooked up on the other
            mouth_line(pre, grp, [(-0.026, -0.093), (-0.006, -0.095), (0.014, -0.092), (0.03, -0.083), (0.037, -0.074)], r=0.0058, radii=[0.4, 1.0, 1.05, 0.9, 0.4])
        elif name == "wink":
            # cheeky open smile with the tongue poking out
            mouth_open(pre, grp, w=0.038, h=0.024, z=-0.09, teeth=True)
            p, r = surf(0.008, -0.111, 0.004)
            ellip(f"{pre}_tongueout", (0.015, 0.009, 0.014), p, TONGUE, grp, seg=10, rings=6, rot=r,
                  deform=lambda c: Vector((c.x, c.y, c.z * (0.75 if c.z > 0 else 1.0))))
        elif name == "calm":
            mouth_line(pre, grp, [(-0.024, -0.089), (-0.012, -0.095), (0.0, -0.097), (0.012, -0.095), (0.024, -0.089)], r=0.0048)
        elif name == "surprised":
            p, r = surf(0, -0.1, -0.004)
            ellip(f"{pre}_mouth", (0.021, 0.012, 0.029), p, MOUTH, grp, seg=14, rings=8, rot=r)
            p, r = surf(0, -0.111, -0.001)
            ellip(f"{pre}_tongue", (0.011, 0.008, 0.01), p, TONGUE, grp, seg=10, rings=6, rot=r)
            tube(f"{pre}_orim", [face_pt(0.021 * math.cos(a), -0.1 + 0.029 * math.sin(a), 0.003) for a in (2 * math.pi * k / 10 for k in range(10))], 0.0032, INK, grp, cyclic=True)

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
    SCOUT = mat("lens_scout", (0.92, 0.12, 0.12), rough=0.3)  # scouter pane: own name so the app keeps it only lightly see-through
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

    # --- hair: one sculpted hair mass per style (smooth hairline from a per-azimuth length table, clump grooves, rolled
    # hem, hangs straight past the head for long styles) + smooth lofted extras (tails, buns, spikes, locs, braids).
    # Recolour-safe detail: baked vertex shade (COLOR_0, 0.45–1: darker clump grooves, part line, shaved sides and hem
    # underside) that the app multiplies by the chosen hair colour. `_H` pieces show without a hat, `_W` under one.
    HC = HEAD_C + Vector((0, 0.008, 0.012))
    DEG = math.pi / 180

    def hsm(e0, e1, x):
        k = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
        return k * k * (3 - 2 * k)

    def tab(pts, sym=True):
        """Hem table over azimuth in degrees (0 = face, +90 = avatar's +x side, ±180 = back), eased between keys."""
        def f(a):
            x = abs(a) if sym else a
            for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                if x0 <= x <= x1:
                    return y0 + (y1 - y0) * hsm(x0, x1, x)
            return pts[-1][1] if x > pts[-1][0] else pts[0][1]
        return f

    def hvc(o, shade):
        a = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")  # linear, as glTF COLOR_0 is
        for i, k in enumerate(shade):
            a.data[i].color = (k, k, k, 1.0)

    def on(az, el, s=1.06):
        """Point on the (hair-centred) head at azimuth `az` from the front and elevation `el`, and its direction."""
        d = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
        return HC + Vector((d.x * HR[0] * s, d.y * HR[1] * s, d.z * HR[2] * s)), d

    def hmass(name, grp, hem, k=1.06, vol=None, clumps=0, groove=0.0, tips=0.0, phase=0.0, part=None, drape=-4.0,
              flare=0.0, wave=0.0, bumps=0.0, cap=None, naz=48, nrow=12, lip=0.012, dark=1.0, fade=0.0):
        """Hair mass over the skull. hem(az) = length in degrees of arc from the crown (90 = ear level); past
        90 - drape it hangs straight down (1° ≈ 3.5 mm). vol(az, t) adds radial volume (t = 0 crown .. 1 hem);
        `clumps` broad locks around the head with `groove` depth and pointed `tips` (° or fn(az)) at the hem;
        part = (az, width°, depth); `cap` flattens everything above the ears to that scale (fits under hats)."""
        azs = [-180 + 360 * i / naz for i in range(naz)]

        def crest(a):
            return 0.5 + 0.5 * math.cos(clumps * a * DEG + phase) if clumps else 1.0

        def P(a, L, t):
            s = L * t
            el, d = ((90 - s) * DEG, 0.0) if s <= 90 - drape else (drape * DEG, (s - 90 + drape) * 0.0035)
            ar, c = a * DEG, 1 - crest(a)
            kk = k + (vol(a, t) if vol else 0.0) - groove * c * hsm(0.25, 0.75, t)
            if bumps:
                kk += bumps * math.sin(7 * ar + 2.1) * math.sin(s * DEG * 11 + 1.4 * math.sin(3 * ar)) * hsm(8, 30, s)
            pd = 0.0
            if part:
                pd = math.exp(-((a - part[0]) / part[1]) ** 2) * (1 - hsm(0.55, 1.0, t)) * hsm(0.0, 0.12, t)
                kk -= part[2] * pd
            if cap is not None and kk > cap:
                kk = cap + (kk - cap) * hsm(62, 100, s)
            dr = Vector((math.sin(ar) * math.cos(el), -math.cos(ar) * math.cos(el), math.sin(el)))
            p = HC + Vector((dr.x * HR[0] * kk, dr.y * HR[1] * kk, dr.z * HR[2] * kk))
            out = Vector((math.sin(ar), -math.cos(ar), 0))
            if d:
                p += Vector((0, 0, -d)) + out * (flare * d + wave * math.sin(d / 0.1 * 2 * math.pi + 3 * ar) * hsm(0, 0.04, d))
            sh = dark * (1 - 0.36 * c * hsm(0.25, 0.75, t)) * (1 - 0.45 * pd) * (1 - fade * hsm(0.25, 1.0, t))
            return p, out, max(0.45, min(1.0, sh))

        Ls = [hem(a) + (tips(a) if callable(tips) else tips) * crest(a) ** 2 for a in azs]
        bm, shade, rings = bmesh.new(), [], []
        pole = sum((P(a, L, 0.0)[0] for a, L in zip(azs, Ls)), Vector()) / naz
        for i in range(1, nrow + 1):
            ring_ = []
            for a, L in zip(azs, Ls):
                p, _, sh = P(a, L, i / nrow)
                ring_.append(bm.verts.new(p))
                shade.append(sh)
            rings.append(ring_)
        for kin, kup, sh in ((0.75, 0.4, 0.62), (1.0, 1.4, 0.5)):  # rolled hem: two rows tucked in and up
            ring_ = []
            for a, L in zip(azs, Ls):
                p, out, _ = P(a, L, 1.0)
                ring_.append(bm.verts.new(p - out * lip * kin + Vector((0, 0, lip * kup))))
                shade.append(sh * dark)
            rings.append(ring_)
        pv = bm.verts.new(pole)
        shade.append(dark)
        for j in range(naz):
            j2 = (j + 1) % naz
            bm.faces.new((pv, rings[0][j], rings[0][j2]))
            for r0, r1 in zip(rings, rings[1:]):
                bm.faces.new((r0[j], r1[j], r1[j2], r0[j2]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        o = from_bm(name, bm, HAIR, grp)
        hvc(o, shade)
        return o

    def hair_catmull(pts, sub=2):
        p = [Vector(pts[0])] + [Vector(v) for v in pts] + [Vector(pts[-1])]
        out = []
        for i in range(1, len(p) - 2):
            for s in range(sub):
                t = s / sub
                out.append(0.5 * ((2 * p[i]) + (-p[i - 1] + p[i + 1]) * t + (2 * p[i - 1] - 5 * p[i] + 4 * p[i + 1] - p[i + 2]) * t * t +
                                  (-p[i - 1] + 3 * p[i] - 3 * p[i + 1] + p[i + 2]) * t ** 3))
        return out + [Vector(pts[-1])]

    def hclump(name, grp, pts, r, prof=(1.0, 0.9, 0.0), flat=1.0, n=10, sub=3, lobes=0, turns=0.0, beads=0, up=None, material=None):
        """Smooth tapered lock lofted along a Catmull-Rom curve: elliptical section (`flat` = depth/width along `up`),
        profile `prof` from root to tip (0 = point), `lobes` + `turns` twist a rope/braid, `beads` knobs a loc."""
        curve = hair_catmull(pts, sub)
        m = len(curve)
        bm, shade, rings, nrm = bmesh.new(), [], [], None
        for i, p in enumerate(curve):
            f = i / (m - 1)
            tg = (curve[min(m - 1, i + 1)] - curve[max(0, i - 1)]).normalized()
            nrm = Vector(up) if nrm is None and up is not None else (p - HC) if nrm is None else nrm
            nrm = nrm - tg * nrm.dot(tg)
            nrm = (nrm if nrm.length > 1e-6 else tg.orthogonal()).normalized()
            sd = tg.cross(nrm)
            x = f * (len(prof) - 1)
            j = min(len(prof) - 2, int(x))
            pr = prof[j] + (prof[j + 1] - prof[j]) * (x - j)
            if i == m - 1 and pr < 0.05:
                rings.append([bm.verts.new(p)])
                shade.append(0.85)
                continue
            ring_ = []
            for q in range(n):
                th = 2 * math.pi * q / n
                g = (0.22 * math.cos(lobes * th + 2 * math.pi * turns * f) if lobes else 0.0) + (0.14 * math.cos(2 * math.pi * beads * f) if beads else 0.0)
                rr = r * pr * (1 + g)
                ring_.append(bm.verts.new(p + sd * math.cos(th) * rr + nrm * math.sin(th) * rr * flat))
                shade.append(max(0.45, min(1.0, 0.8 + 0.16 * math.sin(th) + 1.1 * g)))
            rings.append(ring_)
        for r0, r1 in zip(rings, rings[1:]):
            for q in range(n):
                q2 = (q + 1) % n
                bm.faces.new((r0[q], r0[q2], r1[0]) if len(r1) == 1 else (r0[q], r0[q2], r1[q2], r1[q]))
        for rr, last in ((rings[0], False), (rings[-1], True)):
            if len(rr) > 1:
                c = bm.verts.new(sum((v.co for v in rr), Vector()) / n)
                shade.append(0.6)
                for q in range(n):
                    bm.faces.new((c, rr[(q + 1) % n], rr[q]) if not last else (c, rr[q], rr[(q + 1) % n]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        o = from_bm(name, bm, material or HAIR, grp)
        hvc(o, shade)
        return o

    def hbun(name, grp, at, rad, axis=(0, 0, 1)):
        """Round knot with spiral wrap grooves; axis = its up direction."""
        def deform(c):
            g = 0.5 - 0.5 * math.cos(5 * math.atan2(c.y, c.x) + 6 * c.z)
            return c * (1 - 0.07 * g * (1 - abs(c.z) ** 3))
        o = ellip(name, rad, (0, 0, 0), HAIR, grp, seg=16, rings=10, deform=deform)
        o.data.transform(T(at) @ align(axis))
        return o

    def tie(name, grp, at, axis, r=0.032):
        ring(name, r, 0.011, (0, 0, 0), HAIR2A, grp, n=14, minor=5)
        bpy.data.objects[name].data.transform(T(at) @ align(axis))

    # hem tables (degrees of arc from the crown; 62 ≈ forehead hairline, 78 ≈ above the ear, 122 ≈ nape)
    SHORT = tab([(0, 62), (35, 64), (62, 74), (76, 98), (86, 95), (97, 78), (118, 84), (140, 106), (180, 120)])
    TIGHT = tab([(0, 60), (34, 61), (60, 72), (76, 96), (86, 93), (97, 77), (118, 82), (140, 104), (180, 116)])

    def both(fn):
        """Volume styles: full mass without a hat (`_H`), the same hem flattened above the ears under a hat (`_W`)."""
        fn("_H", None)
        fn("_W", 1.035)

    hairs = ["none", "buzz", "short", "curly", "bob", "long", "bun", "mohawk", "afro", "ponytail",
             "fade", "wavy", "pigtails", "braids", "slicked", "quiff", "mullet", "spiky", "sidePart", "pixie",
             "dreads", "bowl", "spaceBuns", "undercut", "topKnot", "cornrows",
             # later styles (shared HAIR_MORE: stored as hairStyle, older builds show the closest original cut)
             "lob", "curtainBangs", "shag", "messyBun", "frenchCrop", "receding"]
    for name in hairs:
        manifest["hair"].append(name)
        pre = f"hair_{name}"
        grp = empty(pre, (0, 0, 0), head)
        if name == "buzz":
            # tight round cap, crisp squared lineup at the temples, no grooves
            hmass(f"{pre}_mass", grp, tab([(0, 61), (30, 61), (40, 66), (62, 70), (76, 97), (86, 95), (97, 77), (118, 82), (140, 104), (180, 116)]),
                  k=1.026, lip=0.005, nrow=10, dark=0.86)
        elif name == "short":
            # neat crew: soft rounded crown, short fringe of small points brushed to one side
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(-180, 120), (-140, 106), (-118, 84), (-97, 78), (-86, 96), (-76, 100), (-60, 76),
                                                                   (-25, 61), (10, 60), (40, 60), (62, 74), (76, 98), (86, 95), (97, 78),
                                                                   (118, 84), (140, 106), (180, 120)], sym=False),
                                       k=1.055, vol=lambda a, t: 0.04 * (1 - t) ** 1.5, clumps=14, groove=0.018, phase=0.4,
                                       tips=lambda a: 2 * math.exp(-(a / 55) ** 2), cap=cap, nrow=12))
        elif name == "curly":
            # medium cloud of round curls: lumpy outline all round, curls spilling on the forehead
            def curly(tg, cap):
                hmass(f"{pre}{tg}_mass", grp, tab([(0, 64), (40, 68), (68, 96), (100, 94), (180, 128)]), k=1.07,
                      vol=lambda a, t: 0.17 * (1 - hsm(0.6, 1.0, t)) + (0.0 if cap is None else 0.12 * hsm(0.55, 0.9, t)),
                      clumps=11, tips=9, bumps=0.075, cap=cap, nrow=14, lip=0.02)
            both(curly)
        elif name == "afro":
            # big round halo far wider than the face; under a hat it puffs out below the brim
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 60), (45, 64), (70, 92), (100, 92), (180, 122)]), k=1.06,
                                       vol=(lambda a, t: 0.5 * math.cos(math.pi / 2 * t) ** 0.45) if cap is None else
                                       (lambda a, t: 0.3 * hsm(0.5, 0.85, t) * (1 - hsm(0.9, 1.0, t))),
                                       bumps=0.08, cap=cap, nrow=14, lip=0.02))
        elif name == "bob":
            # blunt chin-length bowl: side part, straight hem turned under, no bangs
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 60), (30, 61), (52, 68), (66, 126), (180, 134)]), k=1.07,
                                       vol=lambda a, t: 0.05 * math.sin(math.pi * t) - 0.06 * hsm(0.88, 1.0, t), clumps=20, groove=0.008,
                                       part=(28, 7, 0.04), flare=0.12, cap=cap, naz=56, nrow=16, lip=0.016))
        elif name == "long":
            # past the shoulders: centre part, face-framing front, soft V points at the hem
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 58), (34, 61), (56, 68), (72, 150), (120, 176), (180, 182)]), k=1.06,
                                       vol=lambda a, t: 0.035 * (1 - t), clumps=16, groove=0.02, tips=8, part=(0, 6, 0.04),
                                       flare=0.16, cap=cap, naz=56, nrow=16))
        elif name == "wavy":
            # shoulder length with an S-wave down the lengths, side part, piecey hem
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 60), (30, 62), (54, 70), (70, 126), (180, 148)]), k=1.07,
                                       vol=lambda a, t: 0.05 * math.sin(math.pi * t), clumps=12, groove=0.03, tips=7, part=(-30, 7, 0.04),
                                       flare=0.2, wave=0.035, cap=cap, naz=56, nrow=16))
        elif name == "mullet":
            # short fringed top and sides, long flicky tail at the nape
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 60), (35, 62), (60, 72), (76, 94), (90, 80), (108, 82), (125, 118), (150, 168), (180, 178)]),
                                       k=1.04, vol=lambda a, t: 0.05 * (1 - t) * (1 - 0.6 * math.exp(-((abs(a) - 90) / 30) ** 2)), clumps=14, groove=0.03,
                                       tips=lambda a: 3 * math.exp(-(a / 40) ** 2) + 16 * hsm(115, 160, abs(a)), flare=0.5, cap=cap, nrow=14))
        elif name == "bowl":
            # mushroom dome: one level blunt hem from brow to nape, thick rolled edge
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 70), (45, 72), (90, 84), (180, 100)]), k=1.1,
                                       vol=lambda a, t: 0.05 * math.sin(math.pi * min(1.0, t * 1.1)), cap=cap, nrow=12, lip=0.024))
        elif name == "slicked":
            # combed straight back: high smooth front lift, fine comb lines, no fringe
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 56), (35, 59), (62, 72), (76, 96), (86, 93), (97, 77), (118, 84), (140, 108), (180, 124)]),
                                       k=1.04, vol=lambda a, t: 0.04 * math.exp(-(a / 55) ** 2) * math.sin(math.pi * t) ** 0.8, cap=cap, nrow=12, lip=0.008))
            for k_ in range(-2, 3):
                az = k_ * 0.3
                pts = [on(az, e * DEG, s_)[0] for e, s_ in ((32, 0.99), (50, 1.2), (82, 1.14), (118, 1.08), (150, 1.04))]
                hclump(f"{pre}_H_comb{k_ + 2}", grp, pts, 0.05 - 0.006 * abs(k_), prof=(0.8, 1.0, 1.0, 0.9, 0.5), flat=0.45, n=8, sub=3)
        elif name == "quiff":
            # short tight sides, one tall rounded puff rising off the front hairline
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, TIGHT, k=1.035,
                                       vol=lambda a, t: 0.7 * math.exp(-(a / 34) ** 2) * math.sin(math.pi * min(1.0, t)) ** 0.9 * hsm(0.1, 0.55, t)
                                       + 0.025 * (1 - t), clumps=10, groove=0.02, phase=math.pi, cap=cap, nrow=14, lip=0.01))
        elif name == "sidePart":
            # deep part on one temple, volume swept over to the other side, swooping fringe
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(-180, 120), (-140, 106), (-118, 84), (-97, 78), (-86, 96), (-76, 98), (-58, 80),
                                                                   (-24, 80), (8, 70), (34, 56), (62, 72), (76, 98), (86, 95), (97, 78),
                                                                   (118, 84), (140, 106), (180, 120)], sym=False),
                                       k=1.05, vol=lambda a, t: (0.02 + 0.16 * hsm(34, -60, a)) * math.sin(math.pi * t) ** 0.7,
                                       clumps=9, groove=0.012, phase=0.6, part=(34, 5, 0.17), cap=cap, nrow=14))
        elif name == "pixie":
            # cropped and piecey: long pointed fringe sweeping across one brow, short tapered nape
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(-180, 100), (-100, 78), (-74, 80), (-50, 72), (-20, 70), (10, 66), (36, 60),
                                                                   (66, 78), (100, 76), (180, 100)], sym=False),
                                       k=1.055, vol=lambda a, t: 0.04 * (1 - t), clumps=22, groove=0.04, phase=0.9,
                                       tips=lambda a: 7 * math.exp(-((a + 20) / 45) ** 2) + 7, cap=cap, nrow=12))
        elif name == "undercut":
            # shaved under-layer + a long top flopped over to one side
            hmass(f"{pre}_mass", grp, TIGHT, k=1.016, lip=0.003, nrow=10, dark=0.5)
            hmass(f"{pre}_H_top", grp, tab([(-180, 62), (-120, 76), (-70, 84), (-30, 76), (0, 64), (50, 38), (110, 38), (180, 60)], sym=False),
                  k=1.07, vol=lambda a, t: (0.05 + 0.09 * hsm(30, -80, a)) * math.sin(math.pi * min(1.0, t * 1.1)) ** 0.6,
                  clumps=10, groove=0.03, tips=lambda a: 14 * hsm(20, -60, a) + 3, phase=0.3, nrow=10, lip=0.02)
        elif name == "fade":
            # skin fade: sides clipped tight to the head (buzz-length, darker toward the ears), short textured crop on top
            hmass(f"{pre}_mass", grp, tab([(0, 61), (30, 61), (40, 66), (62, 70), (76, 92), (86, 90), (97, 76), (118, 80), (140, 100), (180, 110)]),
                  k=1.012, lip=0.002, nrow=10, dark=0.9, fade=0.35)
            hmass(f"{pre}_H_top", grp, tab([(0, 58), (40, 57), (90, 54), (180, 58)]), k=1.034,
                  vol=lambda a, t: 0.022 * (1 - t) ** 0.7 + 0.006, clumps=18, groove=0.012, phase=0.5,
                  tips=lambda a: 3 * math.exp(-(a / 50) ** 2), nrow=10, lip=0.003)
        elif name == "lob":
            # long bob: blunt straight hem at the shoulders, side part, ends turned slightly out
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 60), (30, 61), (52, 68), (66, 146), (180, 152)]), k=1.07,
                                       vol=lambda a, t: 0.05 * math.sin(math.pi * t) - 0.04 * hsm(0.9, 1.0, t), clumps=18, groove=0.01,
                                       part=(28, 7, 0.04), flare=0.18, cap=cap, naz=56, nrow=16, lip=0.014))
        elif name == "curtainBangs":
            # long hair with a centre-parted fringe: short at the part, sweeping longer out to both cheekbones
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 60), (12, 64), (26, 74), (40, 84), (56, 90), (70, 150), (120, 176), (180, 182)]), k=1.06,
                                       vol=lambda a, t: 0.04 * (1 - t) + 0.035 * math.exp(-((abs(a) - 30) / 20) ** 2) * math.sin(math.pi * min(1.0, t * 1.6)),
                                       clumps=16, groove=0.018, tips=lambda a: 1.5 + 5 * hsm(60, 90, abs(a)),
                                       part=(0, 5, 0.07), flare=0.14, cap=cap, naz=56, nrow=16))
        elif name == "shag":
            # layered shag: full choppy crown, feathered fringe, piecey layers flicking out at jaw and neck
            both(lambda tg, cap: hmass(f"{pre}{tg}_mass", grp, tab([(0, 68), (30, 70), (54, 76), (70, 116), (120, 128), (180, 140)]), k=1.07,
                                       vol=lambda a, t: 0.08 * math.sin(math.pi * min(1.0, t * 1.3)) + 0.02, clumps=18, groove=0.035,
                                       tips=lambda a: 9 + 4 * math.exp(-(a / 40) ** 2), flare=0.3, cap=cap, naz=56, nrow=16))
        elif name == "messyBun":
            # pulled up loosely: lumpy uneven mass, a big lopsided two-knot bun with loops sticking out, long face-framing strands
            hmass(f"{pre}_mass", grp, tab([(-180, 116), (-118, 82), (-97, 77), (-86, 93), (-76, 100), (-60, 74), (-30, 61), (-8, 63), (12, 60),
                                          (40, 62), (60, 72), (76, 98), (86, 93), (97, 77), (118, 82), (180, 116)], sym=False),
                  k=1.038, clumps=14, groove=0.022, bumps=0.035, nrow=12, lip=0.008)
            bc, ax = HC + Vector((0.025, 0.05, 0.25)), Vector((0.2, 0.2, 1)).normalized()
            hbun(f"{pre}_H_knot", grp, bc, (0.08, 0.075, 0.062), axis=ax)
            hbun(f"{pre}_H_knot2", grp, HC + Vector((-0.04, 0.025, 0.275)), (0.055, 0.05, 0.047), axis=Vector((-0.5, 0.1, 1)).normalized())
            tie(f"{pre}_H_tie", grp, HC + Vector((0.01, 0.04, 0.2)), ax, r=0.05)
            for n, (az, el, r) in enumerate(((-120, 0.3, 0.038), (-20, 0.55, 0.032), (75, 0.2, 0.036))):
                d = Vector((math.sin(az * DEG), -math.cos(az * DEG), el)).normalized()
                ellip(f"{pre}_H_lump{n}", (r, r * 0.92, r * 0.85), bc + d * 0.07, HAIR, grp, seg=10, rings=6)
            for side in (-1, 1):
                c, d = on(side * 50 * DEG, 30 * DEG, 1.09)
                hclump(f"{pre}_H_strand{side}", grp, [c, c + Vector((side * 0.012, -0.012, -0.05)), c + Vector((side * 0.002, -0.016, -0.11)),
                                                      c + Vector((side * 0.012, -0.01, -0.13))], 0.012, prof=(1.0, 0.9, 0.35), n=5, sub=2)
        elif name == "frenchCrop":
            # French crop: skin-short dark sides, choppy textured top ending in a thick blunt fringe straight across the brow
            hmass(f"{pre}_mass", grp, tab([(0, 68), (30, 68), (40, 68), (62, 70), (76, 92), (86, 90), (97, 76), (118, 80), (140, 100), (180, 110)]),
                  k=1.014, lip=0.002, nrow=10, dark=0.85, fade=0.3)
            hmass(f"{pre}_H_top", grp, tab([(0, 61), (34, 61), (46, 58), (60, 52), (90, 50), (180, 54)]), k=1.038,
                  vol=lambda a, t: 0.016 * (1 - t) ** 0.4 + 0.012, clumps=26, groove=0.008, bumps=0.005, nrow=10, lip=0.026)
        elif name == "receding":
            # short and neat with a receding M-shaped hairline: higher at the temples, a small peak in the middle
            hmass(f"{pre}_mass", grp, tab([(0, 52), (16, 47), (32, 38), (50, 50), (70, 74), (80, 96), (88, 93), (97, 77), (118, 82),
                                            (140, 104), (180, 116)]),
                  k=1.028, clumps=14, groove=0.01, nrow=12, lip=0.006)
        elif name == "mohawk":
            # shaved round sides + one tall crest of blades from forehead to nape
            hmass(f"{pre}_mass", grp, TIGHT, k=1.02, lip=0.004, nrow=10, dark=0.6)
            for j in range(7):
                f = j / 6
                el = (34 + f * 118) * DEG
                p0, d = on(0.0, el, 1.0)
                back = Vector((0, math.sin(el), math.cos(el)))  # tangent pointing toward the nape
                h = 0.15 - 0.06 * abs(f - 0.3)
                hclump(f"{pre}_H_blade{j}", grp, [p0, p0 + d * h * 0.5 + back * 0.02, p0 + d * h + back * 0.06], 0.014,
                       prof=(1.0, 0.8, 0.0), flat=3.0, n=8, sub=3, up=back)
        elif name == "spiky":
            # short base + a ring of chunky pointed spikes all round the head
            hmass(f"{pre}_mass", grp, SHORT, k=1.04, clumps=14, groove=0.015, tips=5, nrow=10)
            for k_, (az, el, h) in enumerate(((0, 40, 0.15), (-38, 42, 0.14), (38, 42, 0.14), (-78, 32, 0.13), (78, 32, 0.13), (0, 72, 0.16),
                                               (-55, 66, 0.15), (55, 66, 0.15), (-118, 46, 0.14), (118, 46, 0.14), (180, 58, 0.14),
                                               (-150, 28, 0.12), (150, 28, 0.12))):
                p, d = on(az * DEG, el * DEG, 1.0)
                tip = (d + Vector((0, 0, 0.45)) + Vector((0, 0.25, 0))).normalized()
                hclump(f"{pre}_H_spike{k_}", grp, [p - d * 0.01, p + d * h * 0.45 + tip * h * 0.1, p + tip * h], 0.034,
                       prof=(1.0, 0.7, 0.0), flat=0.7, n=8, sub=3)
        elif name == "bun":
            # sleek pulled-back mass with comb lines up to a big round knot on top
            hmass(f"{pre}_mass", grp, TIGHT, k=1.03, clumps=20, groove=0.008, nrow=12, lip=0.008)
            hbun(f"{pre}_H_knot", grp, HC + Vector((0, 0.04, 0.245)), (0.08, 0.08, 0.07), axis=(0, 0.25, 1))
            tie(f"{pre}_H_tie", grp, HC + Vector((0, 0.03, 0.19)), (0, 0.25, 1), r=0.05)
        elif name == "topKnot":
            # sleek mass + a small knot high at the back of the crown with a splayed tuft
            hmass(f"{pre}_mass", grp, TIGHT, k=1.03, clumps=20, groove=0.008, nrow=12, lip=0.008)
            at, ax = HC + Vector((0, 0.12, 0.2)), Vector((0, 0.55, 1)).normalized()
            hbun(f"{pre}_H_knot", grp, at + ax * 0.03, (0.05, 0.05, 0.045), axis=ax)
            tie(f"{pre}_H_tie", grp, at, ax, r=0.034)
            for k_, sx in enumerate((-1, 0, 1)):
                hclump(f"{pre}_H_tuft{k_}", grp, [at + ax * 0.06, at + ax * 0.1 + Vector((sx * 0.025, 0.02, 0.01)),
                                                  at + ax * 0.12 + Vector((sx * 0.05, 0.06, -0.02))], 0.022, prof=(1.0, 0.8, 0.0), flat=0.6, n=8)
        elif name == "ponytail":
            # swept back tight with comb lines, one long tail swinging from the back of the crown
            hmass(f"{pre}_mass", grp, tab([(0, 60), (34, 61), (60, 72), (76, 96), (86, 93), (97, 77), (118, 82), (140, 104), (180, 114)]),
                  k=1.03, clumps=22, groove=0.008, nrow=12, lip=0.008)
            at = HC + Vector((0, 0.2, 0.06))
            tie(f"{pre}_tie", grp, at, (0, 1, 0.35), r=0.036)
            hclump(f"{pre}_tail", grp, [at - Vector((0, 0.01, 0)), at + Vector((0, 0.06, -0.01)), at + Vector((0.01, 0.1, -0.1)),
                                        at + Vector((0.0, 0.085, -0.22)), at + Vector((-0.015, 0.06, -0.31))], 0.042,
                   prof=(0.75, 1.15, 1.0, 0.75, 0.0), flat=0.75, n=10, sub=4, up=(0, 1, 0))
        elif name == "pigtails":
            # centre part, two tails tied low at ear height swinging out and down
            hmass(f"{pre}_mass", grp, TIGHT, k=1.035, clumps=18, groove=0.01, part=(0, 5, 0.05), nrow=12, lip=0.01)
            for side in (-1, 1):
                at = HC + Vector((side * 0.2, 0.06, -0.02))
                tie(f"{pre}_tie{side + 1}", grp, at, (side, 0.3, 0.1), r=0.03)
                hclump(f"{pre}_tail{side + 1}", grp, [at - Vector((side * 0.01, 0, 0)), at + Vector((side * 0.05, 0.01, -0.01)),
                                                      at + Vector((side * 0.08, 0.02, -0.1)), at + Vector((side * 0.07, 0.0, -0.21)),
                                                      at + Vector((side * 0.04, -0.01, -0.27))], 0.036,
                       prof=(0.7, 1.15, 1.0, 0.7, 0.0), flat=0.8, n=10, sub=3, up=(side, 0, 0))
        elif name == "braids":
            # centre part, two thick plaits falling in front of the shoulders, banded ends with a tuft
            hmass(f"{pre}_mass", grp, TIGHT, k=1.035, clumps=18, groove=0.01, part=(0, 5, 0.05), nrow=12, lip=0.01)
            for side in (-1, 1):
                pts = [HC + Vector((side * 0.19, 0.03, -0.02)), HC + Vector((side * 0.2, -0.0, -0.12)),
                       HC + Vector((side * 0.18, -0.04, -0.24)), HC + Vector((side * 0.16, -0.06, -0.33))]
                hclump(f"{pre}_plait{side + 1}", grp, pts, 0.03, prof=(0.85, 1.0, 0.92, 0.8), n=9, sub=6, lobes=3, turns=4.5, up=(side, 0, 0))
                end = pts[-1]
                tie(f"{pre}_tie{side + 1}", grp, end, (side * 0.15, -0.15, 1), r=0.022)
                hclump(f"{pre}_tuft{side + 1}", grp, [end, end + Vector((side * 0.005, -0.008, -0.04)), end + Vector((side * 0.002, -0.01, -0.075))],
                       0.024, prof=(0.9, 1.0, 0.0), n=8, sub=2, up=(side, 0, 0))
        elif name == "spaceBuns":
            # centre part, two round buns high on either side of the crown
            hmass(f"{pre}_mass", grp, TIGHT, k=1.035, clumps=18, groove=0.01, part=(0, 5, 0.05), nrow=12, lip=0.01)
            for side in (-1, 1):
                p, d = on(side * 50 * DEG, 52 * DEG, 1.04)
                hbun(f"{pre}_H_bun{side + 1}", grp, p + d * 0.045, (0.062, 0.062, 0.056), axis=d)
                tie(f"{pre}_H_tie{side + 1}", grp, p, d, r=0.042)
        elif name == "dreads":
            # many thick knobbly locs falling to the shoulders all round the back and sides
            hmass(f"{pre}_mass", grp, SHORT, k=1.045, bumps=0.02, naz=40, nrow=8)
            for k_ in range(13):
                az = (68 + k_ * (224 / 12)) * DEG
                p, d = on(az, 22 * DEG, 1.04)
                pm = on(az, -6 * DEG, 1.1)[0]
                z_end = -0.31 + 0.05 * (k_ % 3)
                hclump(f"{pre}_lock{k_}", grp, [p, pm, Vector((pm.x * 1.02, pm.y * 1.02, HC.z + (z_end - 0.0) * 0.55)),
                                                 Vector((pm.x * 0.98, pm.y * 0.98, HC.z + z_end))], 0.021,
                       prof=(1.0, 1.05, 1.0, 0.85), n=6, sub=3, beads=4)
            for k_, (x0, x1) in enumerate(((-0.06, -0.15), (0.06, 0.15))):
                hclump(f"{pre}_H_front{k_}", grp, [HC + Vector((x0, -0.12, 0.17)), HC + Vector(((x0 + x1) * 0.55, -0.2, 0.08)),
                                                   HC + Vector((x1, -0.17, -0.02)), HC + Vector((x1, -0.13, -0.12))], 0.02,
                       prof=(1.0, 1.0, 0.95, 0.85), n=6, sub=3, beads=3)
        elif name == "cornrows":
            # snug dark base with tight raised braided rows running front to back
            hmass(f"{pre}_mass", grp, TIGHT, k=1.018, lip=0.004, naz=40, nrow=8, dark=0.62)
            for k_ in range(-3, 4):
                az = k_ * 0.19
                pts = [on(az * (1.0 - 0.18 * (e > 90)), e * DEG, 1.03)[0] for e in (30, 60, 90, 120, 150)]
                hclump(f"{pre}_H_row{k_ + 3}", grp, pts, 0.011, prof=(0.8, 1.0, 1.0, 1.0, 0.7), flat=0.8, n=6, sub=5, beads=11)

    for o in list(bpy.data.objects):  # knots: soft top-lit shade so every joined hair mesh carries COLOR_0
        if o.name.startswith("hair_") and o.type == "MESH" and o.data.materials[0] == HAIR and not o.data.color_attributes:
            hvc(o, [0.68 + 0.3 * (0.5 + 0.5 * v.normal.z) for v in o.data.vertices])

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

    # --- tops: a smooth shell per body (`_B<body>`: hugs that torso and its chest shape, and still covers the
    # group-fitted bottoms at the hem), sleeves on the arm pivots. Fabric: a 64 px greyscale knit tile whose UV scale is
    # set per piece (fine jersey, fleece, chunky knit; stretched along v it reads as rib bands), times baked vertex
    # shading (fold valleys, armpits, hem shadow). The app multiplies both by the top colour.
    def smooth(e0, e1, x):
        k = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
        return k * k * (3 - 2 * k)

    KNIT = bpy.data.images.new("top_knit", 64, 64)
    _px = []
    for yy in range(64):
        for xx in range(64):
            cu, cv = (xx % 16 + 0.5) / 16, (yy % 16 + 0.5) / 16
            u = abs(cu - 0.5) * 2  # 0 on a stitch column's spine, 1 at its edge: two slanted lobes make the V
            lobe = max(0.0, 1 - (abs(u - 0.18 - 0.62 * cv) / 0.36) ** 2) ** 0.6
            g = 0.85 + 0.15 * lobe * (0.82 + 0.18 * math.sin(math.pi * cv))
            _px += (g, g, g, 1.0)
    KNIT.pixels = _px
    KNIT.pack()
    _kt = TOP.node_tree.nodes.new("ShaderNodeTexImage")
    _kt.image, _kt.interpolation = KNIT, "Linear"
    TOP.node_tree.links.new(_kt.outputs["Color"], TOP.node_tree.nodes["Principled BSDF"].inputs["Base Color"])

    def fabric(o, gauge, rib=False, shade=None):
        """UVs (u around the piece's vertical axis, v up; `gauge` = world width of one 4-stitch tile, a whole number of
        tiles around) and the baked vertex shade (shade(co) -> 0.45..1)."""
        me = o.data
        vs = me.vertices
        cx = sum(v.co.x for v in vs) / max(1, len(vs))
        cx = cx if abs(cx) > 0.06 else 0.0
        rad = sum(math.hypot(v.co.x - cx, v.co.y) for v in vs) / max(1, len(vs))
        su, sv = max(1, round(2 * math.pi * rad / gauge)), 1 / (gauge * (10 if rib else 0.8))
        uv = me.uv_layers[0] if me.uv_layers else me.uv_layers.new(name="UVMap")
        for poly in me.polygons:
            us = [(math.atan2(vs[me.loops[li].vertex_index].co.y, vs[me.loops[li].vertex_index].co.x - cx) / (2 * math.pi)) % 1.0 for li in poly.loop_indices]
            wrap = max(us) - min(us) > 0.5
            for li, u in zip(poly.loop_indices, us):
                uv.data[li].uv = ((u + (1.0 if wrap and u < 0.5 else 0.0)) * su, vs[me.loops[li].vertex_index].co.z * sv)
        col = me.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
        for v in vs:
            k = min(1.0, max(0.45, shade(v.co) if shade else 1.0))
            col.data[v.index].color = (k, k, k, 1.0)
        return o

    def shell_prof(bn, t, zs):
        """Rows (z, rx, ry): this body's torso + t; below the waist it widens to the body group's fit (bottoms are
        fitted per group), never less than 0.024 over the skin so waistbands and belt loops stay under the hem."""
        sw, d, ww, hw = BODIES[bn]
        g = next(v for k, v in FITS.items() if bn in k.split("-"))
        own, cov = torso_prof(sw, d, ww, hw, t=t), torso_prof(*g[:4], t=max(t, 0.024))
        out = []
        for z in zs:
            zc = max(0.271, z)
            _, rx, ry = prof_at(own, zc)
            _, gx, gy = prof_at(cov, zc)
            gx = max(gx, LEG_X + 0.094)  # the widest pants' leg tops (baggy, set out 14 mm; boardshorts) stay under the hem
            k = smooth(0.38, 0.33, z)
            out.append((z, rx + max(0.0, gx - rx) * k, ry + max(0.0, gy - ry) * k))
        return out

    def patch(name, prof, zs, span, nu, out, material, parent, depth=0.0, wave=None):
        """Grid on the torso profile: rows at zs, nu columns across span(z) -> (a0, a1) radians (front = -pi/2), pushed
        `out` off the profile. A full turn welds into a closed shell; depth > 0 gives a slab with edges (panels, lapels)."""
        bm = bmesh.new()

        def layer(o):
            rows = []
            for z in zs:
                _, rx, ry = prof_at(prof, z)
                a0, a1 = span(z)
                row = []
                for i in range(nu + 1):
                    a = a0 + (a1 - a0) * i / nu
                    k = wave(a, z) if wave else 1.0
                    row.append(bm.verts.new(((rx * k + o) * math.cos(a), (ry * k + o) * math.sin(a), z)))
                rows.append(row)
            return rows

        A = layer(out)
        for r0, r1 in zip(A, A[1:]):
            for i in range(nu):
                bm.faces.new((r0[i], r0[i + 1], r1[i + 1], r1[i]))
        if depth:
            Bl = layer(out - depth)
            for r0, r1 in zip(Bl, Bl[1:]):
                for i in range(nu):
                    bm.faces.new((r1[i], r1[i + 1], r0[i + 1], r0[i]))
            edge = [(A[0][i], A[0][i + 1], Bl[0][i + 1], Bl[0][i]) for i in range(nu)]
            edge += [(A[-1][i + 1], A[-1][i], Bl[-1][i], Bl[-1][i + 1]) for i in range(nu)]
            edge += [(A[j + 1][0], A[j][0], Bl[j][0], Bl[j + 1][0]) for j in range(len(zs) - 1)]
            edge += [(A[j][nu], A[j + 1][nu], Bl[j + 1][nu], Bl[j][nu]) for j in range(len(zs) - 1)]
            for f in edge:
                bm.faces.new(f)
        bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-6)
        return from_bm(name, bm, material, parent)

    FULL = lambda z: (-math.pi / 2, 1.5 * math.pi)
    ZS = [0.30, 0.33, 0.365, 0.40, 0.435, 0.465, 0.49, 0.515, 0.538, 0.556, 0.568]

    def tank_top(a):
        """Upper edge of the tank top: low armholes at the sides, straps over the shoulders, a scoop neck."""
        u = abs(math.cos(a))
        z = 0.43 + (0.565 - 0.43) * smooth(0.8, 0.6, u)
        scoop = 0.5 if math.sin(a) < 0 else 0.535
        return scoop + (z - scoop) * smooth(0.1, 0.32, u)

    def tank_pt(prof, a, f, out=0.0, bn="regular"):
        z = prof[0][0] + (tank_top(a) - prof[0][0]) * f
        _, rx, ry = prof_at(prof, z)
        k = chest_k(bn, a, z) * (1 + 0.012 * math.sin(7 * a + 13 * z) * max(0.0, (0.42 - z) / 0.42))
        return Vector(((rx * k + out) * math.cos(a), (ry * k + out) * math.sin(a), z))

    def tank_shell(name, prof, grp, bn, seg=32, rows=9):
        """Tank top as one shell whose rows follow tank_top, so armholes and neckline are smooth edges."""
        bm = bmesh.new()
        grid = [[bm.verts.new(tank_pt(prof, 2 * math.pi * i / seg, j / rows, bn=bn)) for i in range(seg)] for j in range(rows + 1)]
        for j in range(rows):
            for i in range(seg):
                k = (i + 1) % seg
                bm.faces.new((grid[j][i], grid[j][k], grid[j + 1][k], grid[j + 1][i]))
        return from_bm(name, bm, TOP, grp)

    def surf_y(prof, x, z, out, bn="regular"):
        """Front surface y of the shell at (x, z) with the body's chest shape, `out` further forward (prints, strings)."""
        _, rx, ry = prof_at(prof, z)
        return -(ry * chest_k(bn, -math.pi / 2, z) + out) * math.sqrt(max(0.0, 1 - (x / (rx + out)) ** 2))

    # per top: shell offset over the skin, fold amplitude, knit gauge, sleeve (arm-space profile builder or None)
    TOPS = {"tee": (0.016, 0.012, 0.016), "hoodie": (0.024, 0.02, 0.022), "jacket": (0.026, 0.008, 0.016),
            "tank": (0.014, 0.0, 0.028), "sweater": (0.023, 0.026, 0.045), "jersey": (0.019, 0.014, 0.018)}
    for name, (t, amp, gauge) in TOPS.items():
        manifest["top"].append(name)
        pre = f"top_{name}"
        grp = empty(pre, (0, 0, 0), root)
        for bn, (sw, d, ww, hw) in BODIES.items():
            tg = f"{pre}_B{bn}"
            ag = LIMBS[bn][0]
            wave = lambda a, z, bn=bn, amp=amp: chest_k(bn, a, z) * (1 + amp * math.sin(7 * a + 13 * z) * max(0.0, (0.43 - z) / 0.43))

            def body_shade(c, zhem=0.3, amp=amp):
                a = math.atan2(c.y, c.x)
                k = 1.0 - 4.5 * amp * max(0.0, -math.sin(7 * a + 13 * c.z)) * max(0.0, (0.43 - c.z) / 0.43)
                k -= 0.26 * abs(math.cos(a)) ** 6 * math.exp(-((c.z - 0.47) / 0.035) ** 2)  # armpits
                k -= 0.2 * math.exp(-((c.z - zhem) / 0.014) ** 2)  # shadow over the hem band
                k -= 0.12 * max(0.0, c.z - 0.54) / 0.04  # under the chin / collar
                return k

            def sleeve_shade(c, z_end):
                cx = c.x
                k = 1.0 - 0.18 * math.exp(-((c.z - z_end) / 0.012) ** 2)
                return k - 0.2 * max(0.0, (0.12 - abs(cx)) / 0.04) * (1 if c.z < 0.5 else 0)  # inner arm faces the torso

            mine = []  # TOP meshes that take the shell's fabric at the end; bands and special pieces call fabric() at once
            hem_z = 0.3
            if name == "tank":
                prof = shell_prof(bn, t, [0.28] + ZS + [0.578])
                fabric(tank_shell(f"{tg}_torso", prof, grp, bn), 0.026, rib=True, shade=lambda c: body_shade(c, 0.29))
                tube(f"{tg}_trim", [tank_pt(prof, 2 * math.pi * k / 32, 1.0, 0.003, bn) for k in range(32)], 0.006, TOP2W, grp, cyclic=True, res=1, bev=1)
                ring(f"{tg}_hem", 1.0, 0.006, (0, 0, prof[0][0] + 0.004), TOP2W, grp, n=24, scale=(prof[0][1] * chest_k(bn, 0, 0.3) + 0.002, prof[0][2] + 0.002))
                continue

            # ---- torso shell
            if name == "jacket":
                zs = [0.255, 0.29] + ZS[1:]
                prof = shell_prof(bn, t, zs)
                gap = lambda z: 0.035 + 0.3 * smooth(0.43, 0.56, z)  # half-opening (rad): open V down to the chest
                span = lambda z: (-math.pi / 2 + gap(z), 1.5 * math.pi - gap(z))
                mine.append(patch(f"{tg}_torso", prof, zs, span, 22, 0.0, TOP, grp, wave=wave))
                # inner tee in the opening (the trim colour), its own crew neck under the chin
                iz = [0.28, 0.4, 0.49, 0.538, 0.568, 0.578]
                inner = shell_prof(bn, 0.009, iz)
                patch(f"{tg}_inner", inner, iz, lambda z: (-math.pi / 2 - 0.5, -math.pi / 2 + 0.5), 8, 0.0, TOP2W, grp, wave=lambda a, z, bn=bn: chest_k(bn, a, z))
                # lapels folded over the chest: widening upward from the V's bottom, a notch below the collar
                for side in (-1, 1):
                    lz = [0.44, 0.47, 0.5, 0.53, 0.553]
                    lw = {0.44: 0.02, 0.47: 0.1, 0.5: 0.2, 0.53: 0.3, 0.553: 0.22}
                    if side < 0:
                        lsp = lambda z: (1.5 * math.pi - gap(z) - lw[z] - 0.001, 1.5 * math.pi - gap(z) + 0.012)
                    else:
                        lsp = lambda z: (-math.pi / 2 + gap(z) - 0.012, -math.pi / 2 + gap(z) + lw[z] + 0.001)
                    mine.append(patch(f"{tg}_lapel{side}", prof, lz, lsp, 3, 0.011, TOP, grp, depth=0.005, wave=wave))
                # collar: a band behind the neck that rolls out and up, joining the lapels
                cprof = [(0.548, prof[-1][1] + 0.004, prof[-1][2] + 0.004), (0.575, prof[-1][1] + 0.002, prof[-1][2]), (0.596, prof[-1][1] + 0.014, prof[-1][2] + 0.012)]
                mine.append(patch(f"{tg}_collar", cprof, [0.548, 0.575, 0.596], lambda z: (-math.pi / 2 + 0.62, 1.5 * math.pi - 0.62), 12, 0.006, TOP, grp, depth=0.006))
                # chest flap pockets with a button, two buttons on the left front edge
                for side in (-1, 1):
                    a_c = -math.pi / 2 + side * 0.62
                    mine.append(patch(f"{tg}_flap{side}", prof, [0.43, 0.446, 0.458], lambda z, a_c=a_c: (a_c - 0.22, a_c + 0.22), 4, 0.006, TOP, grp, depth=0.006, wave=wave))
                    _, rx, ry = prof_at(prof, 0.437)
                    ellip(f"{tg}_btn{side}", (0.0055, 0.004, 0.0055), (math.cos(a_c) * (rx + 0.013), math.sin(a_c) * (ry + 0.012), 0.437), METAL, grp, seg=6, rings=3)
                hem_z = 0.255
            else:
                zs = ZS[:]
                if name in ("hoodie", "sweater"):
                    zs = [0.29] + zs[2:]  # baggier, blousing over a ribbed band
                prof = shell_prof(bn, t, zs)
                if name in ("hoodie", "sweater"):
                    prof[0] = (prof[0][0], prof[0][1] + 0.006, prof[0][2] + 0.005)
                span = FULL
                if name == "jersey":
                    vd = lambda z: 0.42 * smooth(0.47, 0.568, z) ** 0.7  # V-neck half-opening (rad)
                    span = lambda z: (-math.pi / 2 + vd(z), 1.5 * math.pi - vd(z))
                    zs = ZS[:6] + [0.478] + ZS[6:]
                    prof = shell_prof(bn, t, zs)
                mine.append(patch(f"{tg}_torso", prof, zs, span, 24 if name in ("tee", "jersey") else 22, 0.0, TOP, grp, wave=wave))
                hem_z = zs[0]

            # ---- hem: rolled edge (tee, jersey) or a tucked rib band (hoodie, sweater)
            if name in ("hoodie", "sweater"):
                bh = 0.036 if name == "sweater" else 0.026
                h0 = prof[0]
                band = [(0.29 - bh, h0[1] - 0.004, h0[2] - 0.004), (0.29 - bh * 0.5, h0[1] - 0.006, h0[2] - 0.006), (0.292, h0[1] - 0.007, h0[2] - 0.007)]
                fabric(patch(f"{tg}_band", band, [b[0] for b in band], FULL, 22, 0.0, TOP, grp, wave=lambda a, z, bn=bn: chest_k(bn, a, z)),
                                0.03, rib=True, shade=lambda c, b0=0.29 - bh: 0.82 + 0.18 * smooth(b0, b0 + 0.01, c.z))
                hem_z = 0.29 - bh
            elif name in ("tee", "jersey"):
                h0 = prof[0]
                roll = [(0.284, h0[1] + 0.002, h0[2] + 0.002), (0.29, h0[1] + 0.005, h0[2] + 0.005), (0.3, h0[1] + 0.001, h0[2] + 0.001)]
                o = patch(f"{tg}_hemroll", roll, [r[0] for r in roll], FULL, 24, 0.0, TOP if name == "tee" else TOP2W, grp, wave=wave)
                if name == "tee":
                    mine.append(o)
                hem_z = 0.284

            # ---- neck
            top = prof[-1]
            if name == "tee":
                cb = [(0.562, top[1] + 0.001, top[2] + 0.001), (0.571, top[1] + 0.004, top[2] + 0.004), (0.58, top[1] - 0.008, top[2] - 0.008)]
                fabric(patch(f"{tg}_crew", cb, [c[0] for c in cb], FULL, 22, 0.0, TOP, grp), 0.02, rib=True)
            elif name == "sweater":
                # thick folded roll neck up under the chin
                rn = [(0.55, top[1] + 0.004, top[2] + 0.004), (0.572, top[1] + 0.013, top[2] + 0.012), (0.6, top[1] - 0.016, top[2] - 0.018)]
                fabric(patch(f"{tg}_rollneck", rn, [r[0] for r in rn], FULL, 22, 0.0, TOP, grp), 0.035, rib=True,
                                shade=lambda c: 0.78 + 0.22 * math.exp(-((c.z - 0.575) / 0.018) ** 2))
            elif name == "jersey":
                # contrast V trim on both edges, meeting at the point
                for side in (-1, 1):
                    pts = []
                    for z in (0.478, 0.5, 0.525, 0.55, 0.568, 0.578):
                        zc = min(z, 0.568)
                        _, rx, ry = prof_at(prof, zc)
                        a = -math.pi / 2 + side * (vd(zc) + 0.035)
                        pts.append((math.cos(a) * (rx + 0.004), math.sin(a) * (ry + 0.004), z if z < 0.578 else 0.574))
                    pts[0] = (0.0, pts[0][1] - 0.002, 0.472)
                    wear_ribbon(f"{tg}_vtrim{side}", pts, 0.014, 0.005, TOP2W, grp, up=(0, -1, 0))
            elif name == "hoodie":
                # the hood bunched around the neck: a thick horseshoe roll open at the front, its body lying on the back
                nx, ny = top[1] + 0.022, top[2] + 0.02
                bm = bmesh.new()
                rings = []
                for k in range(8):
                    f = k / 7
                    a = -math.pi / 2 - 0.62 - (2 * math.pi - 1.24) * f  # front-left, round the back, to front-right
                    back = max(0.0, math.sin(a))
                    mid = (1 - abs(2 * f - 1)) ** 0.6
                    c = Vector((math.cos(a) * nx * (1 + 0.12 * back), math.sin(a) * ny * (1 + 0.35 * back), 0.55 + 0.026 * mid + 0.008 * back))
                    out_v, r = Vector((math.cos(a), math.sin(a), 0)), 0.011 + 0.021 * mid
                    rings.append([bm.verts.new(c + out_v * (r * (1 + 0.5 * back) * math.cos(b)) + Vector((0, 0, r * math.sin(b))))
                                  for b in (2 * math.pi * i / 10 for i in range(10))])
                for r0, r1 in zip(rings, rings[1:]):
                    for i in range(10):
                        bm.faces.new((r0[i], r0[(i + 1) % 10], r1[(i + 1) % 10], r1[i]))
                bm.faces.new(rings[0])
                bm.faces.new(rings[-1])
                bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
                fabric(from_bm(f"{tg}_hood", bm, TOP, grp), gauge, shade=lambda c: 0.72 + 0.28 * min(1.0, max(0.0, (c.z - 0.545) / 0.04)))
                fabric(ellip(f"{tg}_hoodback", (sw * 0.62 + 0.012, 0.03, 0.085), (0, prof_at(prof, 0.5)[2] + 0.012, 0.505), TOP, grp, seg=10, rings=6, rot=(-0.12, 0, 0),
                                      deform=lambda c: Vector((c.x * (1 - 0.35 * max(0.0, -c.z)), c.y, c.z))), gauge,
                                shade=lambda c: 0.7 + 0.3 * smooth(0.43, 0.56, c.z))
                for side in (-1, 1):
                    pts = [(side * 0.03, surf_y(prof, 0.03, 0.56, 0.012, bn), 0.56), (side * 0.033, surf_y(prof, 0.033, 0.52, 0.006, bn), 0.52), (side * 0.031, surf_y(prof, 0.031, 0.47, 0.006, bn), 0.47)]
                    wear_ribbon(f"{tg}_string{side}", pts, 0.008, 0.004, TOP2W, grp, up=(0, -1, 0))
                    ellip(f"{tg}_aglet{side}", (0.0055, 0.0055, 0.011), (side * 0.031, surf_y(prof, 0.031, 0.46, 0.006, bn), 0.461), METAL, grp, seg=6, rings=3)
                # kangaroo pocket: a padded panel on the belly, slanted hand openings at the sides
                pz = [0.315, 0.36, 0.405]
                mine.append(patch(f"{tg}_pocket", prof, pz, lambda z: (-math.pi / 2 - 0.62 + 2.4 * (z - 0.315), -math.pi / 2 + 0.62 - 2.4 * (z - 0.315)), 6, 0.008, TOP, grp, depth=0.008, wave=wave))

            # ---- sleeves
            RS = 0.034 * ag * (1.08 if bn == "broad" else 1.0) + 0.013
            wr = 0.023 * ag
            cap = [(0.0, RS + 0.004), (0.022, RS * 0.86), (0.04, RS * 0.5), (0.047, 0.0)]
            sleeve, cuff, cuff_mat = None, None, TOP
            if name == "tee":
                sleeve = [(-0.082, RS + 0.004), (-0.075, RS + 0.008), (-0.066, RS + 0.004), (-0.035, RS + 0.001)] + cap
            elif name == "jersey":
                sleeve = [(-0.09, RS + 0.012), (-0.05, RS + 0.008)] + cap
                cuff, cuff_mat = [(-0.098, RS + 0.0135), (-0.088, RS + 0.0145), (-0.078, RS + 0.013)], TOP2W
            elif name == "hoodie":
                sleeve = [(-0.17, wr + 0.009), (-0.1, RS + 0.009), (-0.045, RS + 0.008)] + cap
                cuff = [(-0.19, wr + 0.007), (-0.167, wr + 0.0085)]
            elif name == "sweater":
                sleeve = [(-0.168, wr + 0.009), (-0.11, RS + 0.014), (-0.05, RS + 0.01)] + cap
                cuff = [(-0.192, wr + 0.008), (-0.165, wr + 0.0095)]
            elif name == "jacket":
                sleeve = [(-0.168, RS - 0.004), (-0.1, RS + 0.002), (-0.045, RS + 0.004)] + cap
                cuff = [(-0.186, RS - 0.001), (-0.165, RS - 0.001)]
            for side, piv in ((-1, shL), (1, shR)):
                s = "L" if side < 0 else "RS"
                M = arm_M(side, sw)
                z_end = (M @ Vector((0, 0, sleeve[0][0]))).z
                fabric(lathe(f"{tg}_sleeve{s}", sleeve, TOP, piv, seg=12, M=M, wave=lambda a, z, amp=amp: 1 + 0.6 * amp * math.sin(5 * a + 30 * z), caps=(False, False)),
                       gauge, shade=lambda c, ze=z_end: sleeve_shade(c, ze))
                if cuff:
                    o = lathe(f"{tg}_cuff{s}", cuff, cuff_mat, piv, seg=12, M=M, caps=(False, False))
                    if cuff_mat is TOP:
                        fabric(o, 0.02 if name != "jacket" else gauge, rib=name != "jacket")
                if name == "jersey":
                    wear_ribbon(f"{tg}_sstripe{s}", [M @ Vector((side * (RS + 0.008), 0, 0.02)), M @ Vector((side * (RS + 0.012), 0, -0.078))], 0.014, 0.004, TOP2W, piv, up=(0, 1, 0))

            # ---- signature extras
            if name == "tee":
                # bold star print on the chest (the trim colour)
                star = [(0.026 * math.cos(a) * (1 if k % 2 == 0 else 0.42), 0.026 * math.sin(a) * (1 if k % 2 == 0 else 0.42)) for k, a in enumerate(math.pi / 2 + i * math.pi / 5 for i in range(10))]
                wear_poly(f"{tg}_star", star, -0.002, 0.002, TOP2W, grp, M=T((0, surf_y(prof, 0, 0.44, 0.004, bn), 0.44)) @ R((math.pi / 2 + 0.05, 0, 0)))
            elif name == "jersey":
                # big "10" on the chest, side panels
                def chest_pts(pts2):
                    return [(x, surf_y(prof, x, z, 0.004, bn), z) for x, z in pts2]
                wear_ribbon(f"{tg}_num1", chest_pts([(-0.032, 0.452), (-0.022, 0.462), (-0.022, 0.4)]), 0.011, 0.004, TOP2W, grp, up=(0, -1, 0))
                ring(f"{tg}_num0", 1.0, 0.0055, (0.016, surf_y(prof, 0.016, 0.431, 0.004, bn), 0.431), TOP2W, grp, rot=(math.pi / 2, 0, 0), n=14, scale=(0.017, 0.027))
                for side in (-1, 1):
                    wear_ribbon(f"{tg}_side{side}", [(side * (prof_at(prof, z)[1] * chest_k(bn, 0, z) + 0.003), 0, z) for z in (0.3, 0.37, 0.44, 0.49)], 0.02, 0.005, TOP2W, grp, up=(side, 0, 0))
            elif name == "sweater":
                # three braided cables down the front: two zigzags in opposite phase cross into a chain of diamonds
                for cx in (-0.046, 0.0, 0.046):
                    for ph in (-1, 1):
                        pts = []
                        for k in range(9):
                            z = 0.31 + k * 0.027
                            x = cx + ph * 0.007 * (1 if k % 2 else -1)
                            pts.append((x, surf_y(prof, x, z, 0.003, bn), z))
                        mine.append(wear_ribbon(f"{tg}_cable{int(cx * 1000)}{ph}", pts, 0.008, 0.006, TOP, grp, up=(0, -1, 0)))

            for o in mine:
                fabric(o, 0.032 if name == "sweater" else gauge, rib=name == "sweater", shade=lambda c, zh=hem_z: body_shade(c, zh))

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

    # other fabrics: small greyscale tiles (base colour 1, the app multiplies by the bottom colour), each with its own weave
    def gtile(name, n, f):
        img = bpy.data.images.new(name, n, n)
        img.pixels = [c for yy in range(n) for xx in range(n) for g in [f(xx, yy)] for c in (g, g, g, 1.0)]
        img.pack()
        return img

    def fab_mat(name, img, rough=0.85):
        m = mat(name, (1, 1, 1), rough=rough)
        t = m.node_tree.nodes.new("ShaderNodeTexImage")
        t.image, t.interpolation = img, "Closest"
        m.node_tree.links.new(t.outputs["Color"], m.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
        return m

    _r2 = random.Random(11)
    _heather = [[0.9 + 0.1 * _r2.random() for _ in range(64)] for _ in range(64)]
    # knit: vertical wales (every other column a shade darker) over a heather speckle: sweatpants / activewear
    KNIT = fab_mat("bottom_knit", gtile("knit_jersey", 64, lambda xx, yy: _heather[yy][xx] * (0.9 if xx % 2 else 1.0)), rough=0.9)
    # chino twill: fine low-contrast diagonal, much quieter than denim (no warp streaks)
    CHINO = fab_mat("bottom_twill", gtile("chino_twill", 64, lambda xx, yy: 0.95 if (xx + yy) % 4 < 2 else 1.0))
    # ripstop: a reinforcement grid every 8 px over a plain weave: workwear cargo
    RIP = fab_mat("bottom_ripstop", gtile("ripstop", 64, lambda xx, yy: (0.8 if xx % 8 == 0 or yy % 8 == 0 else 1.0) * (0.96 if (xx + yy) % 2 else 1.0)))
    # tartan: crossed bands of three greys (sett 32 px) so the kilt is plaid in any colour
    _sett = [1.0] * 6 + [0.55] * 10 + [1.0] * 4 + [0.8] * 2 + [1.0] * 4 + [0.55] * 2 + [0.8] * 4
    TARTAN = fab_mat("bottom_tartan", gtile("tartan", 64, lambda xx, yy: 0.45 + 0.55 * (_sett[xx % 32] + _sett[yy % 32]) / 2 * (0.97 if (xx + yy) % 2 else 1.0)))
    FAB = {"jeans": DENIM, "bootcut": DENIM, "skinny": DENIM, "cutoffs": DENIM, "overalls": DENIM, "joggers": KNIT, "leggings": KNIT,
           "bikeshorts": KNIT, "chinos": CHINO, "shorts": CHINO, "capri": CHINO, "cargo": RIP, "kilt": TARTAN}
    VC_FILL = {DENIM.name: 0.66, KNIT.name: 0.9, CHINO.name: 0.9, RIP.name: 0.9, TARTAN.name: 0.95}

    def fab(o, x, shade=None, tu=6, tv=6 / 0.37):
        """Vertex shade (soft front light, darker inside/behind, or `shade(dx, dy, z)`) + cylindrical UVs around x."""
        attr = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
        for v in o.data.vertices:
            dx, dy, z = v.co.x - x, v.co.y, v.co.z
            k = shade(dx, dy, z) if shade else 0.8 + 0.2 * max(0.0, -dy / max(1e-6, math.hypot(dx, dy)))
            attr.data[v.index].color = (k, k, k, 1.0)
        uv = o.data.uv_layers.new(name="UVMap")
        for poly in o.data.polygons:
            us = []
            for li in poly.loop_indices:
                c = o.data.vertices[o.data.loops[li].vertex_index].co
                us.append((math.atan2(c.y, c.x - x) / (2 * math.pi)) % 1.0)
            wrap = max(us) - min(us) > 0.5
            for li, u in zip(poly.loop_indices, us):
                c = o.data.vertices[o.data.loops[li].vertex_index].co
                uv.data[li].uv = ((u + (1.0 if wrap and u < 0.5 else 0.0)) * tu, c.z * tv)
        return o

    def gloss(dx, dy, z):
        """Second-skin sheen: a bright vertical highlight down the front of the leg on a darker knit."""
        f = max(0.0, -dy / max(1e-6, math.hypot(dx, dy)))
        return 0.62 + 0.38 * f ** 4

    def crease(a, z):
        """Pressed chino crease: a narrow ridge down the front and back of the leg."""
        return 1 + 0.07 * (math.exp(-((math.sin(a) + 1) / 0.06) ** 2) + 0.6 * math.exp(-((math.sin(a) - 1) / 0.06) ** 2))

    def saw(a, n):
        return abs(((n * a / math.pi) % 2) - 1) - 0.5

    LEGS = {
        # straight-leg denim: open hem wider than the ankle, breaking on the shoe (joggers taper into a cuff)
        "jeans": [(0.028, 0.061), (0.055, 0.059), (0.07, 0.058), (0.085, 0.057), (0.1, 0.056), (0.12, 0.055),
                  (0.14, 0.055), (0.165, 0.056), (0.2, 0.057), (0.25, 0.06), (0.31, 0.065)],
        # tailored shorts: just above the knee, a crisp turn-up, slightly open hem
        "shorts": [(0.19, 0.065), (0.22, 0.063), (0.27, 0.063), (0.31, 0.066)],
        "skirt": None,
        # joggers: soft knit, tapering hard into a tall elastic cuff, the leg blousing over it
        "joggers": [(0.085, 0.046), (0.095, 0.056), (0.11, 0.061), (0.14, 0.06), (0.2, 0.06), (0.31, 0.067)],
        "cargo": [(0.05, 0.059), (0.1, 0.062), (0.2, 0.064), (0.31, 0.069)],
        # bootcut denim (70s): fitted to the knee, then one straight cone kicking out over the shoe to the floor (flares
        # stay tight lower down and open in a curved bell)
        "bootcut": [(0.012, 0.085), (0.05, 0.074), (0.09, 0.063), (0.135, 0.051), (0.17, 0.049), (0.22, 0.054), (0.31, 0.063)],
        # skinny denim: narrowest leg, cropped above the ankle
        "skinny": [(0.082, 0.04), (0.11, 0.042), (0.15, 0.045), (0.2, 0.05), (0.31, 0.06)],
        # baggy: wide straight leg puddling over the shoes
        "baggy": [(0.012, 0.074), (0.021, 0.081), (0.031, 0.073), (0.042, 0.08), (0.053, 0.071), (0.065, 0.078), (0.077, 0.07), (0.09, 0.075), (0.105, 0.069), (0.2, 0.07), (0.31, 0.073)],
        # leggings: second skin, calf and knee shaped, straight into the shoe
        "leggings": [(0.05, 0.038), (0.08, 0.039), (0.11, 0.045), (0.14, 0.043), (0.18, 0.046), (0.24, 0.051), (0.31, 0.058)],
        "overalls": [(0.06, 0.06), (0.15, 0.061), (0.31, 0.067)],
        "pleated": None,
        "kilt": None,
        # capri: slim, ending mid-calf with a side slit
        "capri": [(0.118, 0.048), (0.15, 0.049), (0.2, 0.053), (0.31, 0.062)],
        # flares: tight to the knee, then a wide trumpet bell over the shoe
        "flares": [(0.012, 0.086), (0.035, 0.079), (0.07, 0.063), (0.11, 0.05), (0.15, 0.048), (0.2, 0.051), (0.31, 0.062)],
        # harem: ballooning leg, gathered into a long ruched ankle band
        "harem": [(0.075, 0.044), (0.09, 0.056), (0.12, 0.073), (0.17, 0.083), (0.24, 0.083), (0.31, 0.072)],
        # chinos: slim taper, ankle length, pressed crease (wave) and a neat turn-up
        "chinos": [(0.06, 0.05), (0.1, 0.052), (0.16, 0.054), (0.24, 0.058), (0.31, 0.064)],
        "bikeshorts": [(0.21, 0.052), (0.25, 0.054), (0.31, 0.059)],
        # boardshorts: long and loose to the knee
        "boardshorts": [(0.145, 0.074), (0.17, 0.075), (0.2, 0.076), (0.31, 0.078)],
        "cutoffs": [(0.205, 0.064), (0.25, 0.062), (0.31, 0.066)],
        # palazzo: very wide, soft flutes, sweeping the floor
        "palazzo": [(0.01, 0.094), (0.06, 0.088), (0.14, 0.079), (0.22, 0.071), (0.31, 0.066)],
    }
    for name, legs in LEGS.items():
        manifest["bottom"].append(name)
        pre = f"bottom_{name}"
        grp = empty(pre, (0, 0, 0), root)
        BM = FAB.get(name, BOTTOM)
        for bn, (sw, d, ww, hw, swa) in FITS.items():
            tg = f"{pre}_B{bn}"
            body = torso_prof(sw, d, ww, hw, t=0.007)
            hip = [(0.235, hw * 0.55, d * 0.55)] + [p for p in body if p[0] <= 0.3] + [prof_at(body, 0.322)]
            hp = lathe(f"{tg}_hip", hip, BM, grp, seg=24, caps=(True, False))
            if name == "jeans":
                denim_wash(hp, 0.0)
            elif BM is DENIM:
                denim_wash(hp, 0.0)
            elif BM is not BOTTOM:
                fab(hp, 0.0, gloss if name in ("leggings", "bikeshorts") else None)
            if name in ("skirt", "pleated", "kilt"):
                top = prof_at(torso_prof(sw, d, ww, hw, t=0.01), 0.325)
                if name == "skirt":
                    # skater skirt: short, a wide circle flare falling into soft round flutes, with a thick hem lip
                    bot, fl = 0.175, 0.1
                    wave = lambda a, z: 1 + 0.075 * (0.5 + 0.5 * math.cos(9 * a)) * max(0.0, (0.3 - z) / 0.125) ** 1.4
                    sk = [(bot + 0.007, hw + fl - 0.006, d + fl - 0.01), (bot, hw + fl, d + fl - 0.004), ((bot + 0.3) / 2, hw + fl * 0.48, d * 0.92 + fl * 0.46), (0.29, hw + 0.016, d * 0.92 + 0.016), top]
                    lathe(f"{tg}_skirt", sk, BOTTOM, grp, seg=54, wave=wave, caps=(False, False))
                    ring(f"{tg}_band", 1.0, 0.008, (0, 0, 0.312), BOTTOM, grp, n=24, scale=(hw + 0.013, d * 0.92 + 0.013))
                elif name == "pleated":
                    # pleated: knee length, a smooth hip yoke, then crisp knife pleats all round and a contrast hem stripe
                    bot = 0.15
                    wave = lambda a, z: 1 + 0.06 * saw(a, 16) * min(1.0, max(0.0, (0.27 - z) / 0.06))
                    sk = [(bot + 0.006, hw + 0.064, d + 0.056), (bot, hw + 0.07, d + 0.062), (0.21, hw + 0.045, d * 0.92 + 0.045), (0.27, hw + 0.017, d * 0.92 + 0.017), (0.3, hw + 0.012, d * 0.92 + 0.012), top]
                    lathe(f"{tg}_skirt", sk, BOTTOM, grp, seg=64, wave=wave, caps=(False, False))
                    st = [(z, *prof_at(sk[1:], z)[1:]) for z in (bot + 0.011, bot + 0.019)]
                    lathe(f"{tg}_stripe", [(z, rx * 1.008, ry * 1.008) for z, rx, ry in st], BOT2W, grp, seg=64, wave=wave, caps=(False, False))
                    ring(f"{tg}_band", 1.0, 0.009, (0, 0, 0.31), BOTTOM, grp, n=22, scale=(hw + 0.014, d * 0.92 + 0.014))
                else:
                    # kilt: tartan, knee length, a flat front apron with a fringed edge and pin, box pleats round the sides
                    # and back, leather straps at the hip
                    bot = 0.145
                    apron = lambda a: min(1.0, max(0.0, (math.sin(a) + 0.75) / 0.35))  # 0 on the front panel
                    wave = lambda a, z: 1 + 0.07 * saw(a, 14) * apron(a) * min(1.0, max(0.0, (0.28 - z) / 0.07))
                    sk = [(bot + 0.006, hw + 0.05, d + 0.044), (bot, hw + 0.056, d + 0.05), (0.21, hw + 0.036, d * 0.92 + 0.036), (0.27, hw + 0.016, d * 0.92 + 0.016), top]
                    ko = fab(lathe(f"{tg}_skirt", sk, TARTAN, grp, seg=56, wave=wave, caps=(False, False)), 0.0, lambda dx, dy, z: 0.95, tu=5, tv=1 / 0.19)
                    ring(f"{tg}_band", 1.0, 0.009, (0, 0, 0.31), TARTAN, grp, n=22, scale=(hw + 0.014, d * 0.92 + 0.014))
                    # apron edge on the wearer's right front: fringe along it, kilt pin near the hem
                    ea = -math.pi / 2 + 0.75
                    edge = [(prof_at(sk[1:], z)[1] * 1.01 * math.cos(ea), prof_at(sk[1:], z)[2] * 1.01 * math.sin(ea), z) for z in (bot + 0.002, 0.2, 0.26, 0.3)]
                    tube(f"{tg}_fringe", edge, 0.0045, BOT2W, grp, res=2)
                    px, py = prof_at(sk[1:], 0.19)[1:3]
                    ellip(f"{tg}_pin", (0.006, 0.004, 0.026), (px * 1.02 * math.cos(ea - 0.25), py * 1.02 * math.sin(ea - 0.25), 0.19), GOLD, grp, seg=8, rings=4, rot=(0, 0, ea))
                    for bz in (0.262, 0.292):
                        kwb = prof_at(sk, bz)[1]
                        rbox(f"{tg}_kstrap{int(bz * 1000)}", (0.012, 0.048, 0.012), (kwb + 0.002, -0.02, bz), BOT2I, grp, b=0.3, seg=0)
                        rbox(f"{tg}_kbuck{int(bz * 1000)}", (0.014, 0.014, 0.016), (kwb + 0.004, -0.036, bz), GOLD, grp, b=0.2, seg=0)
            if name == "overalls":
                bib = torso_prof(sw, d, ww, hw, t=0.028, z0=0.28, z1=0.5)
                # never inside the loosest top's shell (it widens over the hips toward the hem)
                bib = [(z, max(rx, tp[1] + 0.012), max(ry, tp[2] + 0.01)) for (z, rx, ry), tp in zip(bib, shell_prof(bn, 0.026, [p[0] for p in bib]))]
                denim_wash(lathe(f"{tg}_bib", bib, DENIM, grp, seg=24, caps=(False, False), drop=lambda c, sw=sw: c.z > 0.34 and (c.y > -0.02 or abs(c.x) > sw * 0.55)), 0.0)
                fy = prof_at(bib, 0.49)[2]
                for side in (-1, 1):
                    wear_ribbon(f"{tg}_strap{side}", [(side * sw * 0.42, -fy, 0.49), (side * sw * 0.56, -d * 0.62, 0.572), (side * sw * 0.56, d * 0.62, 0.572), (side * sw * 0.45, d + 0.03, 0.43), (side * sw * 0.3, d + 0.02, 0.34)], 0.022, 0.009, DENIM, grp, up=(1, 0, 0))
                    rbox(f"{tg}_buckle{side}", (0.026, 0.01, 0.02), (side * sw * 0.42, -fy - 0.005, 0.482), GOLD, grp, b=0.3, seg=1)
                    ellip(f"{tg}_sidebtn{side}", (0.004, 0.007, 0.007), (side * (prof_at(bib, 0.36)[1] + 0.002), 0, 0.36), GOLD, grp, seg=8, rings=4)
                rbox(f"{tg}_pocket", (0.075, 0.012, 0.052), (0, -prof_at(bib, 0.42)[2] - 0.003, 0.42), DENIM, grp, b=0.3, seg=1)
                tube(f"{tg}_pdiv", [(0, -prof_at(bib, 0.42)[2] - 0.009, 0.445), (0, -prof_at(bib, 0.42)[2] - 0.009, 0.396)], 0.0025, stitch, grp, res=1)
            if name in ("jeans", "chinos", "cutoffs", "bikeshorts", "joggers", "boardshorts", "shorts", "leggings"):
                bw, bd = prof_at(body, 0.32)[1:3]
                ring(f"{tg}_waistband", 1.0, 0.005 if name != "leggings" else 0.011, (0, 0, 0.316 if name != "leggings" else 0.31), BOTTOM if name == "jeans" else BM, grp, n=24, scale=(bw + 0.003, bd + 0.003))
            if name in ("joggers", "boardshorts"):
                # drawcord with aglets, long enough to hang below a top's hem
                for side in (-1, 1):
                    y0 = -prof_at(body, 0.316)[2] - 0.006
                    tube(f"{tg}_draw{side}", [(side * 0.01, y0, 0.316), (side * 0.016, y0 - 0.004, 0.27), (side * 0.022, y0 - 0.003, 0.225)], 0.0032, BOT2W, grp, res=2)
                    ellip(f"{tg}_aglet{side}", (0.004, 0.004, 0.009), (side * 0.022, y0 - 0.003, 0.22), BOT2W, grp, seg=6, rings=4)
            if name in ("jeans", "chinos", "cutoffs", "shorts"):
                # Keep belt loops & rivets snug against the waistband so they never poke through untucked tops
                yf = prof_at(body, 0.3)[2]
                if name == "jeans":  # J-shaped fly topstitch lying flat on the fabric (a thick tube read as a drawstring)
                    tube(f"{tg}_fly", [(0.013, -yf - 0.0008, 0.3), (0.013, -yf - 0.0008, 0.27), (0.008, -yf - 0.0008, 0.262), (0, -yf - 0.0008, 0.26)], 0.0014, stitch, grp, res=2)
                else:
                    tube(f"{tg}_fly", [(0.013, -yf - 0.0008, 0.3), (0.013, -yf - 0.0008, 0.27), (0.008, -yf - 0.0008, 0.262), (0, -yf - 0.0008, 0.26)], 0.0014, stitch if name == "cutoffs" else BOT2I, grp, res=2)
                ellip(f"{tg}_waistbutton", (0.006, 0.003, 0.006), (0, -prof_at(body, 0.316)[2] - 0.006, 0.316), GOLD if name in ("jeans", "cutoffs") else METAL, grp, seg=8, rings=4)
                for ang in (0.45, 1.05, 2.09, 2.69):
                    rbox(f"{tg}_loop{int(ang * 100)}", (0.007, 0.004, 0.028), ((bw + 0.005) * math.cos(ang), -(bd + 0.005) * math.sin(ang), 0.308), BOTTOM if name == "jeans" else BM, grp, b=0.25, seg=0)
                for side in (-1, 1):
                    py = prof_at(body, 0.285)[2]
                    if name in ("jeans", "cutoffs"):
                        ellip(f"{tg}_rivet{side}", (0.0035, 0.002, 0.0035), (side * 0.03, -py - 0.003, 0.313), GOLD, grp, seg=5, rings=3)
                    else:  # slant pocket welts
                        rbox(f"{tg}_welt{side}", (0.042, 0.004, 0.005), (side * 0.058, -py - 0.002, 0.29), BM, grp, b=0.35, seg=0, rot=(0, 0, -side * 0.5))
            if name == "harem":
                # dropped crotch: soft drape hanging low between the legs
                ellip(f"{tg}_drape", (0.05, d * 0.62, 0.05), (0, 0.004, 0.205), BOTTOM, grp, seg=16, rings=8)
                ring(f"{tg}_sash", 1.0, 0.012, (0, 0, 0.31), BOTTOM, grp, n=24, scale=(hw + 0.012, d * 0.92 + 0.012))
            if name == "cargo":
                bw, bd = prof_at(body, 0.32)[1:3]
                ring(f"{tg}_waistband", 1.0, 0.006, (0, 0, 0.316), RIP, grp, n=24, scale=(bw + 0.003, bd + 0.003))
        if legs is None:
            continue
        for side, piv in ((-1, hipL), (1, hipR)):
            s = "L" if side < 0 else "R"
            x = side * LEG_X
            fold, drop, cx = None, None, x
            if name == "jeans":
                # stacking ripples where the hem breaks on the shoe, skewed around the leg like real denim
                fold = lambda a, z: 1 + 0.032 * math.sin(150 * z + 1.6 * math.sin(a)) * math.exp(-((z - 0.06) / 0.028) ** 2)
            elif name == "overalls":
                fold = lambda a, z: 1 + 0.035 * math.sin(4 * a + 60 * z) * math.exp(-((z - 0.13) ** 2) / 0.001)
            elif name == "baggy":
                # heavy stacked folds piling on the shoe, plus a slack knee
                fold = lambda a, z: 1 + 0.04 * math.sin(2 * a + 70 * z) * max(0.0, (0.11 - z) / 0.1) + 0.035 * math.sin(3 * a + 40 * z) * math.exp(-((z - 0.18) / 0.03) ** 2)
                cx = x + side * 0.014
            elif name == "joggers":
                # blousing folds just above the cuff, soft knee
                fold = lambda a, z: 1 + 0.06 * math.sin(5 * a + 90 * z) * math.exp(-((z - 0.105) / 0.022) ** 2)
            elif name == "harem":
                fold = lambda a, z: 1 + 0.05 * math.sin(5 * a + 80 * z) * max(0.0, (0.2 - z) / 0.11)
            elif name == "chinos":
                fold = crease
            elif name == "palazzo":
                # soft vertical flutes widening to the hem; leg axis set out a little so the split still shows
                fold = lambda a, z: 1 + 0.13 * (0.5 + 0.5 * math.cos(8 * a + 0.4)) * max(0.0, (0.3 - z) / 0.29) ** 1.5
                cx = x + side * 0.016
            elif name == "flares":
                fold = lambda a, z: 1 + 0.035 * math.cos(6 * a) * max(0.0, (0.07 - z) / 0.058)
            elif name == "bootcut":
                # the wide hem breaking softly on the shoe
                fold = lambda a, z: 1 + 0.03 * math.cos(4 * a + 0.5) * max(0.0, (0.065 - z) / 0.052)
            elif name == "capri":
                # side slit at the hem
                drop = lambda c, side=side: c.x * side > 0.042 and abs(c.y) < 0.012 and c.z < 0.14
            elif name == "boardshorts":
                # V notch at the outer hem
                drop = lambda c, side=side: c.x * side > 0.06 and abs(c.y) < 0.02 and c.z < 0.17
            seg = 20 if name in ("jeans", "palazzo", "flares", "baggy", "chinos", "bootcut") else 18 if name in ("harem", "joggers", "boardshorts") else 16
            leg = lathe(f"{pre}_{s}", legs, BM, piv, seg=seg, M=T((cx, 0, 0)), wave=fold, caps=(False, False), drop=drop)
            if BM is DENIM:
                denim_wash(leg, x)
            elif BM is not BOTTOM:
                fab(leg, x, gloss if name in ("leggings", "bikeshorts") else None)
            end, r0 = legs[0]
            if name == "jeans":
                # crisp flat turn-up (not a rolled tube) with gold topstitch; the outseam stays plain (a contrast side
                # line is what makes trousers read as track pants)
                lathe(f"{pre}_cuff{s}", [(end - 0.001, r0 + 0.004), (end + 0.003, r0 + 0.0062), (end + 0.021, r0 + 0.0062), (end + 0.025, r0 + 0.0035)],
                      BOTTOM, piv, seg=20, M=T((x, 0, 0)), caps=(False, False))
                ring(f"{pre}_cuffst{s}", r0 + 0.0066, 0.0016, (x, 0, end + 0.017), stitch, piv, n=20)
            elif name in ("shorts", "chinos"):
                # tidy flat turn-up in the same fabric (shorts: deeper)
                h = 0.03 if name == "shorts" else 0.022
                fab(lathe(f"{pre}_cuff{s}", [(end - 0.001, r0 + 0.004), (end + 0.003, r0 + 0.0065), (end + h - 0.004, r0 + 0.0065), (end + h, r0 + 0.0035)],
                          CHINO, piv, seg=seg, M=T((x, 0, 0)), caps=(False, False), wave=crease if name == "chinos" else None), x)
            elif name == "overalls":
                # deep double roll-up
                for k, zz in enumerate((end + 0.008, end + 0.024)):
                    denim_wash(lathe(f"{pre}_roll{k}{s}", [(zz - 0.009, r0 + 0.003), (zz - 0.006, r0 + 0.009), (zz + 0.006, r0 + 0.009), (zz + 0.009, r0 + 0.003)], DENIM, piv, seg=16, M=T((x, 0, 0)), caps=(False, False)), x)
            elif name == "joggers":
                # tall ribbed elastic cuff, slightly bulged
                rib = lambda a, z: 1 + 0.025 * math.cos(9 * a)
                fab(lathe(f"{pre}_cuff{s}", [(0.056, 0.039), (0.059, 0.045), (0.072, 0.047), (0.084, 0.046), (0.09, 0.042)], KNIT, piv, seg=18, M=T((x, 0, 0)), wave=rib, caps=(False, False)), x)
            elif name == "cargo":
                # drawcord ankle, bellows pockets angled to the front with flap and two snaps, knee panel seam
                ring(f"{pre}_cuff{s}", r0 + 0.002, 0.008, (x, 0, end + 0.005), RIP, piv, n=16)
                th = 0.45
                nx, ny = side * math.cos(th), -math.sin(th)
                pr = prof_at([(z, r, r) for z, r in legs], 0.19)[1]
                rbox(f"{pre}_pocket{s}", (0.022, 0.084, 0.094), (x + nx * (pr + 0.006), ny * (pr + 0.006), 0.19), RIP, piv, b=0.28, rot=(0, 0, -side * th), taper=(0.85, 1.0))
                rbox(f"{pre}_flap{s}", (0.01, 0.09, 0.028), (x + nx * (pr + 0.019), ny * (pr + 0.019), 0.232), RIP, piv, b=0.4, rot=(0, 0, -side * th))
                for k in (-1, 1):
                    ellip(f"{pre}_snap{k}{s}", (0.004, 0.006, 0.006), (x + nx * (pr + 0.025) - ny * k * 0.026 * side, ny * (pr + 0.025) + nx * k * 0.026 * side, 0.226), METAL, piv, seg=8, rings=4)
                ring(f"{pre}_knee{s}", 0.0628, 0.0032, (x, 0, 0.13), RIP, piv, n=16)
            elif name == "bootcut":
                denim_wash(lathe(f"{pre}_hem{s}", [(end - 0.001, r0 + 0.002), (end + 0.003, r0 + 0.0045), (end + 0.011, r0 + 0.004), (end + 0.014, r0 + 0.0015)], DENIM, piv, seg=20, M=T((x, 0, 0)), caps=(False, False)), x)
            elif name == "skinny":
                # tiny rolled hem and ripped knees (frayed white threads across a washed knee)
                denim_wash(lathe(f"{pre}_roll{s}", [(end - 0.003, r0 + 0.002), (end + 0.001, r0 + 0.006), (end + 0.01, r0 + 0.006), (end + 0.013, r0 + 0.002)], DENIM, piv, seg=16, M=T((x, 0, 0)), caps=(False, False)), x)
                for k, zz in enumerate((0.13, 0.142, 0.154)):
                    rr = prof_at([(z, r, r) for z, r in legs], zz)[1] + 0.001
                    w = 0.022 - 0.004 * abs(k - 1)
                    tube(f"{pre}_rip{k}{s}", [(x - w, -math.sqrt(max(0.0, rr * rr - w * w)), zz), (x, -rr - 0.001, zz - 0.002), (x + w, -math.sqrt(max(0.0, rr * rr - w * w)), zz)], 0.0022, BOT2W, piv, res=2)
            elif name == "baggy":
                ring(f"{pre}_cuff{s}", r0 + 0.003, 0.006, (x, 0, end + 0.004), BOTTOM, piv, n=20)
            elif name == "leggings":
                # flat-locked seam spiralling down the inner front panel (darker), no hem
                pts = []
                for k in range(7):
                    zz = 0.3 - k * 0.04
                    rr = prof_at([(z, r, r) for z, r in legs], max(end, zz))[1] + 0.0012
                    a = -math.pi / 2 - side * (0.9 - 0.12 * k)
                    pts.append((x + rr * math.cos(a), rr * math.sin(a), max(end + 0.004, zz)))
                fab(tube(f"{pre}_seam{s}", pts, 0.0024, KNIT, piv, res=2), x)  # raised flatlock ridge in the knit (a contrast line read as a string)
            elif name == "capri":
                ellip(f"{pre}_btn{s}", (0.004, 0.006, 0.006), (x + side * (r0 + 0.002), -0.014, end + 0.03), METAL, piv, seg=8, rings=4)
            elif name == "harem":
                # long ruched ankle band
                ruche = lambda a, z: 1 + 0.06 * math.cos(9 * a + 200 * z)
                lathe(f"{pre}_cuff{s}", [(0.05, 0.039), (0.054, 0.043), (0.065, 0.044), (0.076, 0.045), (0.082, 0.04)], BOTTOM, piv, seg=18, M=T((x, 0, 0)), wave=ruche, caps=(False, False))
            elif name == "bikeshorts":
                # wide contrast side panel, thin gripper hem in the knit
                wear_ribbon(f"{pre}_stripe{s}", [(x + side * (r + 0.0015), 0, max(z, end + 0.006)) for z, r in reversed(legs)], 0.022, 0.003, BOT2W, piv, up=(side, 0, 0))
                ring(f"{pre}_cuff{s}", r0 + 0.001, 0.0045, (x, 0, end + 0.004), KNIT, piv, n=16)
            elif name == "boardshorts":
                # bold curved contrast panel sweeping from the hip to the front of the hem
                pan = []
                for k in range(6):
                    zz = 0.31 - k * (0.31 - end - 0.006) / 5
                    rr = prof_at([(z, r, r) for z, r in legs], zz)[1] + 0.0025
                    a = (0 if side > 0 else math.pi) - side * 0.75 * k / 5
                    pan.append((x + rr * math.cos(a), rr * math.sin(a), zz))
                wear_ribbon(f"{pre}_panel{s}", pan, 0.03, 0.004, BOT2W, piv, up=(side, 0, 0))
            elif name == "cutoffs":
                # white frayed fringe at the raw hem, and pocket bags peeking out below it at the front
                lathe(f"{pre}_fray{s}", [(end - 0.012, r0 + 0.004), (end + 0.004, r0 + 0.001)], BOT2W, piv, seg=32, M=T((x, 0, 0)), wave=lambda a, z: 1 + 0.09 * abs(math.sin(16 * a)) * (1 if z < end else 0.2), caps=(False, False))
                ellip(f"{pre}_pbag{s}", (0.018, 0.006, 0.014), (x + side * 0.024, -(r0 - 0.002), end - 0.006), BOT2W, piv, seg=10, rings=5, rot=(0, 0, side * 0.4))
    # every mesh of a vertex-shaded fabric needs COLOR_0 (consolidate joins per material; a mesh without it would turn black)
    for o in bpy.data.objects:
        if o.type == "MESH" and o.name.startswith("bottom_") and o.data.materials and o.data.materials[0].name in VC_FILL and "Color" not in o.data.color_attributes:
            k = VC_FILL[o.data.materials[0].name]
            attr = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
            for i in range(len(o.data.vertices)):
                attr.data[i].color = (k, k, k, 1.0)

    # --- shoes (on leg pivots): smooth lofted soles and uppers with toe spring and baked vertex shading (COLOR_0
    # multiplies the user colour); `shoe` main colour, `shoe2` sole/laces/accent. Each option has its own toe shape,
    # sole profile and height so the pairs differ in silhouette, not only in trims.
    FY = -0.02  # foot centre (front = -Y)

    def foot(W, L, n=24, point=0.0, heel=0.84):
        """Foot outline: wide rounded toe, narrower heel; `point` narrows the toe (loafers)."""
        pts = []
        for k in range(n):
            a = 2 * math.pi * k / n
            c, s_ = math.cos(a), math.sin(a)
            w = heel if s_ > 0 else 1.0 - point * s_ * s_
            pts.append((W / 2 * sgnpow(c, 0.75) * w, L / 2 * sgnpow(s_, 0.85)))
        return pts

    def front(y, L):
        """0 at mid-foot … 1 at the toe tip."""
        return max(0.0, min(1.0, (FY - y) / (L / 2)))

    def shape(o, x, L, spring=0.0, arch=0.0, lug=0.0, lug_h=0.0, fuzz=0.0):
        """Toe spring (rocker), an arch gap under the mid-foot, lug teeth round the tread, fuzzy bumps."""
        for v in o.data.vertices:
            c = v.co
            f = max(0.0, (front(c.y, L) - 0.25) / 0.75)
            dz = spring * f * f
            if arch and c.z < 0.012:
                m = math.exp(-(((c.y - FY - 0.022) / 0.03) ** 2))
                dz += arch * m * (1 - c.z / 0.012)
            if lug and c.z < lug_h:
                a = math.atan2(c.y - FY, c.x - x)
                k = 1 + lug * (0.5 + 0.5 * math.cos(14 * a)) * (1 - c.z / lug_h)
                c.x, c.y = x + (c.x - x) * k, FY + (c.y - FY) * k
            if fuzz:
                a = math.atan2(c.y - FY, c.x - x)
                k = 1 + fuzz * math.sin(9 * a) * math.sin(c.z * 260)
                c.x, c.y = x + (c.x - x) * k, FY + (c.y - FY) * k
            c.z += dz
        return o

    def shade(o, L, z0, z1, lo=0.66, toe=0.0, band=None):
        """Baked soft shading 0.4–1.0: darker low, lighter high and on the toe; band=(z, width, depth) darkens a line."""
        attr = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")  # linear, as glTF COLOR_0 is
        for v in o.data.vertices:
            c = v.co
            t = max(0.0, min(1.0, (c.z - z0) / max(1e-6, z1 - z0)))
            k = lo + (1 - lo) * t * t * (3 - 2 * t) + toe * front(c.y, L) ** 2
            if band:
                k -= band[2] * math.exp(-(((c.z - band[0]) / band[1]) ** 2))
            k = max(0.4, min(1.0, k))
            attr.data[v.index].color = (k, k, k, 1.0)
        return o

    def sole(name, x, W, L, h, material, piv, n=24, point=0.0, spring=0.0, flare=1.0, band=None, **kw):
        mid = [(h * 0.55, 0.985 * (1 + flare) / 2)] if flare != 1.0 else []
        o = loft(name, foot(W, L, n, point), [(0, 0.93 * flare), (0.004, flare)] + mid + [(h - 0.003, 0.985), (h, 0.93)],
                 material, piv, M=T((x, FY, 0)))
        shape(o, x, L, spring, **kw)
        return shade(o, L, 0.0, h, lo=0.6, band=band)

    def upper(name, x, W, L, z0, hgt, material, piv, n=24, point=0.0, back=0.028, puff=1.0, spring=0.0, toe=0.12, fuzz=0.0):
        o = loft(name, foot(W, L, n, point), [(z0, 1.0), (z0 + hgt * 0.3, 1.0 * puff), (z0 + hgt * 0.58, 0.95 * puff, 0, 0.004),
                                              (z0 + hgt * 0.82, 0.8 * puff, 0, 0.014), (z0 + hgt, 0.5, 0, back)],
                 material, piv, M=T((x, FY, 0)), caps=(False, True))
        shape(o, x, L, spring, fuzz=fuzz)
        return shade(o, L, z0, z0 + hgt, lo=0.68, toe=toe)

    def shaft(name, x, z0, z1, r0, r1, material, piv, seg=16, y=0.004):
        o = lathe(name, [(z0, r0, r0 * 1.12), (z0 + (z1 - z0) * 0.5, (r0 + r1) / 2), (z1, r1)], material, piv, seg=seg, M=T((x, y, 0)), caps=(False, False))
        return shade(o, 0.15, z0, z1, lo=0.72)

    def heel(name, x, W, L, z0, hgt, material, piv):
        """Heel counter: closes the back of the upper so no foot or ankle shows through behind the heel."""
        ellip(name, (W * 0.4, 0.034, hgt * 0.8), (x, FY + L * 0.34, z0 + hgt * 0.62), material, piv, seg=8 if W < 0.08 else 10, rings=5)

    def strap(name, pts, width, thick, material, piv, up=(0, 0, 1), taper=None):
        """Flat strap, smooth along its length with crisp edges (wear_ribbon is flat-shaded)."""
        o = wear_ribbon(name, pts, width, thick, material, piv, up=up, taper=taper)
        for p in o.data.polygons:
            p.use_smooth = True
        o.data.set_sharp_from_angle(angle=math.radians(50))
        return o

    def arc(x, y, z, rx, rz, n=7, a0=0.0, a1=math.pi):
        """Points on a half-ellipse over the instep (across X, up Z) at depth y."""
        return [(x - rx * math.cos(a0 + (a1 - a0) * k / (n - 1)), y, z + rz * math.sin(a0 + (a1 - a0) * k / (n - 1))) for k in range(n)]

    def laces(name, x, y0, z0, n, dy, dz, material, piv, w=0.017):
        for k in range(n):
            y, z = y0 + k * dy, z0 + k * dz
            tube(f"{name}{k}", [(x - w, y, z - 0.003), (x, y - 0.003, z + 0.002), (x + w, y, z - 0.003)], 0.0035, material, piv, res=2)

    shoes = ["sneakers", "boots", "sandals", "hightops", "loafers", "clogs", "slippers"]
    for name in shoes:
        manifest["shoes"].append(name)
        pre = f"shoes_{name}"
        grp = empty(pre, (0, 0, 0), root)
        for side, piv in ((-1, hipL), (1, hipR)):
            s = "L" if side < 0 else "R"
            x = side * LEG_X
            if name == "sneakers":
                # chunky runner: thick flared midsole with a dark outsole line, toe spring, side swoosh, pull tab
                L = 0.164
                sole(f"{pre}_sole{s}", x, 0.086, L, 0.028, SHOE2, piv, n=20, spring=0.012, flare=1.04, band=(0.006, 0.003, 0.3))
                upper(f"{pre}_upper{s}", x, 0.074, 0.15, 0.024, 0.05, SHOE, piv, n=20, spring=0.012)
                ellip(f"{pre}_bumper{s}", (0.031, 0.02, 0.012), (x, -0.083, 0.036), SHOE2, piv, seg=12, rings=6, keep=lambda c: c.z > -0.25)
                rbox(f"{pre}_tongue{s}", (0.03, 0.012, 0.03), (x, -0.016, 0.08), SHOE, piv, b=0.4, seg=1, rot=(-0.45, 0, 0))
                laces(f"{pre}_lace{s}", x, -0.058, 0.066, 3, 0.012, 0.005, SHOE2, piv)
                heel(f"{pre}_heel{s}", x, 0.074, 0.15, 0.024, 0.05, SHOE, piv)
                strap(f"{pre}_swoosh{s}", [(x + side * 0.036, 0.04, 0.05), (x + side * 0.0395, 0.012, 0.037), (x + side * 0.039, -0.02, 0.036), (x + side * 0.036, -0.05, 0.046)],
                      0.012, 0.004, SHOE2, piv, up=(side, 0, 0), taper=[0.3, 1.0, 0.9, 0.4])
                ring(f"{pre}_collar{s}", 0.037, 0.008, (x, 0.008, 0.077), SHOE, piv, n=12, scale=(1.0, 1.15))
            elif name == "boots":
                # work boot: deep lugged dark sole, tall rounded toe, ankle shaft with a padded collar, speed hooks, pull loop
                L = 0.168
                sole(f"{pre}_sole{s}", x, 0.09, L, 0.036, SHOE2, piv, n=28, spring=0.006, lug=0.06, lug_h=0.016, band=(0.016, 0.004, 0.25))
                upper(f"{pre}_upper{s}", x, 0.08, 0.156, 0.032, 0.054, SHOE, piv, puff=1.03, spring=0.006, toe=0.16)
                shaft(f"{pre}_shaft{s}", x, 0.056, 0.124, 0.044, 0.046, SHOE, piv, seg=14)
                ring(f"{pre}_collar{s}", 0.047, 0.009, (x, 0.004, 0.124), SHOE2, piv, n=16)
                laces(f"{pre}_lace{s}", x, -0.05, 0.07, 2, 0.013, 0.01, SHOE2, piv, w=0.016)
                for k, kz in enumerate((0.106,)):
                    for e in (-1, 1):
                        ellip(f"{pre}_hook{s}{k}{e}", (0.0045,) * 3, (x + e * 0.017, -0.036, kz), METAL, piv, seg=6, rings=4)
                strap(f"{pre}_loop{s}", [(x - 0.008, 0.046, 0.112), (x, 0.052, 0.14), (x + 0.008, 0.046, 0.112)], 0.01, 0.004, SHOE2, piv, up=(0, 1, 0))
            elif name == "sandals":
                # open sandal: footbed, bare foot with toes, crossed instep straps + ankle strap with a buckle
                L = 0.156
                sole(f"{pre}_sole{s}", x, 0.08, L, 0.02, SHOE, piv, spring=0.004)
                # abstract bare foot: one flat smooth shape with a shoe-sole outline (narrow heel, wide ball, toe end
                # angled so the big-toe side reaches furthest) and no separate toes
                blob(f"{pre}_foot{s}", [((x, FY + 0.008, 0.029), (0.026, 0.044, 0.0145)), ((x - side * 0.002, -0.048, 0.028), (0.03, 0.022, 0.0125)),
                                        ((x - side * 0.008, -0.064, 0.0272), (0.021, 0.0135, 0.0108))], SKIN, piv, res=0.0025, tris=360)
                for k, (y, rx, rz) in enumerate(((-0.054, 0.028, 0.026), (-0.024, 0.033, 0.03))):  # hug the foot
                    strap(f"{pre}_x{s}{k}", arc(x, y, 0.022, rx, rz, n=11), 0.016, 0.005, SHOE2, piv, up=(0, 0, 1))
                o = lathe(f"{pre}_ankle{s}", [(0.046, 0.0355), (0.048, 0.0375), (0.056, 0.0375), (0.058, 0.0355)], SHOE2, piv, seg=14,
                          M=T((x, 0.004, 0)), caps=(False, False))
                ellip(f"{pre}_heelc{s}", (0.03, 0.012, 0.014), (x, 0.044, 0.03), SHOE2, piv, seg=10, rings=5, keep=lambda c: c.y > -0.3)
                rbox(f"{pre}_buck{s}", (0.006, 0.014, 0.014), (x + side * 0.038, 0.004, 0.052), METAL, piv, b=0.3, seg=0)
            elif name == "hightops":
                # canvas basketball high-top: flat sole with a dark stripe, big rubber toe cap, tall laced shaft, ankle patch
                L = 0.16
                sole(f"{pre}_sole{s}", x, 0.084, L, 0.026, SHOE2, piv, n=20, band=(0.016, 0.0025, 0.4))
                upper(f"{pre}_upper{s}", x, 0.075, 0.15, 0.024, 0.046, SHOE, piv, n=20, back=0.024, toe=0.08)
                shaft(f"{pre}_shaft{s}", x, 0.042, 0.128, 0.046, 0.045, SHOE, piv, seg=14)
                ring(f"{pre}_collar{s}", 0.046, 0.007, (x, 0.004, 0.128), SHOE2, piv, n=14)
                ellip(f"{pre}_cap{s}", (0.036, 0.034, 0.02), (x, -0.08, 0.03), SHOE2, piv, seg=14, rings=7, keep=lambda c: c.z > -0.2 and c.y < 0.35)
                laces(f"{pre}_lace{s}", x, -0.052, 0.054, 3, 0.012, 0.009, SHOE2, piv)
                laces(f"{pre}_slace{s}", x, -0.04, 0.09, 2, 0.0, 0.018, SHOE2, piv, w=0.02)
                ellip(f"{pre}_patch{s}", (0.004, 0.013, 0.013), (x + side * 0.046, 0.004, 0.096), SHOE2, piv, seg=8, rings=4)
            elif name == "loafers":
                # penny loafer: long slim pointed-round toe, thin sole + stacked heel, moc-toe seam, penny strap with slot
                L = 0.164
                sole(f"{pre}_sole{s}", x, 0.074, L, 0.011, SHOE2, piv, point=0.16, spring=0.008)
                rbox(f"{pre}_heelblk{s}", (0.052, 0.04, 0.02), (x, 0.038, 0.01), SHOE2, piv, b=0.25, seg=1)
                upper(f"{pre}_upper{s}", x, 0.068, 0.156, 0.01, 0.036, SHOE, piv, point=0.16, back=0.02, spring=0.008, toe=0.18)
                tube(f"{pre}_moc{s}", [(x - 0.024, -0.04, 0.036), (x - 0.02, -0.07, 0.036), (x, -0.086, 0.035), (x + 0.02, -0.07, 0.036), (x + 0.024, -0.04, 0.036)],
                     0.0028, SHOE2, piv, res=3)
                strap(f"{pre}_strap{s}", arc(x, -0.038, 0.026, 0.031, 0.02, n=7), 0.014, 0.004, SHOE2, piv, up=(0, 0, 1))
                ellip(f"{pre}_slot{s}", (0.009, 0.003, 0.0035), (x, -0.0405, 0.046), INK, piv, seg=6, rings=3)
                ring(f"{pre}_collar{s}", 0.035, 0.005, (x, 0.012, 0.045), SHOE, piv, n=12, scale=(1.0, 1.2))
                heel(f"{pre}_heel{s}", x, 0.068, 0.156, 0.01, 0.036, SHOE, piv)
            elif name == "clogs":
                # rubber clog: tall platform sole with an arch gap, bulbous round toe, vent holes, swivel heel strap
                L = 0.166
                sole(f"{pre}_sole{s}", x, 0.094, L, 0.036, SHOE2, piv, spring=0.014, arch=0.01, band=(0.03, 0.003, 0.2))
                upper(f"{pre}_upper{s}", x, 0.09, 0.158, 0.032, 0.058, SHOE, piv, puff=1.07, spring=0.014, back=0.034, toe=0.2)
                heel(f"{pre}_heel{s}", x, 0.086, 0.154, 0.032, 0.05, SHOE, piv)
                for k, (dx, dy) in enumerate(((-0.022, -0.06), (0.0, -0.068), (0.022, -0.06), (-0.012, -0.044), (0.012, -0.044))):
                    ellip(f"{pre}_hole{s}{k}", (0.0068, 0.0068, 0.003), (x + dx, dy, 0.08 + 0.12 * (dy + 0.06)), INK, piv, seg=6, rings=3, rot=(-0.5, 0, 0))
                # swivel strap round the heel: the back half of a band, tilted down at the back
                lathe(f"{pre}_strap{s}", [(-0.007, 0.046), (-0.005, 0.048), (0.005, 0.048), (0.007, 0.046)], SHOE2, piv, seg=16,
                      M=T((x, -0.004, 0.058)) @ R((-0.3, 0, 0)), drop=lambda c: c.y < -0.001, caps=(False, False))
                for rs in (-1, 1):
                    ellip(f"{pre}_riv{s}{rs}", (0.004, 0.007, 0.007), (x + rs * 0.047, -0.004, 0.06), METAL, piv, seg=6, rings=4)
            elif name == "slippers":
                # bunny slipper: plush fuzzy dome, thin soft sole, tall pink-lined ears, face, fluffy open collar
                L = 0.17
                sole(f"{pre}_sole{s}", x, 0.096, L, 0.012, SHOE2, piv, n=20)
                upper(f"{pre}_upper{s}", x, 0.094, 0.164, 0.01, 0.066, SHOE, piv, n=20, puff=1.08, back=0.03, fuzz=0.025, toe=0.1)
                for e in (-1, 1):
                    # ears rise from the front of the dome and lean back, staying in front of any long pant leg
                    ellip(f"{pre}_ear{s}{e}", (0.013, 0.007, 0.034), (x + e * 0.02, -0.084, 0.07), SHOE, piv, seg=10, rings=6, rot=(-0.45, e * 0.35, 0))
                    ellip(f"{pre}_epink{s}{e}", (0.008, 0.004, 0.023), (x + e * 0.0202, -0.0895, 0.069), TONGUE, piv, seg=6, rings=4, rot=(-0.45, e * 0.35, 0))
                    ellip(f"{pre}_eye{s}{e}", (0.0055, 0.004, 0.0065), (x + e * 0.016, -0.088, 0.058), INK, piv, seg=6, rings=4)
                ellip(f"{pre}_nose{s}", (0.008, 0.005, 0.006), (x, -0.098, 0.046), TONGUE, piv, seg=6, rings=4)
                o = lathe(f"{pre}_collar{s}", [(0.062, 0.036, 0.044), (0.07, 0.046, 0.054), (0.08, 0.04, 0.048)], SHOE2, piv, seg=18, M=T((x, 0.008, 0)),
                          wave=lambda a, z: 1 + 0.06 * math.sin(9 * a) * (1 if z > 0.065 and z < 0.075 else 0.3), caps=(False, False))
                shade(o, L, 0.062, 0.072, lo=0.75)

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

    def hat_shade(grp, k_fn=None):
        """Baked soft shading as COLOR_0 on every mesh of a hat (0.4-1.0; the app multiplies it by the hat colour):
        darker toward the head and on down-facing sides, times an optional per-option pattern k_fn(name, co).
        Every mesh of the hat gets the attribute, so meshes joined per material never mix painted and unpainted."""
        for o in grp.children:
            if o.type != "MESH":
                continue
            attr = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")  # linear, as glTF COLOR_0 is
            for v in o.data.vertices:
                c = v.co  # mesh data is in head space (from_bm cancels the parent offset)
                up = min(1.0, max(0.0, (c.z - hz - 0.02) / 0.24)) ** 0.7
                k = (0.76 + 0.24 * up) * (0.86 + 0.14 * (0.5 + 0.5 * v.normal.z))
                if k_fn:
                    k *= k_fn(o.name, c)
                k = min(1.0, max(0.4, k))
                attr.data[v.index].color = (k, k, k, 1.0)

    def knit(n, amp=0.16, cy=0.012):
        """Vertical knit ribs: alternating light/dark columns (lathes use 2*n segments so each rib is one vertex)."""
        return lambda nm, c: 1 - amp * (0.5 + 0.5 * math.cos(n * math.atan2(c.y - cy, c.x)))

    def smooth_obj(o):
        for p in o.data.polygons:
            p.use_smooth = True
        return o

    hats = ["none", "cap", "beanie", "bucket", "tuque", "crown", "backCap", "cowboy", "topHat", "party", "chef", "viking",
            "pirate", "hardHat", "propeller", "catEars", "sombrero", "wizard", "beret", "headband"]
    for name in hats:
        manifest["hat"].append(name)
        pre = f"hat_{name}"
        grp = empty(pre, (0, 0, 0), head)
        pattern = None
        if name == "cap":
            wear_cap(pre, grp)
            # six crown panels in two soft tones
            pattern = lambda nm, c: 0.93 if nm.endswith("_dome") and int((math.atan2(c.y - 0.01, c.x) + math.pi) / (math.pi / 3)) % 2 else 1.0
        elif name == "backCap":
            wear_cap(pre, grp, back=True)
            pattern = lambda nm, c: 0.93 if nm.endswith("_dome") and int((math.atan2(c.y - 0.01, c.x) + math.pi) / (math.pi / 3)) % 2 else 1.0
        elif name == "beanie":
            # Snug short knit cap: real ribs (one rib per 2 segments), tall folded cuff, small leather patch at the front; no pompom
            lathe(f"{pre}_dome", [(0.04, 0.24, 0.23), (0.13, 0.23, 0.22), (0.205, 0.188, 0.178), (0.252, 0.105, 0.1), (0.27, 0.0)], HAT, grp, seg=48,
                  M=T((0, 0.014, hz)) @ R((-0.08, 0, 0)), wave=lambda a, z: 1 + 0.012 * math.cos(24 * a), caps=(False, False))
            lathe(f"{pre}_cuff", [(hz - 0.004, 0.244, 0.234), (hz + 0.01, 0.256, 0.246), (hz + 0.07, 0.258, 0.248), (hz + 0.084, 0.244, 0.234)], HAT, grp, seg=48,
                  M=T((0, 0.012, 0)), wave=lambda a, z: 1 + 0.016 * math.cos(24 * a), caps=(True, False))
            rbox(f"{pre}_patch", (0.056, 0.012, 0.034), (0, 0.012 - 0.252, hz + 0.042), HAT2I, grp, b=0.35, seg=1)
            pattern = knit(24)
        elif name == "bucket":
            # Soft bucket: sloped crown, floppy turned-down brim with a stitch line, band
            lathe(f"{pre}_crown", [(hz + 0.04, 0.224, 0.214), (hz + 0.155, 0.205, 0.195), (hz + 0.228, 0.176, 0.168), (hz + 0.242, 0.155, 0.148), (hz + 0.245, 0.0)], HAT, grp, seg=36, M=T((0, 0.01, 0)), caps=(False, False))
            disc(f"{pre}_brim", 0.218, 0.345, hz + 0.045, HAT, grp, lift=lambda a, r: -0.62 * (r - 0.218) - 0.012 * math.sin(a) + 0.012 * math.sin(3 * a + 0.6) * (r - 0.218) / 0.127, seg=40, rings=4, thick=0.01)
            lathe(f"{pre}_band", [(hz + 0.048, 0.228, 0.218), (hz + 0.082, 0.224, 0.214)], HAT2I, grp, seg=36, M=T((0, 0.01, 0)), caps=(False, False))
            pattern = lambda nm, c: 0.8 if nm.endswith("_brim") and abs(math.hypot(c.x, c.y - 0.01) - 0.282) < 0.012 else (0.86 if nm.endswith("_crown") and c.z > hz + 0.236 else 1.0)
        elif name == "tuque":
            # Drooping winter stocking cap with real ribs + plush rolled cuff + tip pompom
            spine = [(0, 0.012, hz + 0.055), (0, 0.03, hz + 0.15), (0, 0.075, hz + 0.245), (0, 0.145, hz + 0.315), (0, 0.225, hz + 0.335)]
            rads = [(0.236, 0.226), (0.202, 0.194), (0.142, 0.138), (0.075, 0.075), (0.0, 0.0)]
            wear_curved_lathe(f"{pre}_cone", spine, rads, HAT, grp, seg=40, wave=lambda a, u: 1 + 0.015 * math.cos(20 * a))
            lathe(f"{pre}_rim", [(hz + 0.024, 0.238, 0.228), (hz + 0.045, 0.258, 0.248), (hz + 0.086, 0.258, 0.248), (hz + 0.105, 0.234, 0.224)], HAT2W, grp, seg=40, M=T((0, 0.012, 0)), wave=lambda a, z: 1 + 0.016 * math.cos(20 * a), caps=(True, False))
            wear_pompom(f"{pre}_pompom", (0, 0.232, hz + 0.335), 0.058, HAT2W, grp)
            rib = knit(20)
            pattern = lambda nm, c: rib(nm, c) if nm.endswith("_rim") or (nm.endswith("_cone") and c.z < hz + 0.2) else 1.0
        elif name == "crown":
            # Royal circlet: one flared gold band whose top rises into five sharp points (orbs on the tips), velvet cushion, gems
            bm = bmesh.new()
            seg_c, rows_c = 40, 2
            grid_c = []
            for j in range(rows_c + 1):
                row = []
                for i in range(seg_c):
                    a = 2 * math.pi * i / seg_c
                    u = ((a + math.pi / 2) * 5 / (2 * math.pi)) % 1.0
                    top = 0.04 + 0.085 * abs(1 - 2 * u) ** 1.6
                    f = j / rows_c
                    rr = 0.166 + 0.026 * f
                    row.append(bm.verts.new((rr * math.cos(a), 0.01 + rr * 0.965 * math.sin(a), hz + 0.142 + top * f)))
                grid_c.append(row)
            for j in range(rows_c):
                for i in range(seg_c):
                    k = (i + 1) % seg_c
                    bm.faces.new((grid_c[j][i], grid_c[j][k], grid_c[j + 1][k], grid_c[j + 1][i]))
            bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=0.012)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
            from_bm(f"{pre}_band", bm, GOLD, grp)
            ellip(f"{pre}_cushion", (0.16, 0.154, 0.075), (0, 0.01, hz + 0.178), HAT, grp, seg=18, rings=8, keep=lambda c: c.z > -0.1)
            ellip(f"{pre}_top", (0.02, 0.02, 0.02), (0, 0.01, hz + 0.262), GOLD, grp, seg=8, rings=5)
            for j in range(5):
                a = -math.pi / 2 + j / 5 * 2 * math.pi
                rr = 0.198
                ellip(f"{pre}_orb{j}", (0.016, 0.016, 0.016), (rr * math.cos(a), 0.01 + rr * 0.965 * math.sin(a), hz + 0.142 + 0.125 + 0.012), GOLD, grp, seg=8, rings=5)
                ga = a + math.pi / 5
                gr = 0.183
                ellip(f"{pre}_gem{j}", (0.017, 0.008, 0.017), (gr * math.cos(ga), 0.01 + gr * 0.965 * math.sin(ga), hz + 0.168), HAT2A, grp, seg=6, rings=4, rot=(0, 0, ga + math.pi / 2))
            pattern = lambda nm, c: 1.0 if not nm.endswith("_band") else 0.82 + 0.18 * min(1.0, (c.z - hz - 0.142) / 0.06)
        elif name == "cowboy":
            # Cattleman pinch crown (center valley + twin front side dents), curled rolled brim, braided band + buckle
            def cowboy_wave(a, z):
                dz = max(0.0, (z - hz - 0.15) / 0.1)
                center_crease = 0.11 * (math.sin(a) ** 2) * dz
                side_pinch = 0.1 * max(0.0, -math.sin(a)) * (abs(math.cos(a)) ** 2) * dz
                return 1 - center_crease - side_pinch
            lathe(f"{pre}_crown", [(hz + 0.04, 0.222, 0.212), (hz + 0.14, 0.208, 0.198), (hz + 0.215, 0.185, 0.175), (hz + 0.245, 0.14, 0.132), (hz + 0.25, 0.0)], HAT, grp, seg=32, M=T((0, 0.01, 0)), caps=(False, False), wave=cowboy_wave)
            disc(f"{pre}_brim", 0.214, 0.38, hz + 0.052, HAT, grp, lift=lambda a, r: 0.9 * (r - 0.214) ** 1.7 * (0.35 + 1.55 * math.cos(a) ** 2) - 0.03 * max(0.0, -math.sin(a)) * (r - 0.214) / 0.16, seg=36, rings=3, thick=0.01)
            ring(f"{pre}_band", 1.0, 0.012, (0, 0.01, hz + 0.068), HAT2I, grp, n=28, scale=(0.222, 0.212))
            rbox(f"{pre}_buckle", (0.036, 0.012, 0.026), (0, -0.205, hz + 0.068), GOLD, grp, b=0.3, seg=1)
            pattern = lambda nm, c: 0.84 if nm.endswith("_crown") and c.z > hz + 0.2 and abs(c.x) < 0.04 else 1.0
        elif name == "topHat":
            # Bell-flared stovepipe + curled brim + wide ribbon band with neat side bow
            disc(f"{pre}_brim", 0.198, 0.305, hz + 0.075, HAT, grp, lift=lambda a, r: 0.7 * (r - 0.198) ** 1.8 * (0.5 + 1.3 * math.cos(a) ** 2), seg=40, rings=3, thick=0.01)
            lathe(f"{pre}_tube", [(hz + 0.055, 0.2, 0.192), (hz + 0.18, 0.18, 0.173), (hz + 0.34, 0.208, 0.198), (hz + 0.365, 0.205, 0.195), (hz + 0.362, 0.0)], HAT, grp, seg=36, M=T((0, 0.01, 0)), caps=(False, False))
            lathe(f"{pre}_band", [(hz + 0.082, 0.198, 0.19), (hz + 0.14, 0.19, 0.182)], HAT2A, grp, seg=36, M=T((0, 0.01, 0)), wave=lambda a, z: 1.025, caps=(False, False))
            rbox(f"{pre}_bow", (0.014, 0.05, 0.032), (-0.195, -0.02, hz + 0.11), HAT2A, grp, b=0.35, seg=1, rot=(0, 0, -0.2))
            pattern = lambda nm, c: 0.88 if nm.endswith("_tube") and c.z > hz + 0.355 else 1.0
        elif name == "party":
            # Tilted striped cone (spiral stripes baked in), ruffled frill rim, pompom, chin elastic
            tilt = T((0.025, 0.005, hz + 0.125)) @ R((0, 0.18, 0))
            lathe(f"{pre}_cone", [(0, 0.135), (0.05, 0.11), (0.1, 0.085), (0.15, 0.06), (0.2, 0.036), (0.25, 0.013), (0.285, 0.0)], HAT, grp, seg=32, M=tilt, caps=(True, False))
            ring(f"{pre}_frill", 0.136, 0.018, (0, 0, 0.008), HAT2W, grp, n=24, minor=5)
            bpy.data.objects[f"{pre}_frill"].data.transform(tilt)
            wear_pompom(f"{pre}_pompom", tilt @ Vector((0, 0, 0.292)), 0.042, HAT2A, grp)
            tube(f"{pre}_elastic", [(-0.085, 0.0, hz + 0.14), (-0.2, -0.04, hz - 0.03), (-0.1, -0.13, hz - 0.18), (0.0, -0.15, hz - 0.2), (0.1, -0.13, hz - 0.18), (0.2, -0.04, hz - 0.03), (0.135, 0.0, hz + 0.13)], 0.0028, HAT2I, grp, res=2)
            inv = tilt.inverted()

            def party_stripes(nm, c):
                if not nm.endswith("_cone"):
                    return 1.0
                p = inv @ Vector(c)
                s = math.sin(3 * math.atan2(p.y, p.x) + 2 * math.pi * p.z / 0.12)
                return 0.6 + 0.4 * (0.5 + 0.5 * math.tanh(3 * s))
            pattern = party_stripes
        elif name == "chef":
            # Tall toque: plain band, sharp vertical pleats, a puffed mushroom top overhanging the pleats
            lathe(f"{pre}_band", [(hz + 0.03, 0.222, 0.212), (hz + 0.112, 0.226, 0.216)], HAT, grp, seg=32, M=T((0, 0.01, 0)), caps=(False, False))
            lathe(f"{pre}_pleats", [(hz + 0.108, 0.226, 0.216), (hz + 0.2, 0.236, 0.226), (hz + 0.29, 0.25, 0.24)], HAT, grp, seg=32, M=T((0, 0.01, 0)),
                  wave=lambda a, z: 1 + 0.035 * math.cos(16 * a), caps=(False, False))
            lathe(f"{pre}_puff", [(hz + 0.275, 0.24, 0.23), (hz + 0.31, 0.285, 0.275), (hz + 0.36, 0.3, 0.29), (hz + 0.41, 0.265, 0.255), (hz + 0.445, 0.16, 0.154), (hz + 0.455, 0.0)], HAT, grp, seg=32, M=T((0, 0.01, 0)),
                  wave=lambda a, z: 1 + 0.045 * math.cos(8 * a) * min(1.0, max(0.0, (z - hz - 0.29) / 0.05)), caps=(False, False))
            ring(f"{pre}_seam", 1.0, 0.008, (0, 0.01, hz + 0.112), HAT, grp, n=32, scale=(0.229, 0.219))
            pattern = lambda nm, c: (0.86 + 0.14 * (0.5 + 0.5 * math.cos(16 * math.atan2(c.y - 0.01, c.x)))) if nm.endswith("_pleats") else (0.9 if nm.endswith("_puff") and c.z < hz + 0.3 else 1.0)
        elif name == "viking":
            # Segmented steel dome + round riveted gold brow band and cross bands + big curved horns
            ellip(f"{pre}_dome", (0.236, 0.228, 0.21), (0, 0.01, hz + 0.042), HAT, grp, seg=28, rings=12, keep=lambda c: c.z > -0.06)
            lathe(f"{pre}_band", [(hz + 0.022, 0.244, 0.236), (hz + 0.034, 0.25, 0.242), (hz + 0.062, 0.25, 0.242), (hz + 0.074, 0.244, 0.236)], GOLD, grp, seg=28, M=T((0, 0.01, 0)), caps=(False, False))
            for k in range(6):
                a = k * math.pi / 3 + math.pi / 6
                ellip(f"{pre}_rivet{k}", (0.009,) * 3, (math.cos(a) * 0.251, 0.01 + math.sin(a) * 0.243, hz + 0.048), GOLD, grp, seg=6, rings=3)
            arc = lambda t: (0.236 * math.cos(t), 0.21 * math.sin(t))
            tube(f"{pre}_ridge", [(0, 0.01 + arc(t)[0] * 0.966, hz + 0.042 + arc(t)[1]) for t in (0.0, 0.5, 1.0, math.pi / 2, math.pi - 1.0, math.pi - 0.5, math.pi)], 0.014, GOLD, grp, res=2)
            for side in (-1, 1):
                spine = [(side * 0.195, 0.01, hz + 0.1), (side * 0.27, 0.0, hz + 0.135), (side * 0.33, -0.015, hz + 0.2), (side * 0.345, -0.03, hz + 0.28), (side * 0.315, -0.048, hz + 0.345), (side * 0.27, -0.062, hz + 0.375)]
                wear_curved_lathe(f"{pre}_horn{side}", spine, [0.046, 0.037, 0.028, 0.018, 0.009, 0.0], HAT2H, grp, seg=12)
            pattern = lambda nm, c: (0.72 + 0.28 * min(1.0, abs(c.x) / 0.3 + (c.z - hz - 0.1) / 0.3)) if "_horn" in nm else 1.0
        elif name == "pirate":
            # Captain's bicorne worn side to side: a tall crescent with pointed tips, gold edge piping, skull badge at the front
            W = 0.37
            top = [(x, 0.075 + 0.235 * (1 - (x / W) ** 2) ** 0.85) for x in [W * math.cos(math.pi * k / 14) for k in range(15)]]
            bot = [(x, 0.035 + 0.06 * (1 - (x / W) ** 2)) for x in [-W * math.cos(math.pi * k / 12) for k in range(1, 12)]]
            outline = top + bot
            Mb = T((0, 0.01, hz)) @ R((math.pi / 2, 0, 0))
            layers = [(-0.215, 0.8), (-0.19, 0.95), (-0.11, 1.0), (0.11, 1.0), (0.19, 0.95), (0.215, 0.8)]
            smooth_obj(loft(f"{pre}_crown", outline, layers, HAT, grp, M=Mb))
            for w_, sc in ((0.2, 0.93), (-0.2, 0.93)):
                tube(f"{pre}_trim{'f' if w_ > 0 else 'b'}", [tuple(Mb @ Vector((u * sc, v * sc, w_))) for u, v in top[1:-1:2]], 0.0085, GOLD, grp, res=2, bev=1)
            fy = 0.01 - 0.214
            ellip(f"{pre}_skull", (0.034, 0.014, 0.03), (0, fy, hz + 0.158), HAT2W, grp, seg=12, rings=8)
            rbox(f"{pre}_jaw", (0.026, 0.012, 0.016), (0, fy - 0.002, hz + 0.13), HAT2W, grp, b=0.3, seg=1)
            for side in (-1, 1):
                tube(f"{pre}_bone{side}", [(-side * 0.05, fy - 0.004, hz + 0.104), (side * 0.05, fy - 0.004, hz + 0.19)], 0.0065, HAT2W, grp, res=1, bev=1)
                ellip(f"{pre}_eye{side}", (0.009, 0.004, 0.009), (side * 0.012, fy - 0.013, hz + 0.158), HAT2I, grp, seg=6, rings=4)
        elif name == "hardHat":
            # Construction helmet: smooth shell with a moulded centre ridge and two side ridges, all-round brim with a long front peak
            lathe(f"{pre}_dome", [(hz + 0.032, 0.24, 0.23), (hz + 0.09, 0.238, 0.228), (hz + 0.15, 0.222, 0.212), (hz + 0.2, 0.19, 0.18), (hz + 0.24, 0.13, 0.124), (hz + 0.262, 0.06, 0.057), (hz + 0.268, 0.0)], HAT, grp, seg=36, M=T((0, 0.01, 0)), caps=(False, False))
            # moulded centre ridge: a thick round rib half sunk into the shell, front to back
            hh = [(hz + 0.06, 0.238), (hz + 0.15, 0.217), (hz + 0.2, 0.185), (hz + 0.24, 0.127), (hz + 0.268, 0.0)]
            tube(f"{pre}_ridge", [(0, 0.01 + sy_ * (r_ - 0.004), z_) for sy_, (z_, r_) in [(-1, p_) for p_ in hh] + [(1, p_) for p_ in hh[-2::-1]]], 0.024, HAT, grp, res=2)
            disc(f"{pre}_brim", 0.232, lambda a: 0.268 + 0.085 * max(0.0, -math.sin(a)) ** 2, hz + 0.034, HAT, grp, lift=lambda a, r: -0.22 * (r - 0.232) + 0.06 * (r - 0.232) * max(0.0, math.sin(a)), seg=40, rings=2, thick=0.012)
            rbox(f"{pre}_badge", (0.06, 0.01, 0.034), (0, 0.01 - 0.236, hz + 0.115), HAT2W, grp, b=0.35, seg=1, rot=(-0.3, 0, 0))
            pattern = lambda nm, c: 0.9 if nm.endswith("_brim") and c.z < hz + 0.03 else 1.0
        elif name == "propeller":
            # Four-panel two-tone beanie dome, short front bill, brass stalk and a big two-blade propeller
            lathe(f"{pre}_dome", [(hz + 0.04, 0.238, 0.228), (hz + 0.12, 0.222, 0.212), (hz + 0.19, 0.17, 0.162), (hz + 0.235, 0.09, 0.086), (hz + 0.25, 0.0)], HAT, grp, seg=32, M=T((0, 0.01, 0)), caps=(False, False))
            disc(f"{pre}_bill", 0.224, lambda a: 0.224 + 0.1 * max(0.0, -math.sin(a)) ** 2.2, hz + 0.048, HAT2A, grp, lift=lambda a, r: -0.08 * (r - 0.224), seg=32, rings=2, thick=0.01)
            tube(f"{pre}_stalk", [(0, 0.01, hz + 0.24), (0, 0.01, hz + 0.32)], 0.01, METAL, grp, res=2)
            ellip(f"{pre}_hub", (0.024, 0.024, 0.018), (0, 0.01, hz + 0.325), HAT2A, grp, seg=12, rings=6)
            blade_prof = [(-0.2, -0.016), (-0.12, -0.034), (0.0, -0.016), (0.12, -0.034), (0.2, -0.016), (0.21, 0.0), (0.2, 0.016), (0.12, 0.034), (0.0, 0.016), (-0.12, 0.034), (-0.2, 0.016), (-0.21, 0.0)]
            for k, m_ in enumerate((HAT2A, HAT2W)):
                wear_poly(f"{pre}_blade{k}", blade_prof, -0.006, 0.006, m_, grp, M=T((0, 0.01, hz + 0.325)) @ R((0, 0, 0.45 + k * math.pi / 2)) @ R((0.22 * (-1) ** k, 0, 0)), smooth=True)
            pattern = lambda nm, c: (0.6 if c.z < hz + 0.235 and int((math.atan2(c.y - 0.01, c.x) + math.pi / 4 + 1e-3 + math.pi) / (math.pi / 2)) % 2 else 1.0) if nm.endswith("_dome") else 1.0
        elif name == "catEars":
            # Round padded headband + big upright cat ears (smooth rounded-triangle outline) with pink inners
            tube(f"{pre}_band", [(-0.212, 0.0, hz - 0.005), (-0.186, 0.004, hz + 0.14), (0, 0.01, hz + 0.228), (0.186, 0.004, hz + 0.14), (0.212, 0.0, hz - 0.005)], 0.013, HAT, grp, res=3)
            ear = []
            for k in range(15):
                s = math.pi * k / 14
                ear.append((-0.064 * math.cos(s) * (1 - 0.55 * math.sin(s) ** 3), 0.118 * math.sin(s) ** 0.9))
            for side in (-1, 1):
                M = T((side * 0.122, -0.012, hz + 0.19)) @ R((-0.18, side * 0.36, -side * 0.1)) @ R((math.pi / 2, 0, 0))
                smooth_obj(loft(f"{pre}_ear{side}", ear, [(-0.016, 0.82), (0.0, 1.0), (0.016, 0.82)], HAT, grp, M=M))
                loft(f"{pre}_inner{side}", ear, [(0.01, 0.62, 0, 0.014), (0.018, 0.5, 0, 0.016)], TONGUE, grp, M=M)
        elif name == "sombrero":
            # Tall conical indented crown + sweeping upturned brim + rolled rim and zigzag braided trim
            s_lift = lambda a, r: 0.95 * max(0.0, r - 0.29) ** 2 - 0.14 * (r - 0.208) * (1 - min(1.0, (r - 0.208) / 0.09))
            lathe(f"{pre}_crown", [(hz + 0.05, 0.214), (hz + 0.19, 0.178), (hz + 0.305, 0.125), (hz + 0.335, 0.075), (hz + 0.315, 0.0)], HAT, grp, seg=28, M=T((0, 0.01, 0)), caps=(False, False))
            disc(f"{pre}_brim", 0.208, 0.47, hz + 0.058, HAT, grp, lift=s_lift, seg=36, rings=3, thick=0.01)
            ring(f"{pre}_rim", 0.47, 0.016, (0, 0.01, hz + 0.058 + s_lift(0, 0.47)), HAT2A, grp, n=32, minor=4)
            lathe(f"{pre}_band", [(hz + 0.095, 0.208), (hz + 0.155, 0.192)], HAT2A, grp, seg=28, M=T((0, 0.01, 0)), wave=lambda a, z: 1.02 + 0.025 * math.sin(10 * a + 50 * z), caps=(False, False))
            pattern = lambda nm, c: (0.7 + 0.3 * (0.5 + 0.5 * math.cos(16 * math.atan2(c.y - 0.01, c.x)))) if nm.endswith("_brim") and abs(math.hypot(c.x, c.y - 0.01) - 0.382) < 0.03 else 1.0
        elif name == "wizard":
            # Floppy wide brim + curved wrinkled S-bend cone + cinched sash with gold buckle + embossed stars
            disc(f"{pre}_brim", 0.175, 0.365, hz + 0.06, HAT, grp, lift=lambda a, r: -0.22 * max(0.0, r - 0.205) ** 1.4 + 0.015 * math.sin(3 * a) * max(0.0, r - 0.22) / 0.15, seg=32, rings=3, thick=0.009)
            spine = [(0, 0.01, hz + 0.05), (0, 0.015, hz + 0.17), (-0.01, 0.03, hz + 0.29), (0.035, 0.075, hz + 0.42), (0.11, 0.15, hz + 0.51), (0.16, 0.21, hz + 0.52)]
            rads = [0.218, 0.175, 0.122, 0.068, 0.025, 0.0]
            wear_curved_lathe(f"{pre}_cone", spine, rads, HAT, grp, seg=26, wave=lambda a, u: 1 + 0.035 * math.sin(18 * u) * max(0.0, 1 - abs(u - 0.5) * 1.8))
            ring(f"{pre}_band", 0.208, 0.014, (0, 0.012, hz + 0.08), HAT2A, grp, n=26, minor=4)
            rbox(f"{pre}_buckle", (0.032, 0.014, 0.028), (0, -0.2, hz + 0.082), GOLD, grp, b=0.3, seg=1)
            for k, (az, h) in enumerate(((0.35, 0.17), (-0.65, 0.25), (1.35, 0.31), (-0.15, 0.35))):
                rr = 0.205 * (1 - (h - 0.05) / 0.35) * 0.96 + 0.01
                star = [((0.024 if j % 2 == 0 else 0.01) * math.cos(math.pi / 2 + j * math.pi / 5), (0.024 if j % 2 == 0 else 0.01) * math.sin(math.pi / 2 + j * math.pi / 5)) for j in range(10)]
                ang = -math.pi / 2 + az
                loft(f"{pre}_star{k}", star, [(-0.003, 1.0), (0.003, 1.0)], GOLD, grp, M=T((rr * math.cos(ang), 0.015 + rr * math.sin(ang), hz + h)) @ R((0, 0, az)) @ R((math.pi / 2, 0, 0)))
        elif name == "beret":
            # Softly draped asymmetric beret tilted to one side + dark leather headband + top stem
            ellip(f"{pre}_body", (0.252, 0.244, 0.078), (0.038, 0.022, hz + 0.152), HAT, grp, seg=32, rings=12, rot=(0.06, 0.26, 0),
                  deform=lambda c: Vector((c.x, c.y, c.z * (1 + 0.12 * math.sin(5 * math.atan2(c.y, c.x)) * (1 - abs(c.z))))))
            lathe(f"{pre}_band", [(0.088, 0.222, 0.212), (0.122, 0.218, 0.208)], HAT2I, grp, seg=32, M=T((0.01, 0.01, hz)) @ R((0.06, 0.16, 0)), caps=(False, False))
            tube(f"{pre}_nub", [(0.058, 0.022, hz + 0.222), (0.068, 0.024, hz + 0.258)], 0.008, HAT, grp, res=2, bev=1)
        elif name == "headband":
            # Puffy terry sweatband with a knot at the side and two fluttering tails
            Mh = T((0, 0.012, hz)) @ R((-0.16, 0, 0))
            lathe(f"{pre}_band", [(0.035, 0.226, 0.214), (0.045, 0.238, 0.226), (0.095, 0.241, 0.229), (0.106, 0.229, 0.217)], HAT, grp, seg=40, M=Mh, caps=(False, False))
            kp = Mh @ Vector((0.228, 0.03, 0.07))
            ellip(f"{pre}_knot", (0.03, 0.038, 0.036), kp, HAT, grp, seg=10, rings=6, rot=(0, 0, 0.1))
            for k, (dy, dz) in enumerate(((0.06, 0.02), (0.02, -0.04))):
                pts = [tuple(kp + Vector(d)) for d in ((0.012, 0.0, 0.0), (0.075, dy * 0.6, dz * 0.6 - 0.025), (0.125, dy, dz - 0.075), (0.16, dy * 1.2, dz - 0.15))]
                smooth_obj(wear_ribbon(f"{pre}_tail{k}", pts, 0.058, 0.014, HAT, grp, up=(0, 1, 0), taper=[0.75, 1.0, 1.0, 0.85]))
            pattern = knit(20, amp=0.1)
        hat_shade(grp, pattern)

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
        o = loft(name, [(u * k, v * k) for u, v in pts], [(-thick / 2, 1.0), (thick / 2, 1.0)], material, grp, M=M)
        for p_ in o.data.polygons:  # flat pane: smooth normals would shade the fan cap like a pyramid
            p_.use_smooth = False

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
        return [(u + 0.34 * w * max(0.0, -v / h) ** 1.2 * (1 if u > 0 else 0.25), v * (1.5 if v < 0 else 1.0) - 0.004 * (u / w)) for u, v in superellipse(w, h * 0.92, 2.4, 22)]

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

    def roll_rim(name, inner_pts, widths, depth, material, grp, M, sec=6, sq=2.6):
        """Rounded acetate rim: a soft squircle section (width in the lens plane, depth out of it) swept around the
        lens contour, smooth shaded, so frames read as moulded plastic instead of faceted bars. Per-point widths."""
        n = len(inner_pts)
        pts = [Vector((u, v)) for u, v in inner_pts]
        ws = list(widths) if isinstance(widths, (list, tuple)) else [widths] * n
        if sum(pts[i].x * pts[(i + 1) % n].y - pts[(i + 1) % n].x * pts[i].y for i in range(n)) < 0:
            pts, ws = pts[::-1], ws[::-1]
        bm = bmesh.new()
        rings = []
        for i, p in enumerate(pts):
            e0 = (p - pts[i - 1]).normalized()
            e1 = (pts[(i + 1) % n] - p).normalized()
            nv = Vector((e0.y, -e0.x)) + Vector((e1.y, -e1.x))
            nv = Vector((e0.y, -e0.x)) if nv.length < 1e-5 else nv.normalized() / max(0.45, nv.normalized().dot(Vector((e0.y, -e0.x))))
            c = p + nv * (ws[i] * 0.5)
            ring_v = []
            for j in range(sec):
                a = 2 * math.pi * j / sec + math.pi / sec
                q = c + nv * (ws[i] * 0.5 * sgnpow(math.cos(a), 2 / sq))
                ring_v.append(bm.verts.new((q.x, q.y, depth * 0.5 * sgnpow(math.sin(a), 2 / sq))))
            rings.append(ring_v)
        for i in range(n):
            r0, r1 = rings[i], rings[(i + 1) % n]
            for j in range(sec):
                j2 = (j + 1) % sec
                bm.faces.new((r0[j], r0[j2], r1[j2], r1[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        xform(bm, M)
        return from_bm(name, bm, material, grp)

    def glint(name, M, grp, w=0.022, h=0.006, at=(-0.012, 0.012), out=0.0045):
        """Diagonal white highlight streak on a dark lens: the sunglasses cue that survives map size."""
        c, s_ = math.cos(0.6), math.sin(0.6)
        pts = [(at[0] + x * c - y * s_, at[1] + x * s_ + y * c) for x, y in ((-w / 2, -h / 2), (w / 2, -h / 2 * 0.5), (w / 2, h / 2 * 0.5), (-w / 2, h / 2))]
        wear_poly(name, pts, out, out + 0.0012, WHITE, grp, M=M)

    LIT = Vector((0.25, -0.75, 0.6)).normalized()

    def shade(grp):
        """Bake soft shading into COLOR_0 (multiplies the user colour in the app): frames brighter where they face the
        key light and darker towards the face; lenses fade from a darker top to a lighter bottom (gradient lens)."""
        for o in grp.children:
            if o.type != "MESH" or not o.data.materials:
                continue
            mname = o.data.materials[0].name
            if mname != "frame" and not mname.startswith("lens_"):
                continue
            attr = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
            zs = [v.co.z for v in o.data.vertices]
            z0, z1 = min(zs), max(zs)
            for v in o.data.vertices:
                if mname == "frame":
                    k = 0.58 + 0.42 * max(0.0, v.normal.dot(LIT)) ** 0.8
                else:
                    k = 1.0 - 0.42 * ((v.co.z - z0) / max(1e-6, z1 - z0)) ** 1.3
                attr.data[v.index].color = (k, k, k, 1.0)

    glasses = ["none", "round", "square", "shades", "visor", "boxed", "wire", "aviator", "slim", "cyber", "heart", "star",
               "paper3d", "monocle", "nerd", "goggles", "pixel", "steampunk", "catEye"]

    def build_glasses(name, pre, grp):
        if name == "visor":
            # Cyberpunk wraparound visor: one angular shield (straight brow, chevron lower edge with a nose notch),
            # a flat sharp-edged top bar, a thin neon underline and angular temple pods with a neon strip
            ang_m = 1.1
            rx, ry = 0.229, 0.219
            lo = lambda u: -0.037 + 0.017 * max(0.0, 1 - abs(u) / 0.16) + 0.024 * max(0.0, abs(u) - 0.5) / 0.5
            hi = lambda u: 0.031 - 0.005 * abs(u)
            wear_wrap_shield(f"{pre}_shield", lo, hi, rx, ry, ang_m, 0.005, LENS, grp, seg=32)
            def edge(fn, k, n=17):
                return [Vector((k * rx * math.cos(-math.pi / 2 + u * ang_m), k * ry * math.sin(-math.pi / 2 + u * ang_m), HEAD_C.z + gz + fn(u)))
                        for u in [(-1 + 2 * i / (n - 1)) for i in range(n)]]
            wear_ribbon(f"{pre}_bar", edge(lambda u: hi(u) + 0.004, 1.02), 0.011, 0.007, FRAME, grp, up=(0, 0, 1))
            wear_ribbon(f"{pre}_neon", edge(lambda u: lo(u) + 0.002, 1.026, n=25), 0.0035, 0.003, NEON, grp, up=(0, 0, 1))
            for side in (-1, 1):  # split HUD scan line across the lens, broken at the nose
                hud = [p for p in edge(lambda u: 0.006 - 0.004 * abs(u), 1.024, n=21) if 0.12 < side * (p.x / rx) < 0.85]
                wear_ribbon(f"{pre}_hud{side}", hud, 0.0018, 0.002, NEON, grp, up=(0, 0, 1))
            for side in (-1, 1):
                end_a = -math.pi / 2 + side * ang_m
                px, py = 1.03 * rx * math.cos(end_a), 1.03 * ry * math.sin(end_a)
                rbox(f"{pre}_pod{side}", (0.012, 0.05, 0.03), (px + side * 0.004, py + 0.012, HEAD_C.z + gz + 0.008), FRAME, grp, b=0.15, seg=0,
                     rot=(0, 0, side * (math.pi / 2 - ang_m)), taper=(1.0, 0.7))
                rbox(f"{pre}_podneon{side}", (0.003, 0.034, 0.004), (px + side * 0.011, py + 0.012, HEAD_C.z + gz + 0.012), NEON, grp, b=0.0, seg=0,
                     rot=(0, 0, side * (math.pi / 2 - ang_m)))
                temples(pre, grp, side, T((px, py + 0.03, HEAD_C.z + gz + 0.01)), 0.0, dz=0.0, width=0.011, thick=0.005, material=FRAME)
            return
        if name == "cyber":
            # Single-eye tech scouter: an angular tinted HUD pane over the left eye on a boom arm from a chunky ear unit
            M = gM(1, dz=0.004, out=GO + 0.006) @ R((0, -0.12, 0))
            pane = [(-0.044, -0.02), (0.036, -0.028), (0.046, 0.012), (0.034, 0.03), (-0.044, 0.024)]
            lens(f"{pre}_lens", pane, M, SCOUT, grp, k=1.0, thick=0.003)
            wear_ribbon(f"{pre}_top", [M @ Vector((u, v + 0.003, 0)) for u, v in ((-0.046, 0.026), (0.034, 0.032), (0.049, 0.012))], 0.007, 0.007, FRAME, grp, up=(0, 0, 1))
            p_lens = M @ Vector((0.048, 0.006, 0))
            ear = Vector((0.222, -0.012, HEAD_C.z + gz + 0.006))
            wear_ribbon(f"{pre}_arm", [p_lens, Vector((0.19, p_lens.y + 0.045, HEAD_C.z + gz + 0.012)), ear], 0.01, 0.014, FRAME, grp, up=(0, 0, 1))
            rbox(f"{pre}_unit", (0.022, 0.056, 0.05), ear + Vector((0.004, 0.012, 0)), FRAME, grp, b=0.3, seg=1)
            rbox(f"{pre}_led", (0.004, 0.012, 0.006), ear + Vector((0.016, 0.0, 0.012)), NEON, grp, b=0.0, seg=0)
            return
        if name == "goggles":
            # Flight goggles: TWO ROUND lenses in chunky padded cups, a vent valve on top of each, and a head strap
            g_pts = superellipse(0.047, 0.047, 2.0, 20)
            for side in (-1, 1):
                M = gM(side)
                wear_rim_band(f"{pre}_rim{side}", g_pts, 0.012, 0.009, FRAME, grp, M=M, smooth=True)
                lens(f"{pre}_lens{side}", g_pts, M, MIRROR, grp, k=1.0, thick=0.004)
                ellip(f"{pre}_valve{side}", (0.009, 0.009, 0.011), M @ Vector((0, 0.046, 0)), METAL, grp, seg=8, rings=4)
            for bx in (-0.012, 0.012):
                rbox(f"{pre}_band{bx}", (0.014, 0.012, 0.052), face_pt(bx, gz, GO), FRAME, grp, b=0.4, seg=1)
            lathe(f"{pre}_strap", [(gz - 0.016, 0.218, 0.208), (gz + 0.016, 0.218, 0.208)], INK, grp, seg=22, M=T(HEAD_C), caps=(False, False))
            for sx in (-1, 1):
                rbox(f"{pre}_end{sx}", (0.018, 0.032, 0.095), (0.234 * math.cos(-math.pi / 2 + sx * 0.9), 0.224 * math.sin(-math.pi / 2 + sx * 0.9), HEAD_C.z + gz), FRAME, grp, b=0.35, seg=1, rot=(0, 0, sx * 0.7))
            return
        if name == "paper3d":
            # Folded flat cardboard frames with notched nose cutout, red (left) & cyan (right) lenses, folded cardstock arms
            rect_in = [(-0.043, -0.026), (0.043, -0.026), (0.043, 0.026), (-0.043, 0.026)]
            for side in (-1, 1):
                M = T(face_pt(side * EYE_X, gz, GO + 0.002)) @ R((0, 0, -side * 0.1)) @ R((math.pi / 2, 0, 0))
                wear_rim_band(f"{pre}_card{side}", rect_in, 0.015, 0.0045, WHITE, grp, M=M, smooth=False)
                lens(f"{pre}_lens{side}", rect_in, M, RED3D if side < 0 else BLUE3D, grp, k=1.01, thick=0.003)
                p_hinge = M @ Vector((side * 0.058, 0.004, 0))
                p_ear = Vector((side * 0.21, 0.01, HEAD_C.z + gz + 0.014))
                p_bend = Vector((side * 0.21, 0.052, HEAD_C.z + gz - 0.018))
                wear_ribbon(f"{pre}_arm{side}", [p_hinge, Vector((side * 0.185, p_hinge.y + 0.02, HEAD_C.z + gz + 0.006)), p_ear, p_bend], 0.022, 0.0045, WHITE, grp, up=(0, 0, 1), taper=[1.0, 0.95, 0.78, 0.55])
            br_pts = [(-0.026, -0.018), (-0.014, 0.006), (0.014, 0.006), (0.026, -0.018), (0.026, 0.041), (-0.026, 0.041)]
            wear_poly(f"{pre}_bridge", br_pts, -0.0022, 0.0022, WHITE, grp, M=T(face_pt(0, gz, GO + 0.004)) @ R((math.pi / 2, 0, 0)), smooth=False)
            return
        if name == "pixel":
            # Crisp 8-bit stepped shades (deliberately blocky) with diagonal pixel glints and stepped temples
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
            gl = bmesh.new()
            for side in (-1, 1):
                for cx, cz in ((side * 3.5, -1), (side * 2.5, -2)):
                    g = bmesh.ops.create_cube(gl, size=px * 0.6)
                    bmesh.ops.transform(gl, matrix=T(face_pt(cx * px, gz + 0.028 + cz * px, GO + 0.006 + px * 0.5)), verts=g["verts"])
            from_bm(f"{pre}_glint", gl, WHITE, grp, smooth=False)
            for side in (-1, 1):
                temples(pre, grp, side, gM(side, dz=0.022), 0.06, width=0.012, thick=0.006)
            return
        if name == "monocle":
            M = gM(1)
            pts = superellipse(0.043, 0.043, 2.0, 20)
            roll_rim(f"{pre}_rim", pts, 0.007, 0.007, GOLD, grp, M, sec=5)
            lens(f"{pre}_lens", pts, M, CLEAR, grp)
            ellip(f"{pre}_lug", (0.007, 0.007, 0.007), M @ Vector((0.048, 0, 0)), GOLD, grp, seg=8, rings=4)
            tube(f"{pre}_chain", [M @ Vector((0.048, 0, 0)), face_pt(0.125, -0.06, 0.025), face_pt(0.145, -0.14, 0.022), face_pt(0.155, -0.21, 0.005)], 0.0025, GOLD, grp, res=2)
            return
        for side in (-1, 1):
            M = gM(side)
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
                # Oversized chunky square frame, heavy brow, with dark ROUND inset lenses (the joke pair: lens != rim)
                pts_sq = superellipse(0.056, 0.042, 6.0, 20)
                roll_rim(f"{pre}_rim{side}", pts_sq, [0.025 if v > 0.03 else 0.019 for _, v in pts_sq], 0.015, FRAME, grp, M, sec=5)
                lens(f"{pre}_lens{side}", superellipse(0.041, 0.041, 2.0, 16), M, LENS, grp, k=1.0, thick=0.005)
                glint(f"{pre}_glint{side}", M, grp, w=0.03, h=0.008, at=(-0.014, 0.01))
                temples(pre, grp, side, M, 0.074, width=0.016, thick=0.007)
                continue
            if name == "round":
                # Lennon: small perfect circles in hairline metal, a low thin bridge
                pts = superellipse(0.035, 0.035, 2.0, 20)
                rim(f"{pre}_rim{side}", pts, M, 0.0026, FRAME, grp)
                lm, edge, tw = CLEAR, 0.036, 0.005
            elif name == "wire":
                # Half-rim browline: a bold metal bar over the top only, rimless lower edge, nose pads
                pts, lm, edge, tw = superellipse(0.042, 0.029, 2.6, 18), CLEAR, 0.044, 0.005
                tube(f"{pre}_rim{side}", [M @ Vector((0.044 * math.cos(t), 0.0305 * math.sin(t) ** 0.6, 0)) for t in [math.pi * k / 10 for k in range(11)]], 0.0042, FRAME, grp, res=1)
                ellip(f"{pre}_pad{side}", (0.003, 0.004, 0.006), M @ Vector((-side * 0.033, -0.006, -0.008)), FRAME, grp, seg=6, rings=4)
            elif name == "square":
                # Crisp horizontal rectangles, thin sides under a straight heavier top bar
                pts = superellipse(0.05, 0.029, 9.0, 24)
                roll_rim(f"{pre}_rim{side}", pts, 0.0045, 0.0055, FRAME, grp, M, sec=5, sq=3.5)
                lm, edge, tw = CLEAR, 0.055, 0.008
            elif name == "shades":
                # Wayfarer: trapezoid wider at the top, thick brow, dark lenses with a glint, metal corner pins
                pts = [(u * (1 + 0.14 * max(0.0, v / 0.036)), v - 0.006 * (u / 0.05) ** 2 * (1 if v < 0 else 0)) for u, v in superellipse(0.048, 0.036, 4.0, 20)]
                roll_rim(f"{pre}_rim{side}", pts, [0.006 + 0.013 * max(0.0, v / 0.036) ** 1.5 for _, v in pts], 0.011, FRAME, grp, M, sec=5)
                ellip(f"{pre}_pin{side}", (0.0045, 0.003, 0.0045), M @ Vector((side * 0.06, 0.03, 0.006)), METAL, grp, seg=6, rings=4)
                glint(f"{pre}_glint{side}", M, grp, w=0.028, h=0.007, at=(-0.012, 0.008))
                lm, edge, tw = LENS, 0.062, 0.013
            elif name == "aviator":
                pts = mirror(aviator(0.046, 0.036), side)
                rim(f"{pre}_rim{side}", pts, M, 0.0032, FRAME, grp)
                lm, edge, tw = TINT, 0.048, 0.005
            elif name == "slim":
                # Y2K: tiny narrow ovals, thin rim, dark lenses
                M = gM(side, dz=0.003)
                pts = superellipse(0.033, 0.014, 2.0, 20)
                roll_rim(f"{pre}_rim{side}", pts, 0.004, 0.005, FRAME, grp, M, sec=5)
                glint(f"{pre}_glint{side}", M, grp, w=0.014, h=0.003, at=(-0.008, 0.002))
                lm, edge, tw = LENS, 0.036, 0.006
            elif name == "heart":
                pts = heart(0.05, n=24)
                roll_rim(f"{pre}_rim{side}", pts, 0.0085, 0.008, FRAME, grp, M, sec=5)
                lm, edge, tw = PINK, 0.054, 0.008
            elif name == "star":
                pts = star5(0.056, 0.026)
                roll_rim(f"{pre}_rim{side}", pts, 0.008, 0.007, FRAME, grp, M, sec=6)
                lm, edge, tw = AMBER, 0.056, 0.008
            elif name == "nerd":
                # Tall thick rounded rectangles, extra-thick bridge wrapped in white tape, rivets on the hinges
                pts = superellipse(0.05, 0.044, 3.4, 20)
                roll_rim(f"{pre}_rim{side}", pts, 0.016, 0.012, FRAME, grp, M, sec=5)
                ellip(f"{pre}_riv{side}", (0.0035, 0.0025, 0.0035), M @ Vector((side * 0.06, 0.03, 0.006)), METAL, grp, seg=6, rings=4)
                lm, edge, tw = CLEAR, 0.062, 0.011
            else:  # catEye: almond lenses with bold upswept outer wings
                pts = mirror(cat_eye(0.05, 0.03), side)
                w_var = [0.006 + 0.006 * max(0.0, v / 0.03) + 0.014 * max(0.0, (side * u) / 0.05) ** 2 * max(0.0, v / 0.03) for u, v in pts]
                roll_rim(f"{pre}_rim{side}", pts, w_var, 0.008, FRAME, grp, M, sec=5)
                ellip(f"{pre}_riv{side}", (0.004, 0.003, 0.004), M @ Vector((side * 0.06, 0.042, 0.006)), METAL, grp, seg=6, rings=4)
                lm, edge, tw = CLEAR, 0.056, 0.009
            lens(f"{pre}_lens{side}", pts, M, lm, grp)
            temples(pre, grp, side, M, edge, width=tw, thick=0.0045, ribbon=name != "wire")
        if name == "steampunk":
            lathe(f"{pre}_strap", [(gz - 0.016, 0.218, 0.208), (gz + 0.016, 0.218, 0.208)], INK, grp, seg=22, M=T(HEAD_C), caps=(False, False))
            bridge(pre, grp, r=0.006, material=GOLD, lift=0.008, half=0.034)
            for sx in (-1, 1):
                rbox(f"{pre}_sbuck{sx}", (0.012, 0.022, 0.038), HEAD_C + Vector((sx * 0.214, -0.02, gz)), GOLD, grp, b=0.3, seg=1)
            return
        if name == "aviator":
            bridge(pre, grp, r=0.0028, lift=0.012)
            tube(f"{pre}_brow", [face_pt(-0.06, gz + 0.032, GO), face_pt(0, gz + 0.034, GO + 0.004), face_pt(0.06, gz + 0.032, GO)], 0.0026, FRAME, grp, res=2)
        elif name == "wire":
            bridge(pre, grp, r=0.0035, lift=0.02, half=0.031)
        elif name == "slim":
            bridge(pre, grp, r=0.003, lift=0.006, half=0.041)
        elif name == "round":
            bridge(pre, grp, r=0.0026, lift=0.012, half=0.039)
        elif name == "boxed":
            bridge(pre, grp, r=0.007, lift=0.022, half=0.03)
        else:
            bridge(pre, grp, r=0.0075 if name == "nerd" else 0.0045, material=FRAME, lift=0.012 if name == "nerd" else 0.014, half=0.03 if name == "nerd" else 0.026)
        if name == "nerd":
            rbox(f"{pre}_tape", (0.03, 0.03, 0.034), face_pt(0, gz + 0.012, GO + 0.004), WHITE, grp, b=0.15, seg=1)

    for name in glasses:
        manifest["glasses"].append(name)
        pre = f"glasses_{name}"
        grp = empty(pre, (0, 0, 0), head)
        if name != "none":
            build_glasses(name, pre, grp)
            shade(grp)
            print("CREWMAP_GLASSES_TRIS", name, sum(tris(o) for o in grp.children))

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
                    hood = 0.06 * max(0.0, math.cos(a)) ** 0.5 * (1 - acc_ss(0.0, 0.45, v))  # stands off the upper back, over a hoodie's hood
                    return Vector((math.sin(a) * w * 1.08, y0 - (1 - math.cos(a)) * 0.1 * (1 - 0.3 * v) + 0.09 * v + fold + hood, 0.588 - 0.47 * v + 0.016 * v * v * math.sin(u * 6 * math.pi)))
                acc_sheet(f"{tg}_cloth", 16, 10, cfn, EXTRA, grp, (0, 0, 0.35), kf=lambda u, v: 0.9 - (0.26 * v + 0.06) * (0.5 - 0.5 * math.cos(u * 6 * math.pi)))
                ry0 = d * 0.74 + PROUD + 0.006
                # collar rises from the cape's top edge (clear of a hood) and fans wide, its points showing beside the head
                acc_sheet(f"{tg}_collar", 12, 3, lambda u, v, ry0=ry0: Vector((math.sin((u - 0.5) * 2.5) * (ry0 + 0.078 + 0.08 * v) * 1.3, math.cos((u - 0.5) * 2.5) * (ry0 + 0.078 + 0.06 * v) + 0.04 * v, 0.566 + 0.17 * v)),
                          EXTRA, grp, (0, 0, 0.62), kf=lambda u, v: 0.74 + 0.26 * v)
                for side in (-1, 1):
                    cl = acc_body(fit, side * sw * 0.55, 0.56, PROUD + 0.006)
                    lathe(f"{tg}_clasp{side}", [(0.0, 0.0), (0.0, 0.022), (0.005, 0.021), (0.009, 0.012), (0.01, 0.0)], EXT2G, grp, seg=12, M=T(cl) @ R((math.pi / 2, 0, 0)))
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
                # wide and domed enough to cover the lash flick and the catch-lights (they stand 0.022 off the skin)
                ex = 0.058 * sgnpow(math.cos(a), 0.85) * v
                ez = (0.062 if math.sin(a) > 0 else 0.056) * sgnpow(math.sin(a), 0.85) * v
                return face_on(EYE_X + ex, EYE_Z + 0.006 + ez, 0.003 + 0.027 * acc_ss(1.0, 0.6, v))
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
            # the end curls out past the hip and hand so the spade also shows from the front
            keys = [(0.0, back - 0.03, 0.31), (0.03, back + 0.05, 0.27), (0.1, back + 0.1, 0.25), (0.18, back + 0.1, 0.27), (0.235, back + 0.06, 0.32), (0.252, back + 0.02, 0.39), (0.238, back - 0.012, 0.44)]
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
                # span raised 0.2 rad so the tips lift out past the shoulders and read from the front too
                s_ax = Vector((side * math.cos(0.2) * math.cos(0.2), math.sin(0.2) * math.cos(0.2), math.sin(0.2)))
                h_ax = Vector((0, 0.18, 1))
                h_ax = (h_ax - s_ax * h_ax.dot(s_ax)).normalized()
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
