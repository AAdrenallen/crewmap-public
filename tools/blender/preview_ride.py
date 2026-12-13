"""Render ONE vehicle with its rider, composed from manifest.json `rides` exactly as the app's sprite bake does
(apps/mobile/src/avatar3d/kit.ts `buildRide`). 3/4 front close-up for the visual judge (T3).

    blender -b -P tools/blender/preview_ride.py -- apps/mobile/assets/models out.png <model> [px]
"""
import bpy
import json
import math
import os
import re
import sys
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:]
MODELS, OUT, MODEL = os.path.abspath(argv[0]), os.path.abspath(argv[1]), argv[2]
PX = int(argv[3]) if len(argv) > 3 else 640
bpy.ops.wm.read_factory_settings(use_empty=True)
RIDES = json.load(open(os.path.join(MODELS, "manifest.json")))["rides"]
LOOK = {"body": "regular", "face": "grin", "hair": "curly", "top": "hoodie", "bottom": "jeans", "shoes": "sneakers", "hat": "cap", "glasses": "none", "acc": "none"}
HEADING = math.radians(-145)


def base(name):
    return re.sub(r"\.\d{3}$", "", name)


def visible(name):
    name = base(name)
    has_hat = LOOK.get("hat", "none") != "none"
    if has_hat and "_H_" in name:
        return False
    if not has_hat and "_W_" in name:
        return False
    for key, val in LOOK.items():
        if name.startswith(key + "_"):
            return name == f"{key}_{val}" or name.startswith(f"{key}_{val}_")
    return True


def import_glb(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]


def rot(rx, rz):
    return Matrix.Rotation(rx, 4, "X") @ Matrix.Rotation(-rz, 4, "Y")


cars = import_glb(os.path.join(MODELS, "cars.glb"))
for m in bpy.data.materials:
    if base(m.name) == "glass" and m.node_tree:
        bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Alpha"].default_value = 0.3
        m.surface_render_method = "BLENDED"

r = RIDES[MODEL]
place = Matrix.Rotation(HEADING, 4, "Z")
# hide every other vehicle: cars.glb holds all 15; only car_<MODEL> is the subject
roots = [o for o in cars if o.parent is None and o.name.startswith("car_")]
for o in roots:
    hide = o.name != f"car_{MODEL}"
    for node in [o] + list(o.children_recursive):
        node.hide_render = hide
        node.hide_viewport = hide
car = next(o for o in cars if o.parent is None and base(o.name) == f"car_{MODEL}")
car.matrix_world = place @ Matrix.Diagonal((r["scale"],) * 3 + (1,))
objs = import_glb(os.path.join(MODELS, "avatar.glb"))
for o in objs:
    chain = [o]
    while chain[-1].parent is not None:
        chain.append(chain[-1].parent)
    o.hide_render = not all(visible(p.name) for p in chain)
root = next(o for o in objs if o.parent is None)
p = r["pose"]
for limb in ("legL", "legR", "armL", "armR"):
    piv = next(o for o in objs if base(o.name) == limb)
    piv.rotation_mode = "QUATERNION"
    piv.rotation_quaternion = rot(*p[limb]).to_quaternion()
seat = Vector(r["seat"]) * r["scale"]
root.matrix_world = place @ Matrix.Translation(seat) @ Matrix.Rotation(p["yaw"], 4, "Z") @ Matrix.Rotation(p["lean"], 4, "X") @ Matrix.Diagonal((r["rider"],) * 3 + (1,)) @ Matrix.Translation((0, 0, -0.3))

scene = bpy.context.scene
# Judge image only: Workbench = immediate-mode CPU rasterizer, no GPU kernel
# compile, sub-10 s. Photorealism is not needed to confirm "reads as a bathtub".
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.show_cavity = True
scene.view_settings.view_transform = "AgX"
scene.render.resolution_x, scene.render.resolution_y = PX, PX

world = bpy.data.worlds.new("w")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.80, 0.85, 0.92, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.55
scene.world = world

# frame the composed car+rider: measure its world-space bounding box
bpy.ops.object.select_all(action="SELECT")
bpy.context.view_layer.update()
corners = []
for o in list(bpy.data.objects):
    if o.hide_render or o.type != "MESH":
        continue
    for c in o.bound_box:
        corners.append(o.matrix_world @ Vector(c))
if corners:
    mn = Vector((min(c[i] for c in corners) for i in range(3)))
    mx = Vector((max(c[i] for c in corners) for i in range(3)))
else:
    mn, mx = Vector((-2, -2, 0)), Vector((2, 2, 2))
centre = (mn + mx) / 2
span = max((mx - mn).x, (mx - mn).y, (mx - mn).z) * 0.62
scale_ortho = span * 1.18 + 0.2

cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
scene.collection.objects.link(cam)
cam.data.type = "ORTHO"
cam.data.ortho_scale = scale_ortho
# 3/4 front: camera to the front (-Y) and up
dist = 12.0
cam.location = centre + Vector((dist * 0.5, -dist * 0.86, dist * 0.34))
direction = (centre - Vector(cam.location))
cam.rotation_mode = "QUATERNION"
cam.rotation_quaternion = direction.to_track_quat("-Z", "Y")
scene.camera = cam

bpy.ops.mesh.primitive_plane_add(size=80, location=(centre.x, centre.y, 0))
ground = bpy.context.active_object
gm = bpy.data.materials.new("ground")
gm.use_nodes = True
gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.55, 0.6, 0.66, 1)
ground.data.materials.append(gm)

for name, energy, r_ in (("key", 3.0, (40, 0, -35)), ("fill", 1.0, (60, 0, 60)), ("rim", 1.5, (-55, 0, 10))):
    lo = bpy.data.objects.new(name, bpy.data.lights.new(name, "SUN"))
    lo.data.energy = energy
    lo.rotation_euler = [math.radians(a) for a in r_]
    lo.location = (0, 0, 5)
    scene.collection.objects.link(lo)

scene.render.filepath = OUT
bpy.ops.render.render(write_still=True)
print("PREVIEW_OK", OUT)
