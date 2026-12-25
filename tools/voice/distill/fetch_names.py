"""Street names for teaching and testing, from OpenStreetMap (ODbL, © OpenStreetMap contributors) through Overpass.
City centres only by bounding box; names, never addresses. Output stays in .tools (git-ignored).
Run: python fetch_names.py OUT_DIR"""
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

# (language, south, west, north, east): public city bounding boxes
CITIES = {
    "montreal": ("fr", 45.42, -73.75, 45.62, -73.48), "quebec": ("fr", 46.74, -71.40, 46.90, -71.15),
    "gatineau": ("fr", 45.40, -75.80, 45.50, -75.62), "sherbrooke": ("fr", 45.36, -71.98, 45.43, -71.83), "laval": ("fr", 45.52, -73.82, 45.66, -73.62),
    "paris": ("fr", 48.82, 2.25, 48.90, 2.41), "lyon": ("fr", 45.71, 4.79, 45.79, 4.90), "geneve": ("fr", 46.17, 6.10, 46.24, 6.20),
    "toronto": ("en", 43.60, -79.55, 43.80, -79.25), "ottawa": ("en", 45.33, -75.78, 45.45, -75.60), "vancouver": ("en", 49.20, -123.23, 49.31, -123.02),
    "london": ("en", 51.47, -0.20, 51.55, -0.04), "melbourne": ("en", -37.86, 144.90, -37.77, 145.03), "chicago": ("en", 41.83, -87.72, 41.95, -87.60),
    "moscow": ("ru", 55.68, 37.50, 55.82, 37.75), "petersburg": ("ru", 59.87, 30.22, 60.00, 30.45), "kazan": ("ru", 55.74, 49.05, 55.84, 49.25),
    "novosibirsk": ("ru", 54.98, 82.85, 55.08, 83.05), "ekaterinburg": ("ru", 56.79, 60.53, 56.88, 60.68), "nizhny": ("ru", 56.27, 43.90, 56.34, 44.05),
}

ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"]


def main():
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    for rnd in range(12):  # the public servers are often busy: small requests, long pauses, several rounds
        todo = [c for c in CITIES if not (out / f"{c}.json").exists()]
        for i, city in enumerate(todo):
            lang, *bb = CITIES[city]
            q = f'[out:csv(name,highway;false)][timeout:120];way[highway][name]({",".join(map(str, bb))});out;'
            ep = ENDPOINTS[(rnd + i) % len(ENDPOINTS)]
            try:
                req = urllib.request.Request(ep, urllib.parse.urlencode({"data": q}).encode(), {"User-Agent": "street-name-list/1.0"})
                rows = urllib.request.urlopen(req, timeout=150).read().decode("utf-8").splitlines()
                if any("<html" in r or "<!DOCTYPE" in r for r in rows) or len(rows) < 200:
                    raise RuntimeError(f"not a name list ({len(rows)} lines)")
                names = sorted({r.split("\t")[0].strip() for r in rows if r.split("\t")[-1] not in ("footway", "path", "cycleway", "steps", "service", "corridor", "platform")} - {""})
                (out / f"{city}.json").write_text(json.dumps({"lang": lang, "names": names}, ensure_ascii=False, indent=0), encoding="utf-8")
                print(city, lang, len(names), names[:3], flush=True)
            except Exception as e:
                print(rnd, city, e, flush=True)
            time.sleep(15)


if __name__ == "__main__":
    main()
