"""Decides which languages a new pack may speak and prepares its release; publishes nothing.
Every judge must agree (whisper-large-v3 and parakeet-tdt-0.6b-v3; neither was used for teaching). A language passes when
 - held-out names: the phoneme error is lower than today's with 95 % confidence, and no kind of name is surely worse;
 - ordinary guidance: the pack has to PROVE it is no worse: word error at most 0.5 points up, and with 95 % confidence at most
   2 points up. (The first version only looked for proof of harm, which 25 lines can never give, and let a real loss through.)
 - the speaker: similarity to the same voice at most 0.01 down, measured against that voice speaking the languages of the line,
   because the measure drops by 0.3 when one voice merely changes language.
Today = what a line sounds like now: for English the app's own text (app.json), for French and Russian the pack read directly.
Run: python release_pack.py PACK_DIR OUT_DIR ID NEW_NAME RESULT_DIR [RESULT_DIR ...]
Each RESULT_DIR holds today.json, app.json and NEW_NAME.json from evaluate.py or cpu_eval.py (one judge per folder; several
folders of one judge are joined when written as A+B)."""
import hashlib
import json
import shutil
import sys
from pathlib import Path

import numpy as np

LAB = Path("D:/Tools/CrewMap/.tools/voice")
NOTICE = """This voice pack is a Derivative of the Model "Supertonic 3" by Supertone Inc. (https://huggingface.co/Supertone/supertonic-3),
licensed under the BigScience Open RAIL-M License in the file LICENSE. Modified files: text_encoder_names.onnx and
duration_predictor_names.onnx (retrained on the model's own speech, chosen with synthetic speech of Qwen3-TTS, to read street names);
all .onnx files (weights quantised, characters outside Latin and Cyrillic removed); unicode_indexer.json (matches the smaller
character table). friend_voice.json is our own voice style, used with the speaker's consent. Street names for the teaching:
(c) OpenStreetMap contributors, ODbL.
By using this pack you agree to the use restrictions in Attachment A of the LICENSE; anyone you pass it on to must be bound by them too.
"""


def load(dirs, name):
    out = {}
    for d in dirs.split("+"):
        for n in (("today", "app") if name == "today" else (name,)):
            f = Path(d) / f"{n}.json"
            if f.exists():
                out.update({r["id"]: r for r in json.loads(f.read_text(encoding="utf-8"))["rows"]})
    return out


def sim(r):
    return max(r["sims"][r["lang"]], r["sims"][r["nlang"]]) if "sims" in r else None


def gate(old, new):
    out = {}; rng = np.random.default_rng(1)
    for lang in ("en", "fr", "ru"):
        ids = sorted(i for i in old.keys() & new.keys() if old[i]["lang"] == lang); names, plain = [i for i in ids if not old[i]["plain"]], [i for i in ids if old[i]["plain"]]; why, res = [], {}

        def diff(sel, k, n):
            o, w, t = (np.array([x[i][f] for i in sel], float) for x, f in ((old, k), (new, k), (old, n))); boot = [((w - o)[m].sum()) / t[m].sum() for m in (rng.integers(0, len(sel), len(sel)) for _ in range(4000))]
            return [round(100 * float(x), 2) for x in (o.sum() / t.sum(), w.sum() / t.sum(), *np.percentile(boot, [2.5, 97.5]))]
        if names:
            a, b, lo, hi = res["names"] = diff(names, "pe", "pn")
            if hi >= 0:
                why.append(f"names not surely better ({lo:+} to {hi:+} points)")
            for g in sorted({old[i]["nlang"] for i in names}):
                res[f"names_{g}"] = d = diff([i for i in names if old[i]["nlang"] == g], "pe", "pn")
                if d[2] > 0:
                    why.append(f"worse on {g} names")
        if plain:
            a, b, lo, hi = res["guidance_wer"] = diff(plain, "we", "wn")
            if b - a > 0.5 or hi > 2:
                why.append(f"ordinary guidance not shown to be as good ({a} -> {b} %, up to {hi:+} points)")
        if all(sim(x[i]) is not None for i in ids for x in (old, new)):
            res["similarity"] = [round(float(np.mean([sim(x[i]) for i in ids])), 4) for x in (old, new)]
            if res["similarity"][1] - res["similarity"][0] < -0.01:
                why.append("speaker similarity {} -> {}".format(*res["similarity"]))
        out[lang] = {"pass": not why, "why_not": why, **res}
    return out


def main():
    pack, out, pid, name = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4]
    g = {d: gate(load(d, "today"), load(d, name)) for d in sys.argv[5:]}; print(json.dumps(g, indent=1, ensure_ascii=False)); langs = [l for l in ("en", "fr", "ru") if all(x[l]["pass"] and "names" in x[l] and "guidance_wer" in x[l] for x in g.values()) and any("similarity" in x[l] for x in g.values())]
    print("languages that pass with every judge:", langs or "none")
    if not langs:
        return
    out.mkdir(parents=True, exist_ok=True)
    for f in pack.iterdir():
        if f.suffix in (".onnx", ".json") and f.name != "quantize.json":
            shutil.copy(f, out / f.name)
    shutil.copy(LAB / "models/supertonic-3/LICENSE", out / "LICENSE"); (out / "NOTICE.txt").write_text(NOTICE, encoding="utf-8", newline="\n"); (out / "scores.json").write_text(json.dumps(g, indent=1), newline="\n")
    fs = [f for f in sorted(out.iterdir()) if f.name not in ("SHA256SUMS", "scores.json")]; md5 = lambda f: hashlib.md5(f.read_bytes()).hexdigest()
    (out / "SHA256SUMS").write_text("".join(f"{hashlib.sha256(f.read_bytes()).hexdigest()}  {f.name}\n" for f in fs), newline="\n"); tag = f"voice-supertonic-{pid}"
    print(f"\nfor packages/shared/src/voicePackList.ts ({sum(f.stat().st_size for f in fs) / 1e6:.1f} MB):\n  id: '{pid}', dir: 'supertonic-{pid}', langs: {langs}, text: 'shown', nameEncoder: {str((pack / 'text_encoder_names.onnx').exists()).lower()}, url: '.../releases/download/{tag}'")
    for f in fs:
        print(f"    {{ name: '{f.name}', minBytes: {f.stat().st_size}, md5: '{md5(f)}' }},")
    print(f'\nThe owner publishes:\n  gh release create {tag} -R AAdrenallen/crewmap-public --prerelease --title "Supertonic-3 street-name voice pack ({pid})" --notes-file "{out / "NOTICE.txt"}" "{out}"/*')


if __name__ == "__main__":
    main()
