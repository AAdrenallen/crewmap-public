"""The character kit: pivots, materials and the parts of one build."""
import numpy as np

from body import ARM_X, BODIES, ELBOW, HIP_Z, KNEE, LEG_X, SHOULDER_Z, build_body
from common import empty, mat
from head import EX, EZ, IRIS_IN, IRIS_R, IRIS_UP, NECK_Z, build_head
from hair import build_hair
from sdf import ss
import clothes
import extras
from wear import BOTTOMS, GLASSES, HATS, SHOES, TOPS

TOPS = TOPS | clothes.TOPS
BOTTOMS = BOTTOMS | clothes.BOTTOMS
SHOES = SHOES | clothes.SHOES
HATS = HATS | extras.HATS
GLASSES = GLASSES | extras.GLASSES



def materials():
    return dict(
        skin=mat("skin", (0.85, 0.62, 0.45), rough=0.62),
        hair=mat("hair", (0.25, 0.16, 0.10), rough=0.5, fuzz=0.25, double=True),
        hair2=mat("hair2_accent", (1.0, 0.42, 0.42), rough=0.6, fuzz=0.3),
        top=mat("top", (0.36, 0.42, 1.0), rough=0.95, fuzz=0.45),
        top2=mat("top2_trim", (0.95, 0.95, 0.96), rough=0.9, fuzz=0.35),
        bottom=mat("bottom", (0.17, 0.24, 0.44), rough=0.95, fuzz=0.3),
        bottom2=mat("bottom2_stitch", (0.42, 0.22, 0.07), rough=0.8),
        **{f"b_{k}": mat(f"bottom_{k}", (0.17, 0.24, 0.44), rough=r, fuzz=f, coat=c) for k, r, f, c in (("denim", 0.95, 0.25, 0), ("knit", 0.95, 0.5, 0), ("twill", 0.85, 0.2, 0), ("ripstop", 0.8, 0.15, 0), ("tartan", 0.95, 0.4, 0), ("sheen", 0.52, 0.35, 0.12))},
        bottom2t=mat("bottom2_trim", (0.88, 0.88, 0.90), rough=0.85, fuzz=0.2),
        leather=mat("leather", (0.23, 0.11, 0.05), rough=0.55, fuzz=0.1),
        shoeg=mat("shoe_gloss", (0.95, 0.95, 0.95), rough=0.35, coat=0.45),
        shoef=mat("shoe_fur", (0.95, 0.95, 0.95), rough=0.98, fuzz=0.8),
        pink=mat("pink", (0.90, 0.36, 0.42), rough=0.8, fuzz=0.3),
        shoe=mat("shoe", (0.95, 0.95, 0.95), rough=0.62, fuzz=0.1),
        shoe2=mat("shoe2", (0.12, 0.15, 0.2), rough=0.7),
        rubber=mat("rubber", (0.93, 0.92, 0.89), rough=0.75),
        hat=mat("hat", (1.0, 0.42, 0.42), rough=0.95, fuzz=0.45),
        hat2=mat("hat2_trim", (0.93, 0.90, 0.84), rough=0.8, fuzz=0.3),
        hat2a=mat("hat2_accent", (1.0, 0.42, 0.42), rough=0.85, fuzz=0.3),
        hat2f=mat("hat2_fur", (0.95, 0.94, 0.91), rough=0.98, fuzz=0.7),
        hat2g=mat("hat2_gem", (0.90, 0.12, 0.25), rough=0.2, coat=0.9),
        hat2gold=mat("hat2_gold", (1.0, 0.76, 0.33), rough=0.25, metal=1.0),
        bone=mat("hat2_bone", (0.90, 0.85, 0.72), rough=0.6),
        hats=mat("hat_silk", (0.08, 0.08, 0.1), rough=0.55, coat=0.12, fuzz=0.3),
        hatg=mat("hat_gloss", (1.0, 0.42, 0.42), rough=0.4, coat=0.6),
        hatm=mat("hat_metal", (0.7, 0.72, 0.78), rough=0.3, metal=1.0),
        extra=mat("extra", (1.0, 0.42, 0.42), rough=0.92, fuzz=0.35),
        extrag=mat("extra_gloss", (1.0, 0.42, 0.42), rough=0.35, coat=0.5),
        extrah=mat("extra_hair", (0.25, 0.16, 0.10), rough=0.6, fuzz=0.25),
        extrap=mat("extra_pearl", (0.95, 0.92, 0.88), rough=0.35, coat=0.5, fuzz=0.3),
        extral=mat("extra_glow", (1.0, 0.85, 0.4), rough=0.5, emit=0.25),
        extra2=mat("extra2_trim", (0.93, 0.90, 0.84), rough=0.85, fuzz=0.2),
        extra2glow=mat("extra2_glow", (1.0, 0.86, 0.45), rough=0.5, emit=0.6),
        extra2gold=mat("extra2_gold", (1.0, 0.76, 0.33), rough=0.22, metal=1.0),
        extra2ink=mat("extra2_ink", (0.10, 0.06, 0.06), rough=0.7),
        extra2dark=mat("extra2_strap", (0.05, 0.05, 0.06), rough=0.7),
        extra2g=mat("extra2_gloss", (1.0, 0.76, 0.33), rough=0.25, coat=0.7),
        webbing=mat("webbing", (0.10, 0.105, 0.13), rough=0.85, fuzz=0.2),
        trimr=mat("strap_rubber", (0.06, 0.06, 0.07), rough=0.7),
        frameg=mat("brass", (0.95, 0.66, 0.26), rough=0.28, metal=1.0),
        framep=mat("card", (0.95, 0.94, 0.90), rough=0.9),
        hud=mat("hud", (0.35, 1.0, 0.75), rough=0.6, emit=0.9),
        lens_clear=mat("lens_clear", (0.80, 0.92, 1.0), rough=0.1, coat=0.8),
        lens_dark=mat("lens_dark", (0.05, 0.06, 0.09), rough=0.1, coat=1.0),
        lens_mirror=mat("lens_mirror", (0.25, 0.55, 0.95), rough=0.12, coat=1.0),
        lens_tint=mat("lens_tint", (0.30, 0.18, 0.08), rough=0.1, coat=0.9),
        lens_pink=mat("lens_pink", (1.0, 0.32, 0.55), rough=0.1, coat=0.8),
        lens_amber=mat("lens_amber", (1.0, 0.55, 0.08), rough=0.1, coat=0.8),
        lens_red3d=mat("lens_red3d", (0.95, 0.08, 0.08), rough=0.2, coat=0.4),
        lens_blue3d=mat("lens_blue3d", (0.05, 0.65, 0.95), rough=0.2, coat=0.4),
        lens_scout=mat("lens_scout", (0.20, 0.95, 0.60), rough=0.1, coat=0.9),
        lens_neon=mat("lens_neon", (0.20, 1.0, 0.75), rough=0.4, emit=1.0),
        frame=mat("frame", (0.12, 0.10, 0.09), rough=0.35, coat=0.35),
        ink=mat("ink", (0.035, 0.028, 0.035), rough=0.55),
        white=mat("white", (0.97, 0.97, 0.97), rough=0.45),
        shine=mat("shine", (1, 1, 1), rough=0.9, emit=1.0),
        iris=mat("iris", (0.62, 0.33, 0.13), rough=0.6),
        iris2=mat("iris_2", (0.62, 0.33, 0.13), rough=0.6),
        tongue=mat("tongue", (0.86, 0.33, 0.35), rough=0.5),
        metal=mat("metal", (0.80, 0.81, 0.85), rough=0.2, metal=1.0),
        gold=mat("gold", (1.0, 0.76, 0.33), rough=0.2, metal=1.0),
    )


PIVOTS = {}
FITTED = list(BODIES)  # clothes are cut for every body


REST = dict(head=(0, 0.015, NECK_Z), legL=(-LEG_X, 0, HIP_Z), legR=(LEG_X, 0, HIP_Z), armL=(-ARM_X, 0.004, SHOULDER_Z), armR=(ARM_X, 0.004, SHOULDER_Z), skirt=(0, 0, HIP_Z))


def setup(_parts=()):
    """Materials and pivots (kit.ts swings legL/legR/armL/armR and turns headP)."""
    M = materials()
    root = empty("avatar")
    PIVOTS["root"] = root
    for k, at in REST.items():
        PIVOTS[k] = empty("headP" if k == "head" else k, at, root)
    return M


def make(part):
    M = setup()
    slot, pid = part.split("_", 1)
    if slot == "face":
        build_head(pid, "mid", M, PIVOTS["head"], "_Bslim-regular", lashes=0.0)
        build_head(pid, "strong", M, PIVOTS["head"], "_Bbroad", lashes=0.0)
        build_head(pid, "soft", M, PIVOTS["head"], "_Bcurvy", lashes=1.0)
    elif slot == "hair":
        build_hair(pid, M, PIVOTS["head"])
    elif slot == "body":
        build_body(pid, M, PIVOTS)
    elif slot in ("top", "bottom"):
        for bn in FITTED:
            (TOPS if slot == "top" else BOTTOMS)[pid](bn, M, PIVOTS)
    elif pid in extras.FIT_ACC and slot == "acc":
        for bn in FITTED:
            extras.FIT_ACC[pid](bn, M, PIVOTS)
    else:
        {"acc": extras.ACC, "shoes": SHOES, "hat": HATS, "glasses": GLASSES}[slot][pid](M, PIVOTS)
    return {}


LIFT = 0.04  # legs are sculpted short; the shin and thigh grow by this much


STOCK = np.array([1.055, 1.055, 1.02])  # body against head: everything below the neck is this much larger


def place(P, pivot):
    """Sculpt space to the final proportions."""
    P = np.array(P, dtype=np.float64)
    if pivot == "headP":
        return (P - REST["head"]) * HEAD_SCALE + moved("head")
    P[:, 2] += LIFT * ss(0.08, 0.33, P[:, 2]) if pivot in ("legL", "legR") else LIFT
    return P * STOCK


def moved(k):
    """Final position of a pivot."""
    x, y, z = REST[k]
    return (x, y, (z + LIFT) * STOCK[2]) if k == "head" else (x * STOCK[0], y * STOCK[1], (z + LIFT) * STOCK[2])


HEAD_SCALE = 0.94  # heads are sculpted at 1.0; this sets the grown-up proportion for head, hair, hats and glasses


# garments that hide the body under them completely
COVERS = {
    "top": {k: ["torso", "arm"] for k in ("hoodie", "jacket", "sweater")} | {k: ["torso"] for k in ("tee", "jersey")},
    "bottom": {k: ["leg"] for k in ("jeans", "joggers", "cargo", "bootcut", "baggy", "overalls", "flares", "harem", "chinos", "palazzo", "leggings", "skinny")},
}


def rig():
    """The numbers kit.ts poses with, in three.js axes (Y up, front +Z)."""
    knee = KNEE + LIFT * float(ss(0.08, 0.33, KNEE))
    hip, sz = HIP_Z + LIFT, float(STOCK[2])
    names = dict(head="headP", legL="legL", legR="legR", armL="armL", armR="armR", skirt="skirt")
    return {
        "hip": round(hip * sz, 4),
        "skull": [0, 0.2134, 0.0235],
        "eye": [round((EX - IRIS_IN) * HEAD_SCALE, 4), round(moved("head")[2] + (EZ + IRIS_UP - NECK_Z) * HEAD_SCALE, 4), round(IRIS_R * HEAD_SCALE, 4)],
        "knee": [round((knee - hip) * sz, 4), 0, 0.046],
        "elbow": [round((ELBOW - SHOULDER_Z) * sz, 4), 0, 0.035],
        "pivots": {names[k]: [round(p[0], 4), round(p[2], 4), round(-p[1], 4)] for k, p in ((k, moved(k)) for k in REST)},
    }
