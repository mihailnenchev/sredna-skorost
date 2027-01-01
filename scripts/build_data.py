#!/usr/bin/env python3
"""
Builds the data the app ships with and downloads at start:

  data.json     sections + cameras, fetched by the app from the website
  sections.js   the same sections, bundled as the offline default
  cameras.js    the same cameras, bundled as the offline default

Sources
  Sections: SrednaBG project, backend/data/zones.json (MIT License).
  Cameras:  OpenStreetMap nodes tagged highway=speed_camera in the Geofabrik
            extract for Bulgaria ((c) OpenStreetMap contributors, ODbL).

Usage: build_data.py [--zones FILE] [--pbf FILE] [--keep-cameras]
Without --zones / --pbf the files are downloaded. --keep-cameras reuses the
cameras already in data.json (for when the OSM extract cannot be fetched).
Every record is validated; on any doubt the script exits non-zero and writes nothing.
"""
import argparse
import json
import math
import os
import re
import sys
import tempfile
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
ZONES_URL = "https://raw.githubusercontent.com/demosten-com/SrednaBG/HEAD/backend/data/zones.json"
PBF_URL = "https://download.geofabrik.de/europe/bulgaria-latest.osm.pbf"
BG = (41.2, 44.25, 22.3, 28.65)   # lat min, lat max, lon min, lon max
VEHICLES = ("car", "truck", "bus", "motorcycle")
CAM_SOURCE = "osm-geofabrik-bulgaria"


def die(msg):
    sys.exit("build_data: " + msg)


def hav(a, b):
    r = math.radians
    h = math.sin(r(b[0] - a[0]) / 2) ** 2 + math.cos(r(a[0])) * math.cos(r(b[0])) * math.sin(r(b[1] - a[1]) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def bearing(a, b):
    r = math.radians
    y = math.sin(r(b[1] - a[1])) * math.cos(r(b[0]))
    x = math.cos(r(a[0])) * math.sin(r(b[0])) - math.sin(r(a[0])) * math.cos(r(b[0])) * math.cos(r(b[1] - a[1]))
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def in_bg(lat, lon):
    return BG[0] <= lat <= BG[1] and BG[2] <= lon <= BG[3]


def clean(text):
    """Names are shown in the app: keep them short and free of markup."""
    text = re.sub(r"[<>\"'`\\\x00-\x1f]", "", str(text)).strip()
    if not text or len(text) > 80:
        die(f"bad name: {text!r}")
    return text


def simplify(line, tol=40.0):
    """Douglas-Peucker in metres: keeps the shape for drawing with far fewer points."""
    if len(line) < 3:
        return line
    a, b = line[0], line[-1]
    k = math.cos(math.radians(a[0])) * 111320.0
    ax, ay, bx, by = a[1] * k, a[0] * 111320.0, b[1] * k, b[0] * 111320.0
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    worst, at = 0.0, 0
    for i in range(1, len(line) - 1):
        px, py = line[i][1] * k, line[i][0] * 111320.0
        u = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2)) if l2 else 0.0
        d = math.hypot(px - ax - u * dx, py - ay - u * dy)
        if d > worst:
            worst, at = d, i
    if worst <= tol:
        return [a, b]
    return simplify(line[:at + 1], tol)[:-1] + simplify(line[at:], tol)


def latin(z):
    """English name from the source's own transliteration, or None when it has none."""
    try:
        parts = [z["road_latin"], z["start"]["settlement_latin"], z["end"]["settlement_latin"]]
        if not all(isinstance(p, str) and re.fullmatch(r"[A-Za-z0-9 .,()/+-]{1,60}", p) for p in parts):
            return None
        return f"{parts[0]}: {parts[1]} → {parts[2]}"
    except (KeyError, TypeError):
        return None


def sections(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    version = str(data["version"])[:10]
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", version):
        die("bad zones version")
    out, seen = [], set()
    for z in data["zones"]:
        zid = str(z["id"])
        if not re.fullmatch(r"[a-z0-9-]{3,40}", zid) or zid in seen:
            die(f"bad or duplicate id: {zid!r}")
        seen.add(zid)
        s = (float(z["start"]["lat"]), float(z["start"]["lng"]))
        e = (float(z["end"]["lat"]), float(z["end"]["lng"]))
        if not (in_bg(*s) and in_bg(*e)):
            die(f"{zid}: outside Bulgaria")
        dist = int(z["distance_m"])
        line = [(float(p[0]), float(p[1])) for p in z["centerline"]]
        if len(line) < 2 or hav(line[0], s) > 30 or hav(line[-1], e) > 30:
            die(f"{zid}: centerline does not join the cameras")
        length = sum(hav(line[i], line[i + 1]) for i in range(len(line) - 1))
        if not 300 <= dist <= 80000 or abs(length - dist) > max(150, 0.02 * dist):
            die(f"{zid}: length {dist} disagrees with geometry {length:.0f}")
        ahead = line[-1]
        for p in line[1:]:
            ahead = p
            if hav(line[0], p) >= 150:
                break
        limits = {}
        for v in VEHICLES:
            n = int(z["speed_limits"][v])
            if not 30 <= n <= 140:
                die(f"{zid}: bad limit {n}")
            limits[v] = n
        flat = [round(c, 5) for p in simplify(line) for c in p]
        en = latin(z)
        out.append({
            **({"en": en} if en else {}), "line": flat,
            "id": "b-" + zid,
            "name": f"{clean(z['road'])}: {clean(z['start']['settlement'])} → {clean(z['end']['settlement'])}",
            "limit": limits["car"], "limits": limits,
            "from": {"lat": s[0], "lon": s[1]}, "to": {"lat": e[0], "lon": e[1]},
            "len": dist, "brg": round(bearing(line[0], ahead)), "tol": 70, "src": "builtin",
        })
    if not 40 <= len(out) <= 600:
        die(f"unexpected number of sections: {len(out)}")
    return version, out


def cameras(pbf):
    import osmium

    found, stats = [], {"nodes": 0, "with_maxspeed": 0, "with_direction": 0, "enforcement_relations": {}}

    class Handler(osmium.SimpleHandler):
        def node(self, n):
            if n.tags.get("highway") != "speed_camera" or not n.location.valid():
                return
            lat, lon = round(n.location.lat, 5), round(n.location.lon, 5)
            if not in_bg(lat, lon):
                return
            m = re.fullmatch(r"(\d{2,3})(?:\s*km/h)?", n.tags.get("maxspeed", "").strip(), re.I)
            limit = int(m.group(1)) if m and 20 <= int(m.group(1)) <= 140 else 0
            stats["nodes"] += 1
            stats["with_maxspeed"] += 1 if limit else 0
            stats["with_direction"] += 1 if (n.tags.get("direction") or n.tags.get("camera:direction")) else 0
            found.append([lat, lon, limit])

        def relation(self, r):
            if r.tags.get("type") == "enforcement":
                kind = r.tags.get("enforcement", "?")
                stats["enforcement_relations"][kind] = stats["enforcement_relations"].get(kind, 0) + 1

    Handler().apply_file(pbf)
    found.sort()
    if not 50 <= len(found) <= 5000:
        die(f"unexpected number of cameras: {len(found)}")
    return found, stats


def fetch(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "sredna-skorost-data-build"})
    with urllib.request.urlopen(req, timeout=300) as r, open(dest, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)


def js(name, value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--zones")
    ap.add_argument("--pbf")
    ap.add_argument("--keep-cameras", action="store_true")
    args = ap.parse_args()
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    data_path = os.path.join(ROOT, "data.json")
    old = json.load(open(data_path, encoding="utf-8")) if os.path.exists(data_path) else {}

    with tempfile.TemporaryDirectory() as tmp:
        zones = args.zones or os.path.join(tmp, "zones.json")
        if not args.zones:
            fetch(ZONES_URL, zones)
        sec_version, secs = sections(zones)

        if args.keep_cameras:
            cams, cam_version, stats = old["cameras"], old["camerasVersion"], old.get("cameraStats", {})
            source = old.get("camerasSource", "")
        else:
            pbf = args.pbf or os.path.join(tmp, "bulgaria.osm.pbf")
            if not args.pbf:
                fetch(PBF_URL, pbf)
            cams, stats = cameras(pbf)
            cam_version = today
            source = CAM_SOURCE

    # A sudden large drop usually means a broken source, not real change
    if old and len(secs) < 0.7 * len(old.get("sections", [])):
        die("sections dropped by more than 30%")
    # Compared only against a list from the same source: the first list came from a bounding box that included neighbours
    print(f"sections {len(secs)}, cameras {len(cams)}, stats {stats}")
    if old.get("camerasSource") == CAM_SOURCE and len(cams) < 0.7 * len(old.get("cameras", [])):
        die("cameras dropped by more than 30%")

    data = {"sectionsVersion": sec_version, "camerasVersion": cam_version, "sections": secs, "cameras": cams, "cameraStats": stats, "camerasSource": source}
    if old and all(old.get(k) == data[k] for k in ("sections", "cameras", "sectionsVersion")):
        print("no change")
        return
    with open(data_path, "w", encoding="utf-8") as f:
        f.write(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n")
    with open(os.path.join(ROOT, "sections.js"), "w", encoding="utf-8") as f:
        f.write(
            "// Вградени отсечки за контрол на средна скорост в България.\n"
            f"// Източник: проектът SrednaBG, backend/data/zones.json, версия {sec_version}\n"
            "// https://github.com/demosten-com/SrednaBG  (MIT License, Copyright (c) 2026 SrednaBG Contributors)\n"
            "// Координатите, дължините и ограниченията са на този проект, не са официална публикация.\n"
            "// Файлът се генерира от scripts/build_data.py; не се редактира на ръка.\n"
            f"const BUILTIN_VERSION = {json.dumps(sec_version)};\n"
            "const BUILTIN_SECTIONS = " + js("s", secs).replace('},{"id"', '},\n{"id"') + ";\n"
            "if (typeof module !== 'undefined') module.exports = { BUILTIN_SECTIONS, BUILTIN_VERSION };\n")
    with open(os.path.join(ROOT, "cameras.js"), "w", encoding="utf-8") as f:
        f.write(
            "// Стационарни камери за скорост в България.\n"
            "// Данни: (c) OpenStreetMap contributors, лиценз ODbL (https://www.openstreetmap.org/copyright), таг highway=speed_camera.\n"
            "// Всеки запис е [ширина, дължина, ограничение км/ч или 0, ако не е посочено].\n"
            "// Файлът се генерира от scripts/build_data.py; не се редактира на ръка.\n"
            f"const CAMERAS_VERSION = {json.dumps(cam_version)};\n"
            "const CAMERAS = " + js("c", cams) + ";\n"
            "if (typeof module !== 'undefined') module.exports = { CAMERAS, CAMERAS_VERSION };\n")
    print(f"sections {len(secs)} ({sec_version}), cameras {len(cams)} ({cam_version}), stats {stats}")


if __name__ == "__main__":
    main()
