"""
Writes the kit as one small file per part (read by apps/mobile/src/avatar3d/partFile.ts), manifest.json and the index
apps/mobile/src/avatar3d/parts.gen.ts. All meshes of a part become one vertex/index buffer: the joint index travels in
the normal's 4th byte, the material index in the colour's, so a part is a single draw call and recolouring it never
touches geometry. 16 bytes a vertex.
"""
import json
import os
import pickle
import re
import struct

import numpy as np

from common import SPECS

JOINTS = ["avatar", "headP", "legL", "legR", "armL", "armR", "skirt"]
TAG = re.compile(r"_(B[a-z-]+|H|W|X[a-z]+)(?=_|$)")
GLASS = re.compile(r"^(glass|lens_)")


def clear(o):
    """Drawn after the solid parts: glass, lenses and make-up with soft edges."""
    return bool(GLASS.match(o["mat"])) or o.get("A") is not None


def files_of(part, objs):
    """Split a part's meshes into files: `<part>.<body>` per fit, `<hair>.hat`, `body_<b>.<area>`; plus the fit table."""
    groups, shared, fits = {}, [], {}
    for o in objs:
        m = TAG.search(o["name"][len(part):])
        t = m.group(1) if m else ""
        if not t:
            shared.append(o)
        elif t[0] == "B":
            bodies = t[1:].split("-")
            key = f"{part}.{bodies[0]}"
            groups.setdefault(key, []).append(o)
            fits.update({b: key for b in bodies})
        else:
            groups.setdefault(part if t == "H" else f"{part}.hat" if t == "W" else f"{part}.{t[1:]}", []).append(o)
    if not groups or (part.startswith("body_") and shared):
        groups[part] = groups.get(part, []) + shared
    else:
        for g in groups.values():
            g += shared
    return groups, fits


def write(path, objs, place):
    mats, P, N, C, A, F = [], [], [], [], [], ([], [])
    off = 0
    for o in objs:
        s = SPECS[o["mat"]]
        if o["mat"] not in mats:
            mats.append(o["mat"])
        p = place(o["P"], o["parent"])
        e = 1e-4  # normals follow the same map as the points
        n = place(o["P"] + o["N"] * e, o["parent"]) - p
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        j = JOINTS.index(o["parent"]) if o["parent"] in JOINTS else 0
        P.append(np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1))  # Z up -> Y up
        N.append(np.column_stack([n[:, 0], n[:, 2], -n[:, 1], np.full(len(p), j / 127)]))
        C.append(np.column_stack([np.clip(o["C"], 0, 1), np.full(len(p), mats.index(o["mat"]) / 255)]))
        A.append(np.zeros(len(p)) if o.get("A") is None else 1 - np.clip(o["A"], 0, 1))
        F[clear(o)].append(o["F"] + off)
        off += len(p)
        del s
    P, N, C = np.vstack(P), np.vstack(N), np.vstack(C)
    opaque = np.vstack(F[0]) if F[0] else np.zeros((0, 3), int)
    faces = np.vstack([opaque, *F[1]]) if F[1] else opaque
    lo, hi = P.min(0), P.max(0)
    mid, half = (lo + hi) / 2, float((hi - lo).max() / 2)
    q = np.zeros((len(P), 4), np.int16)
    q[:, :3] = np.round((P - mid) / half * 32767)
    q[:, 3] = np.round(np.concatenate(A) * 32767)  # transparency
    wide = len(P) > 65535
    blobs = [q.tobytes(), np.round(N * 127).astype(np.int8).tobytes(), np.round(C * 255).astype(np.uint8).tobytes(), faces.astype(np.uint32 if wide else np.uint16).tobytes()]
    views, body = [], b""
    for b in blobs:
        views.append({"buffer": 0, "byteOffset": len(body), "byteLength": len(b)})
        body += b + b"\0" * (-len(b) % 4)
    r5 = lambda v: [round(float(x), 5) for x in v]  # noqa: E731

    def m_of(name):
        s = SPECS[name]
        return {"n": name, "c": r5([*s["rgb"], s["alpha"]]), "s": r5([max(0, 1 - s["rough"]), s["metal"], s["coat"], s["fuzz"]]), "g": 1 if name == "skin" else 0, "e": round(float(s["emit"]), 3)}

    js = {
        "asset": {"version": "2.0", "generator": "crewmap kit2"},
        "buffers": [{"byteLength": len(body)}],
        "bufferViews": views,
        "accessors": [
            {"bufferView": 0, "componentType": 5122, "normalized": True, "count": len(P), "type": "VEC4"},
            {"bufferView": 1, "componentType": 5120, "normalized": True, "count": len(P), "type": "VEC4"},
            {"bufferView": 2, "componentType": 5121, "normalized": True, "count": len(P), "type": "VEC4"},
            {"bufferView": 3, "componentType": 5125 if wide else 5123, "count": int(faces.size), "type": "SCALAR"},
        ],
        "extras": {"opaque": int(opaque.size), "quant": r5([*mid]) + [half], "box": r5([*lo, *hi]), "materials": [m_of(n) for n in mats], **({"wide": True} if wide else {})},
    }
    t = json.dumps(js, separators=(",", ":")).encode()
    t += b" " * (-len(t) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(t) + len(body)) + struct.pack("<II", len(t), 0x4E4F534A) + t + struct.pack("<II", len(body), 0x004E4942) + body)
    return len(faces), len(P)


# the skull and face in head space (pivot at the neck, Blender axes): centre, and the half sizes no hat or hair is squeezed below
SKULL = np.array([0.0, -0.025, 0.227]) * 0.94
BARE = dict(side=0.165, front=0.205, back=0.185, up=0.175)
REACH = 0.40  # further out than any hat


def head_view(ride, objs, rig):
    """Vehicle points in the rider's head space, centred on the skull."""
    from sdf import rot
    k = ride["rider"] / ride["scale"]
    B = rot(0, 0, ride["pose"]["yaw"]) @ rot(ride["pose"]["lean"], 0, 0)
    H = rot(ride["pose"]["head"][0], 0, 0)
    x, y, z = rig["pivots"]["headP"]
    P = np.vstack([o["P"] for o in objs])
    return (((P - np.array(ride["seat"])) / k) @ B - [x, -z, y - rig["hip"]]) @ H - SKULL


def head_fit(Q):
    """
    Room for hats and big hair: the largest box round the skull free of vehicle, as half sizes (side, front, back, up).
    A roof that is open above the head sets no limit there. None when nothing is near.
    """
    lim = dict(BARE)
    out = {k: REACH for k in lim}
    Q = Q[(np.abs(Q) < REACH).all(1) & (Q[:, 2] > 0.045)]  # hats and volume start above the ears
    ax = np.stack([np.abs(Q[:, 0]) / lim["side"], np.where(Q[:, 1] < 0, -Q[:, 1] / lim["front"], Q[:, 1] / lim["back"]), Q[:, 2] / lim["up"]], 1)
    for i in np.argsort(-ax.max(1))[::-1] if len(Q) else []:  # nearest first
        x, y, z = abs(Q[i, 0]), Q[i, 1], Q[i, 2]
        fb = "front" if y < 0 else "back"
        if x >= out["side"] or abs(y) >= out[fb] or z >= out["up"]:
            continue
        k = ("side", fb, "up")[int(ax[i].argmax())]
        out[k] = max(lim[k], float((x, abs(y), z)[int(ax[i].argmax())]) - 0.006)
    r = [round(out[k], 3) for k in ("side", "front", "back", "up")]
    return r if min(r) < REACH else None


def crests(hair):
    """How far a party hat moves along its axis to sit on each hair style, in head space (three.js axes)."""
    from extras import PARTY
    o, axis = PARTY()
    out = {}
    for name, V in hair.items():
        q = V - o
        t = q @ axis
        r = np.linalg.norm(q - np.outer(t, axis), axis=1)
        a = np.arctan2(q[:, 1], q[:, 0])
        ring = (r > 0.055) & (r < 0.092) & (t > -0.12)
        tops = [t[ring & (np.abs(a - c) < 0.4)].max(initial=-0.04) for c in np.linspace(-2.75, 2.75, 8)]
        # the frill rests on the hair; a tall narrow crest (mohawk) lifts it part of the way
        lift = max(float(np.percentile(tops, 45)) - 0.030, float(np.percentile(tops, 62)) - 0.046) * 0.94
        out[name] = [round(float(v), 4) for v in (axis[0] * lift, axis[2] * lift, -axis[1] * lift)]
    return out


def run(cache, out, mods):
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.endswith(".glb"):
            os.remove(os.path.join(out, f))
    hair = {}
    man = {"rig": mods["avatar"].rig(), "covers": mods["avatar"].COVERS, "fits": {}, "avatar": {}, "rides": {}}
    rep = {"parts": {}, "rides": {}}  # for tests and budgets, not bundled
    mods["avatar"].materials()
    mods["cars"].materials()
    size = 0
    for f in sorted(os.listdir(cache)):
        if not f.endswith(".pkl"):
            continue
        part = f[:-4]
        d = pickle.load(open(os.path.join(cache, f), "rb"))
        car = part.startswith("car_")
        groups, fits = files_of(part, d["objs"])
        for key, objs in groups.items():
            path = os.path.join(out, key + ".glb")
            tris, verts = write(path, objs, mods["cars" if car else "avatar"].place)
            size += os.path.getsize(path)
            rep["parts"][key] = {"tris": tris, "verts": verts, "bytes": os.path.getsize(path), "materials": sorted({o["mat"] for o in objs})}
        if fits:
            man["fits"][part] = fits
        slot, pid = part.split("_", 1)
        if slot == "hair":
            cut = [o["P"] for o in d["objs"] if "_Xparty" in o["name"]]  # worn with a party hat instead of the free hair
            hair[pid] = np.vstack(cut or [o["P"] for o in d["objs"] if "_H" in o["name"]])
        elif part == "face_smile":
            hair["none"] = np.vstack([o["P"] for o in d["objs"] if "mid" in o["name"] or "_Bslim" in o["name"]])
        if car:
            ride = dict(d["extra"])
            Q = head_view(ride, d["objs"], man["rig"])
            room = head_fit(Q)
            if room:
                ride["room"] = room
            rep["rides"][pid] = {"gap": round(ride.pop("gap", 0.0), 4), "head": round(float((np.linalg.norm(Q / [0.146, 0.175, 0.16], axis=1)).min()), 3), "parts": [{"n": o["name"].split("_", 2)[2], "min": [round(float(v), 3) for v in o["P"].min(0)], "max": [round(float(v), 3) for v in o["P"].max(0)]} for o in d["objs"]]}
            man["rides"][pid] = ride
        else:
            man["avatar"].setdefault("accessory" if slot == "acc" else slot, []).append(pid)
    for slot in ("hair", "hat", "glasses", "accessory"):
        man["avatar"].setdefault(slot, []).insert(0, "none")
    if "acc_earrings" in "".join(rep["parts"]) and "hat_party" in rep["parts"]:
        man["crest"] = crests(hair)
    with open(os.path.join(out, "manifest.json"), "w", newline="\n") as f:
        json.dump(man, f, indent=1)
        f.write("\n")
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "report.json"), "w", newline="\n") as f:
        json.dump(rep, f, separators=(",", ":"))
        f.write("\n")
    keys = sorted(rep["parts"])
    print(f"PACK_OK {len(keys)} files {size / 1e6:.2f} MB {sum(q['tris'] for q in rep['parts'].values())} tris")
    return keys
