"""Realistic guidance lines from the fetched street names, split so that no test name is ever taught.
The split is by the core of the name ("saint denis" for Rue/Boulevard Saint-Denis, any accent or abbreviation), hashed,
so a name lands on the same side whatever its street type, city or carrier sentence.
Each line: text (what the app is given), spoken (written out: what teacher and judges get), name, name_spoken, lang (the
voice), nlang (the language the name is written in).
Run: python make_lines.py OSM_DIR OUT_DIR"""
import hashlib
import json
import random
import re
import sys
from collections import Counter
from pathlib import Path
from unicodedata import normalize

from num2words import num2words

FR_TYPES = r"rue|avenue|boulevard|chemin|côte|montée|rang|route|autoroute|place|impasse|croissant|promenade|allée|quai|ruelle|voie|cours|pont|square|traverse|passage|terrasse|villa|cité|carré|esplanade|sentier|parc|rond-point|port|porte|galerie|sente|clos|résidence|jardin"
EN_TYPES = r"street|road|avenue|drive|lane|highway|crescent|court|way|circle|parkway|trail|line|boulevard|place|terrace|gate|close|grove|heights|expressway|freeway|bridge|square|park|hill|row|mews|walk|gardens|path|green|alley|parade|quay|esplanade|gardens"
RU_TYPES = r"улица|проспект|переулок|проезд|шоссе|бульвар|набережная|площадь|тупик|аллея|линия|мост|тракт|спуск|дорога|просек|квартал"
FR_SMALL = {"de", "du", "des", "la", "le", "les", "l", "d", "et", "aux", "au", "à", "en", "sur", "sous"}


def core(name):
    t = normalize("NFKD", name.lower())
    t = "".join(c for c in t if not 0x300 <= ord(c) < 0x370).replace("ё", "е")
    t = re.sub(r"\bste?\b[-. ]", lambda m: "sainte " if "e" in m.group(0) else "saint ", t)
    strip = "".join(c for c in normalize("NFKD", f"{FR_TYPES}|{EN_TYPES}") if not 0x300 <= ord(c) < 0x370)
    t = re.sub(rf"\b({strip}|{RU_TYPES}|boul|av|ave|ch|north|south|east|west|nord|sud|est|ouest)\b", " ", t)
    w = [x for x in re.split(r"[^0-9a-zа-я]+", t) if x and x not in FR_SMALL]
    return " ".join(w)


def bucket(name):
    return int(hashlib.sha256(("crewmap-voice:" + core(name)).encode()).hexdigest(), 16) % 100


def part_of(name):
    """test: only for the final score; dev: for choosing methods and settings; train: taught."""
    b = bucket(name)
    return "test" if b < 8 else "dev" if b < 12 else "train"


def usable(n, lang):
    if len(n) > 45 or len(n) < 5 or re.search(r"[()\"/;:<>&,+=_]|\d{3,}", n) or not core(n):
        return False
    if lang == "ru":
        return bool(re.search(rf"\b({RU_TYPES})\b", n, re.I)) and not re.search(r"[a-z]", n, re.I)
    if re.search(r"[а-я]", n, re.I):
        return False
    if lang == "fr":
        return bool(re.match(rf"({FR_TYPES}|\d+e)\b", n, re.I))
    return bool(re.search(rf"\b({EN_TYPES})\b( (North|South|East|West))?$", n, re.I))


# ---- written out for the teacher and the judges
def spoken_name(n, lang):
    if lang == "fr":
        n = re.sub(r"\bSte[-. ]\s?", "Sainte-", n); n = re.sub(r"\bSt[-. ]\s?", "Saint-", n)
        n = re.sub(r"\bBoul\.?(?= )", "boulevard", n, flags=re.I); n = re.sub(r"\bCh\.(?= )", "chemin", n); n = re.sub(r"\bAv\.(?= )", "avenue", n)
        n = re.sub(r"\b1(re|er|ère)\b", lambda m: "premier" if m.group(1) == "er" else "première", n)
        n = re.sub(r"\b(\d+)(e|ème)\b", lambda m: num2words(int(m.group(1)), lang="fr", to="ordinal"), n)
        n = re.sub(r"\b\d+\b", lambda m: num2words(int(m.group(0)), lang="fr"), n)
        if re.match(rf"({FR_TYPES})\b", n, re.I):
            n = n[0].lower() + n[1:]
    elif lang == "en":
        for a, b in (("St", "Street"), ("Rd", "Road"), ("Ave", "Avenue"), ("Dr", "Drive"), ("Blvd", "Boulevard"), ("Cres", "Crescent"), ("Ln", "Lane"), ("Pkwy", "Parkway")):
            n = re.sub(rf"(?<=\w ){a}\b\.?", b, n)
        n = re.sub(r"\bSt\.? (?=[A-Z])", "Saint ", n)
        n = re.sub(r"\b(\d+)(st|nd|rd|th)\b", lambda m: num2words(int(m.group(1)), to="ordinal"), n)
    return n


def ru_acc(n):
    """'улица Ленина' -> 'улицу Ленина', 'Большая Пироговская улица' -> 'Большую Пироговскую улицу' (after 'на')."""
    fem = re.search(r"\b(улица|набережная|площадь|аллея|линия|дорога)\b", n, re.I)
    if not fem:
        return n
    out = []
    for w in n.split():
        l = w.lower()
        if l in ("улица", "аллея", "дорога", "линия"):
            w = {"а": w[:-1] + "у", "я": w[:-1] + "ю"}[w[-1]]
        elif l.endswith("ая"):
            w = w[:-2] + "ую"
        elif l.endswith("яя"):
            w = w[:-2] + "юю"
        elif re.fullmatch(r"\d+-я", l):
            w = w[:-1] + "ю"
        out.append(w)
    return " ".join(out)


ABBR_FR = [(r"\bBoulevard\b", "Boul."), (r"\bChemin\b", "Ch."), (r"\bAvenue\b", "Av."), (r"\bSaint-", "St-"), (r"\bSainte-", "Ste-")]
ABBR_EN = [(r" Street$", " St"), (r" Road$", " Rd"), (r" Avenue$", " Ave"), (r" Drive$", " Dr"), (r" Boulevard$", " Blvd"), (r" Crescent$", " Cres")]


def shorten(n, lang, rng):
    for a, b in ABBR_FR if lang == "fr" else ABBR_EN:
        if rng.random() < 0.6:
            n = re.sub(a, b, n)
    return n


DIST = {"en": ["In 50 metres", "In 100 metres", "In 200 metres", "In 300 metres", "In 400 metres", "In 500 metres", "In 800 metres", "In 1 kilometre", "In 2 kilometres", "In 1.5 kilometres"],
        "fr": ["Dans 50 mètres", "Dans 100 mètres", "Dans 200 mètres", "Dans 300 mètres", "Dans 400 mètres", "Dans 500 mètres", "Dans 800 mètres", "Dans 1 kilomètre", "Dans 2 kilomètres"],
        "ru": ["Через 50 метров", "Через 100 метров", "Через 200 метров", "Через 300 метров", "Через 400 метров", "Через 500 метров", "Через 800 метров", "Через 1 километр", "Через 2 километра"]}
T = {"en": ["{d}, turn left onto {n}.", "{d}, turn right onto {n}.", "Turn left onto {n}.", "Turn right onto {n}.", "Turn right onto {n}, then turn left.", "Continue on {n} for {k} kilometres.", "Continue onto {n}.",
            "Keep left to stay on {n}.", "Keep right toward {n}.", "Take exit {x} toward {n}.", "{d}, take exit {x} for {n}.", "At the roundabout, take the second exit onto {n}.", "Make a U-turn at {n}.", "{n}.",
            "Head north on {n}.", "Merge onto {n}.", "Your destination, {n}, is on the right."],
     "fr": ["{d}, tournez à gauche sur {n}.", "{d}, tournez à droite sur {n}.", "Tournez à gauche sur {n}.", "Tournez à droite sur {n}.", "Tournez à droite sur {n}, puis tournez à gauche.", "Continuez sur {n} pendant {k} kilomètres.",
            "Continuez sur {n}.", "Restez à gauche pour rester sur {n}.", "Prenez la sortie {x} vers {n}.", "{d}, prenez la sortie {x} en direction de {n}.", "Au rond-point, prenez la deuxième sortie sur {n}.", "{n}.", "Allez vers le nord sur {n}.",
            "Votre destination, {n}, est sur la droite."],
     "ru": ["{d} поверните налево на {a}.", "{d} поверните направо на {a}.", "Поверните налево на {a}.", "Поверните направо на {a}.", "Поверните направо на {a}, затем поверните налево.", "Следующая улица: {n}.", "{d} держитесь правее, {n}.",
            "На круговом движении второй съезд на {a}.", "{n}.", "Съезд {x} на {a}.", "Место назначения справа, {n}."]}


def line(name, nlang, lang, rng, plain=False):
    t = rng.choice(T[lang]); d = rng.choice(DIST[lang]); k, x = rng.randint(2, 9), rng.randint(1, 99)
    written = shorten(name, nlang, rng) if nlang != "ru" and rng.random() < (0 if plain else 0.25) else name
    sp = spoken_name(written, nlang)
    f = lambda n: t.format(d=d, k=k, x=x, n=n, a=ru_acc(n) if nlang == "ru" else n)
    up = lambda s: s[0].upper() + s[1:]
    nm = ru_acc(sp) if "{a}" in t and nlang == "ru" else sp
    return {"lang": lang, "nlang": nlang, "full": name, "name": written, "text": up(f(written)), "spoken": up(f(sp)), "name_spoken": nm}


def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    pool = {"en": {}, "fr": {}, "ru": {}}
    for p in sorted(src.glob("*.json")):
        d = json.loads(p.read_text(encoding="utf-8")); can = p.stem in ("montreal", "quebec", "gatineau", "sherbrooke", "laval")
        for n in d["names"]:
            n = normalize("NFC", n)
            if usable(n, d["lang"]):
                pool[d["lang"]].setdefault(n, set()).add("ca" if can else p.stem)
    for part in ("train", "dev", "test"):
        rng = random.Random({"train": 7, "dev": 13, "test": 11}[part]); rows, left = [], {}

        def add(lang, nl, byc, keys):
            for c in keys if part == "train" else keys[:150]:
                for n in rng.sample(byc[c], min(2, len(byc[c]))) if part == "train" else [rng.choice(byc[c])]:
                    rows.append(line(n, nl, lang, rng))

        for nl, names in pool.items():
            byc = {}
            for n in sorted(names):
                if part_of(n) == part:
                    byc.setdefault(core(n), []).append(n)
            keys = sorted(byc); rng.shuffle(keys)
            for lang in ((nl, "en") if nl == "fr" else (nl,)):
                add(lang, nl, byc, keys)
            left[nl] = (byc, keys)
        # Russian and French guidance on Canadian streets: names keep their own language (drawn last, so earlier lines never change)
        for lang, nl in (("ru", "fr"), ("ru", "en"), ("fr", "en")):
            byc, keys = left[nl]; add(lang, nl, byc, rng.sample(keys, min(len(keys), 3500)))
        for i, r in enumerate(rows):
            r["id"] = f"{part}{i:06d}"
        (out / f"{part}.jsonl").write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8", newline="\n")
        print(part, len(rows), dict(Counter((r["lang"], r["nlang"]) for r in rows)))
        for r in rng.sample(rows, 12):
            print("  ", r["lang"], r["text"], "|", r["spoken"])
    c = {p: {core(json.loads(l)["full"]) for l in (out / f"{p}.jsonl").open(encoding="utf-8")} for p in ("train", "dev", "test")}
    assert not c["train"] & c["test"] and not c["train"] & c["dev"] and not c["dev"] & c["test"]


if __name__ == "__main__":
    main()
