"""Shared pieces of the kit builders: materials, pivots, joining, glTF export."""
import bpy

MATS = {}
SPECS = {}  # material name -> the numbers the app's shader needs


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()


def mat(name, rgb=(0.8, 0.8, 0.8), rough=0.7, metal=0.0, emit=0.0, coat=0.0, fuzz=0.0, double=False, alpha=1.0):
    """rough -> highlight, coat -> lacquer reflections, fuzz -> soft cloth edge (read by avatar3d/studio.ts)."""
    SPECS[name] = dict(rgb=rgb, rough=rough, metal=metal, emit=emit, coat=coat, fuzz=fuzz, alpha=alpha)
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
        b.inputs["Coat Roughness"].default_value = 0.05
    if fuzz:
        b.inputs["Sheen Weight"].default_value = 1.0
        b.inputs["Sheen Tint"].default_value = (fuzz, fuzz, fuzz, 1)  # glTF has no sheen weight, only this colour
    MATS[name] = m
    return m


def empty(name, loc=(0, 0, 0), parent=None):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    o.location = loc
    o.parent = parent
    return o
