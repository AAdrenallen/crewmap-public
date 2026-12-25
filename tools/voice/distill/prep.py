"""Turns the teacher's speech into phoneme labels for training.
  python prep.py names  LINES_DIR           -> names.jsonl: every distinct training name the teacher has to say
  python prep.py labels LINES_DIR TEACH_DIR -> labels.jsonl: phonemes per name, plus lines.jsonl ready for train.py
Label rule: the spelling rules (espeak) when the teacher's audio agrees with them; otherwise what the teacher really said
(Yonge = "young"), if a second take (TEACH_DIR/../take2) says the same; otherwise the name is dropped."""
import hashlib
import json
import os
import random
import re
import sys
from collections import Counter
from pathlib import Path

from bye import bye
from judge import Phones, ed
from make_lines import part_of
from phon import SEP, V, _b

CAP = {"fr": 4500, "en": 3500, "ru": 3500}


def key(r):
    return hashlib.sha256(f"{r['nlang']}:{r['name_spoken'].lower()}".encode()).hexdigest()[:16]


def read(p):
    return [json.loads(l) for l in open(p, encoding="utf-8")]


def write(p, rows):
    Path(p).write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8", newline="\n")


MERGE = [("ː", ""), ("ʲ", ""), ("\u032a", ""), ("ɾ", "t"), ("ɚ", "ə"), ("ɐ", "a"), ("ʌ", "a"), ("ɑ", "a"), ("ɜ", "ə"), ("ᵻ", "ɪ"), ("ɹ", "r"), ("ʁ", "r"), ("ɭ", "l"), ("ɫ", "l"), ("ɡ", "g"), ("æ", "a"), ("œ", "ø"), ("ɵ", "o"), ("ɔ", "o"), ("ɛ", "e"), ("ɪ", "i"), ("ʊ", "u"), ("ɨ", "i"), ("ʂ", "ʃ"), ("ʐ", "ʒ"), ("ɕ", "ʃ")]


def coarse(ph):
    out = []
    for p in ph:
        for a, b in MERGE:
            p = p.replace(a, b)
        out.append(p)
    return out


def tokens(texts, lang, vocab):
    """espeak phones as recogniser tokens (its own training alphabet)."""
    out = []
    for s in _b(lang).phonemize([t if re.search(r"\w", t) else "" for t in texts], separator=SEP, strip=True):
        r = []
        for p in s.replace("|", " ").split():
            for q in (p, p.replace("ː", ""), p.replace("ʲ", ""), p.replace("ʲ", "").replace("ː", "")):
                if q in vocab:
                    r.append(vocab[q]); break
        out.append(r)
    return out


SHARE = {("en", "fr"): 0.26, ("en", "en"): 0.19, ("fr", "fr"): 0.17, ("ru", "ru"): 0.14, ("ru", "fr"): 0.09, ("ru", "en"): 0.06, ("fr", "en"): 0.09}


def mixed(rows, seed=1):
    """Shuffled so that any first N lines hold the groups in SHARE proportions."""
    rng = random.Random(seed); g = {}
    for r in rows:
        g.setdefault((r["lang"], r["nlang"]), []).append(r)
    pos = []
    for k, rs in g.items():
        rng.shuffle(rs); pos += [((i + rng.random()) / SHARE[k], id(r), r) for i, r in enumerate(rs)]
    return [r for _, _, r in sorted(pos, key=lambda x: x[:2])]


def main():
    mode, d = sys.argv[1], Path(sys.argv[2]); rows = read(d / "train.jsonl")
    if mode == "names":
        rng = random.Random(5); names, n = {}, Counter(); rng.shuffle(rows)
        for r in rows:
            k = key(r)
            assert part_of(r["full"]) == "train"
            if k not in names and n[r["nlang"]] < CAP[r["nlang"]]:
                names[k] = {"key": k, "nlang": r["nlang"], "say": r["name_spoken"][0].upper() + r["name_spoken"][1:] + "."}; n[r["nlang"]] += 1
        write(d / "names.jsonl", names.values()); print(n)
        return
    import soundfile as sf
    t = Path(sys.argv[3]); ph = Phones(); names = {r["key"]: r for r in read(d / "names.jsonl") if (t / f"{r['key']}.wav").exists()}
    ks = list(names)
    hear = lambda folder, ks: dict(zip(ks, ph.read([sf.read(folder / f"{k}.wav", dtype="float32")[0] for k in ks], 16000))) if ks else {}
    t1 = hear(t, ks); take2 = t.parent / "take2"; t2 = hear(take2, [k for k in ks if (take2 / f"{k}.wav").exists()])
    lab, st, again = {}, Counter(), []
    sym = lambda ids: coarse([ph.inv[i] for i in ids])
    for l in ("en", "fr", "ru"):
        kl = [k for k in ks if names[k]["nlang"] == l]
        for k, e in zip(kl, tokens([names[k]["say"] for k in kl], l, ph.vocab)):
            a = t1[k]; dist = lambda x, y: ed(sym(x), sym(y)) / max(1, len(x))
            if e and dist(e, a) <= 0.2:
                lab[k] = e; st[l, "rules"] += 1
            elif k in t2 and a and dist(a, t2[k]) <= 0.2:
                lab[k] = a; st[l, "teacher"] += 1
            else:
                st[l, "dropped" if k in t2 else "second take"] += 1
                if k not in t2:
                    again.append(names[k])
    write(d / "again.jsonl", again); print(dict(st), "->", len(again), "names for a second take")
    out = []
    for r in rows:
        k = key(r)
        if k not in lab:
            continue
        i = r["spoken"].lower().find(r["name_spoken"].lower())
        if i < 0:
            continue
        out.append({"id": r["id"], "lang": r["lang"], "nlang": r["nlang"], "text": r["text"], "spoken": r["spoken"], "shown": r["name"], "said": r["name_spoken"], "pre": r["spoken"][:i], "suf": r["spoken"][i + len(r["name_spoken"]):], "name": lab[k]})
    for l in ("en", "fr", "ru"):
        rs = [r for r in out if r["lang"] == l]
        for f in ("pre", "suf"):
            for r, x in zip(rs, tokens([r[f] for r in rs], l, ph.vocab)):
                r[f] = x
    out = mixed(out); write(d / "lines.jsonl", out); print(len(out), "lines", Counter((r["lang"], r["nlang"]) for r in out))


if __name__ == "__main__":
    main(); bye(0)
