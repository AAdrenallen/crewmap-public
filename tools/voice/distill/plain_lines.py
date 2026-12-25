"""Ordinary guidance without street names, for the "nothing got worse" test: python plain_lines.py OUT.jsonl [SEED COUNT NOT_IN.jsonl]
Every sentence form of a language with drawn numbers; 160 lines per language by default, fixed seed. Never used for teaching."""
import json
import random
import sys
from pathlib import Path

F = {
    "en": (["In {d} metres, turn left.", "In {d} metres, turn right.", "Turn left in {d} metres, then keep right.", "Continue straight for {k} kilometres.", "In {k} kilometres, take exit {x}.", "Take exit {x} on the right.",
            "Keep left at the fork in {d} metres.", "At the roundabout, take the {o} exit.", "In {d} metres, enter the roundabout and take the {o} exit.", "Make a U-turn in {d} metres.", "Your destination is on the left in {d} metres.",
            "You will arrive in {m} minutes.", "Traffic ahead, adding {m} minutes.", "Faster route available, {m} minutes shorter.", "Speed camera in {d} metres.", "The speed limit is {s} kilometres per hour.", "Slow down, {s} zone ahead.",
            "Accident reported {k} kilometres ahead.", "Road work for the next {k} kilometres.", "Merge onto the highway in {d} metres.", "Stay in the right lane for {k} kilometres.", "The next rest area is in {x} kilometres.", "Your friend is {m} minutes behind you.",
            "Rerouting around heavy traffic.", "School zone ahead, slow down.", "Pothole ahead on the right.", "Railroad crossing in {d} metres.", "Icy road ahead, drive carefully."], ["first", "second", "third", "fourth"]),
    "fr": (["Dans {d} mètres, tournez à gauche.", "Dans {d} mètres, tournez à droite.", "Tournez à gauche dans {d} mètres, puis restez à droite.", "Continuez tout droit pendant {k} kilomètres.", "Dans {k} kilomètres, prenez la sortie {x}.", "Prenez la sortie {x} à droite.",
            "Restez à gauche à la bifurcation dans {d} mètres.", "Au rond-point, prenez la {o} sortie.", "Dans {d} mètres, entrez dans le rond-point et prenez la {o} sortie.", "Faites demi-tour dans {d} mètres.", "Votre destination est sur la gauche dans {d} mètres.",
            "Vous arriverez dans {m} minutes.", "Bouchon devant vous, {m} minutes de plus.", "Itinéraire plus rapide disponible, {m} minutes de moins.", "Radar dans {d} mètres.", "La vitesse est limitée à {s} kilomètres à l'heure.", "Ralentissez, zone à {s} devant vous.",
            "Accident signalé à {k} kilomètres.", "Travaux sur les {k} prochains kilomètres.", "Insérez-vous sur l'autoroute dans {d} mètres.", "Restez sur la voie de droite pendant {k} kilomètres.", "La prochaine aire de repos est à {x} kilomètres.", "Votre ami est à {m} minutes derrière vous.",
            "Nouvel itinéraire pour éviter les bouchons.", "Zone scolaire devant vous, ralentissez.", "Nid-de-poule à droite devant vous.", "Passage à niveau dans {d} mètres.", "Route glacée devant vous, soyez prudent."], ["première", "deuxième", "troisième", "quatrième"]),
    "ru": (["Через {d} метров поверните налево.", "Через {d} метров поверните направо.", "Поверните налево через {d} метров, затем держитесь правее.", "Продолжайте прямо {k} километров.", "Через {k} километров съезд {x}.", "Съезд {x} справа.",
            "Держитесь левее на развилке через {d} метров.", "На круговом движении {o} съезд.", "Через {d} метров въезжайте на круговое движение, {o} съезд.", "Развернитесь через {d} метров.", "Место назначения слева через {d} метров.",
            "Вы приедете через {m} минут.", "Впереди пробка, плюс {m} минут.", "Есть маршрут быстрее на {m} минут.", "Камера через {d} метров.", "Ограничение скорости {s} километров в час.", "Сбавьте скорость, впереди зона {s}.",
            "Авария через {k} километров.", "Дорожные работы ближайшие {k} километров.", "Выезжайте на шоссе через {d} метров.", "Держитесь в правой полосе {k} километров.", "До зоны отдыха {x} километров.", "Ваш друг отстаёт на {m} минут.",
            "Маршрут меняется из-за пробки.", "Впереди школа, сбавьте скорость.", "Впереди справа яма.", "Железнодорожный переезд через {d} метров.", "Впереди скользкая дорога, будьте осторожны."], ["первый", "второй", "третий", "четвёртый"]),
}


def main():
    seed, count = (int(sys.argv[2]), int(sys.argv[3])) if len(sys.argv) > 3 else (77, 160); rng = random.Random(seed); rows = []
    used = {json.loads(l)["text"] for l in open(sys.argv[4], encoding="utf-8")} if len(sys.argv) > 4 else set(); prefix = "guide" if seed == 77 else f"g{seed}x"
    for lang, (forms, order) in F.items():
        seen = set(); i = 0
        while len(seen) < count:
            t = forms[i % len(forms)]; i += 1
            s = t.format(d=rng.choice([50, 100, 150, 200, 250, 300, 400, 500, 600, 800]), k=rng.choice([5, 6, 7, 8, 9, 10, 12, 15]), x=rng.choice(list(range(11, 21)) + [25, 30, 35, 38, 42, 47, 56, 64, 79, 86, 90]), m=rng.choice([5, 6, 7, 8, 9, 10, 12, 15, 20]), s=rng.choice([30, 40, 50, 60, 70, 80, 100]), o=rng.choice(order))
            if i > 20000:
                break
            if s in seen or s in used:
                continue
            seen.add(s); rows.append({"id": f"{prefix}{lang}{len(seen):03d}", "lang": lang, "nlang": lang, "text": s, "spoken": s, "name_spoken": s, "plain": True})
    Path(sys.argv[1]).write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8", newline="\n"); print(len(rows))


if __name__ == "__main__":
    main()
