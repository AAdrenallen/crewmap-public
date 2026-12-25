"""
Kit builder (D150), run headless by build.mjs, one Blender process per part:
    blender -b --python-exit-code 1 -P tools/blender/kit2/build.py -- part <cacheDir> <part> [<part> ...]
    blender -b --python-exit-code 1 -P tools/blender/kit2/build.py -- pack <cacheDir> <outDir>
Parts are cached as plain arrays; `pack` writes one file per part and manifest.json for apps/mobile/src/avatar3d (pack.py).
"""
import json
import os
import pickle
import sys
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import numpy as np  # noqa: E402

import avatar  # noqa: E402
import rides  # noqa: E402
import sdf  # noqa: E402
import pack  # noqa: E402
from common import reset  # noqa: E402
from sdf import coords, get_alpha, get_colors, normals_of, tris_of  # noqa: E402

# triangle ratios: "all" retunes the whole kit, the rest weigh groups or single parts
DETAIL = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "detail.json")))
argv = sys.argv[sys.argv.index("--") + 1:]
cmd, cache = argv[0], os.path.abspath(argv[1])
os.makedirs(cache, exist_ok=True)


def dump(objs, path, extra):
    out = []
    for o in objs:
        me = o.data
        me.calc_loop_triangles()
        t = np.empty(len(me.loop_triangles) * 3, dtype=np.int32)
        me.loop_triangles.foreach_get("vertices", t)
        out.append(dict(name=o.name, parent=o.parent.name if o.parent else None, mat=me.materials[0].name, P=coords(me), F=t.reshape(-1, 3), N=normals_of(me), C=get_colors(me), A=get_alpha(me)))
    with open(path, "wb") as f:
        pickle.dump(dict(objs=out, extra=extra), f)


if cmd == "part":
    failed = []
    for part in argv[2:]:
        t = time.time()
        reset()
        mod = rides if part.startswith("car_") else avatar
        sdf.DETAIL = DETAIL.get(part, DETAIL.get(part.split("_")[0], 1.0)) * DETAIL["all"]
        try:
            extra = mod.make(part)
        except Exception:  # keep going: one broken part must not cost the rest of a long run
            failed.append(part)
            print(f"Error: PART_FAIL {part}\n{traceback.format_exc()}", flush=True)
            continue
        objs = [o for o in bpy.data.objects if o.type == "MESH" and not o.name.startswith("ctx_")]
        dump(objs, os.path.join(cache, part + ".pkl"), extra)
        print(f"PART_OK {part} {sum(tris_of(o) for o in objs)} tris {time.time() - t:.0f}s", flush=True)
    if failed:
        print("Error: failed parts " + " ".join(failed))
        sys.exit(1)
else:
    pack.run(cache, os.path.abspath(argv[2]), {"avatar": avatar, "cars": rides})
