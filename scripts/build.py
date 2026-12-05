#!/usr/bin/env python3
"""Baut die Daten fuer den inoffiziellen MVB-Netzplan Magdeburg.

Quellen:
  - Fahrplan: GTFS-Datensatz Nahverkehr von gtfs.de (DELFI e.V.), CC BY 4.0
  - Linienverlaeufe: OpenStreetMap ueber die Overpass-API, ODbL

Ergebnis: JSON-Dateien unter site/data/, die die Webseite laedt.
Nur Standardbibliothek, laeuft ab Python 3.9.

Aufruf:
  python3 scripts/build.py                 # laedt den Fahrplan neu
  python3 scripts/build.py --gtfs pfad.zip # benutzt eine vorhandene Datei
  python3 scripts/build.py --osm           # holt auch die Linienverlaeufe neu
"""
import argparse
import collections
import csv
import datetime as dt
import io
import math
import json
import os
import shutil
import statistics
import sys
import time
import urllib.parse
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "data")
GTFS_URL = "https://download.gtfs.de/germany/nv_free/latest.zip"
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
AGENCY_ID_HINT = "Magdeburger Verkehrsbetriebe"
UA = "mvb-netzplan-build/1.0 (inoffizieller Netzplan)"
DAYS_AHEAD = 14  # so viele Tage Fahrplan ab heute werden ausgegeben

# Zeitfenster fuer die Taktangabe: (Kennung, Anzeigename, von Minute, bis Minute)
BANDS = [
    ("frueh", "04–06 Uhr", 4 * 60, 6 * 60),
    ("hvz1", "06–09 Uhr", 6 * 60, 9 * 60),
    ("tag", "09–14 Uhr", 9 * 60, 14 * 60),
    ("hvz2", "14–18 Uhr", 14 * 60, 18 * 60),
    ("abend", "18–21 Uhr", 18 * 60, 21 * 60),
    ("spaet", "21–24 Uhr", 21 * 60, 24 * 60),
    ("nacht", "00–04 Uhr", 24 * 60, 28 * 60),
]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def http_get(url, data=None, timeout=600):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
    return urllib.request.urlopen(req, timeout=timeout)


def download_gtfs(path):
    log("Lade Fahrplan", GTFS_URL)
    with http_get(GTFS_URL) as r, open(path, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    log("  ", os.path.getsize(path), "Bytes")


def reader(z, name):
    return csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8-sig"))


def to_min(t):
    """'25:13:00' -> 1513 (Minuten nach Mitternacht des Betriebstags)."""
    h, m, _ = t.split(":")
    return int(h) * 60 + int(m)


def op_min(m, cutoff=240):
    """Uhrzeit auf den Betriebstag 04:00–28:00 legen.

    Der Datensatz fuehrt Nachtfahrten teils als 00:15 eines eigenen Verkehrstags statt
    als 24:15 des Vortags; fuer Takt und Betriebszeit zaehlen beide als Nacht.
    Nachtlinien bekommen cutoff=720, damit ihre letzte Fahrt um 04:15 nicht als erste gilt."""
    t = m % 1440
    return t + 1440 if t < cutoff else t


def short_name(name):
    """'Magdeburg, Hasselbachplatz (Tram/Bus)' -> 'Hasselbachplatz'."""
    for p in ("Magdeburg, ", "Magdeburg "):
        if name.startswith(p):
            name = name[len(p):]
            break
    name = name.replace(" (Magdeburg)", "")
    for suffix in (" (Tram/Bus)", " (Tram)", " (Bus)"):
        if name.endswith(suffix):
            name = name[: -len(suffix)]
    return name


def load_gtfs(path):
    z = zipfile.ZipFile(path)
    agencies = [a for a in reader(z, "agency.txt") if AGENCY_ID_HINT in a["agency_name"]]
    if len(agencies) != 1:
        raise SystemExit("MVB im Fahrplan nicht eindeutig gefunden: %r" % agencies)
    agency_id = agencies[0]["agency_id"]

    routes = {r["route_id"]: r for r in reader(z, "routes.txt") if r["agency_id"] == agency_id}
    trips = {}
    for t in reader(z, "trips.txt"):
        if t["route_id"] in routes:
            trips[t["trip_id"]] = t
    log("MVB: %d Routen, %d Fahrten" % (len(routes), len(trips)))

    # stop_times als Datenstrom: 47 Mio. Zeilen, nur MVB-Fahrten werden zerlegt
    st = collections.defaultdict(list)
    with z.open("stop_times.txt") as raw:
        f = io.TextIOWrapper(raw, "utf-8-sig")
        header = next(csv.reader([f.readline()]))
        idx = {k: i for i, k in enumerate(header)}
        n = 0
        for line in f:
            n += 1
            tid = line.split(",", 1)[0]
            if tid not in trips:
                continue
            row = next(csv.reader([line]))
            st[tid].append((
                int(row[idx["stop_sequence"]]),
                to_min(row[idx["departure_time"]] or row[idx["arrival_time"]]),
                row[idx["stop_id"]],
                row[idx["stop_headsign"]] if "stop_headsign" in idx else "",
            ))
    log("stop_times: %d Zeilen gelesen, %d MVB-Fahrten mit Halten" % (n, len(st)))
    for v in st.values():
        v.sort()

    used = {s[2] for v in st.values() for s in v}
    stops_all = {}
    parents = set()
    for s in reader(z, "stops.txt"):
        if s["stop_id"] in used:
            stops_all[s["stop_id"]] = s
            if s["parent_station"]:
                parents.add(s["parent_station"])
    for s in reader(z, "stops.txt"):
        if s["stop_id"] in parents:
            stops_all[s["stop_id"]] = s

    services = collections.defaultdict(set)
    sids = {t["service_id"] for t in trips.values()}
    for c in reader(z, "calendar.txt"):
        if c["service_id"] not in sids:
            continue
        d = dt.datetime.strptime(c["start_date"], "%Y%m%d").date()
        end = dt.datetime.strptime(c["end_date"], "%Y%m%d").date()
        days = [c[k] == "1" for k in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")]
        while d <= end:
            if days[d.weekday()]:
                services[c["service_id"]].add(d)
            d += dt.timedelta(days=1)
    for c in reader(z, "calendar_dates.txt"):
        if c["service_id"] not in sids:
            continue
        d = dt.datetime.strptime(c["date"], "%Y%m%d").date()
        if c["exception_type"] == "1":
            services[c["service_id"]].add(d)
        else:
            services[c["service_id"]].discard(d)

    feed = next(reader(z, "feed_info.txt"), {})
    return routes, trips, st, stops_all, services, feed


OSM_CACHE = os.path.join(ROOT, "cache", "osm.json")
OSM_MAX_AGE_DAYS = 7  # Overpass bittet um sparsame automatische Nutzung


def overpass_query():
    sel = 'rel(area.a)["type"="route"]["route"~"^(tram|bus)$"]["ref"~"^N?[0-9]{1,2}$"]'
    return ('[out:json][timeout:180];area["name"="Magdeburg"]["admin_level"="6"]->.a;'
            '(' + sel + '["operator"~"Magdeburger Verkehrsbetriebe"];' + sel + '[!"operator"];)->.r;'
            '.r out body;way(r.r);out geom;')


def fetch_overpass():
    """Rohantwort von Overpass, mit Wartepausen; None bei Misserfolg."""
    body = urllib.parse.urlencode({"data": overpass_query()}).encode()
    wait = 30
    for attempt in range(3):
        for url in OVERPASS_URLS:
            try:
                log("Lade Linienverlaeufe", url)
                with http_get(url, data=body, timeout=240) as r:
                    data = json.load(r)  # HTML-Fehlerseiten (auch mit HTTP 200) scheitern hier
                if not any(e["type"] == "relation" for e in data.get("elements", [])):
                    raise ValueError("Antwort ohne Linien")
                return data
            except Exception as e:
                log("  fehlgeschlagen:", str(e)[:200])
        if attempt < 2:
            log("  warte %d s" % wait)
            time.sleep(wait)
            wait *= 2
    return None


def overpass_ways(refs, force=False):
    """Linienverlaeufe: {(ref, 'tram'|'bus'): [way_id, ...]}, {way_id: coords}.

    Nutzt den Zwischenstand in cache/osm.json, solange er juenger als eine Woche ist.
    Scheitert die Abfrage, bleibt der alte Stand; fehlt auch der, werden Linien
    als Verbindung der Haltestellen gezeichnet."""
    cache = None
    if os.path.exists(OSM_CACHE):
        cache = json.load(open(OSM_CACHE))
        age = dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(cache["fetched"])
        if not force and age.days < OSM_MAX_AGE_DAYS:
            log("Linienverlaeufe aus Zwischenstand vom", cache["fetched"])
            return _from_cache(cache, refs)
    data = fetch_overpass()
    if data is None:
        if cache:
            log("WARNUNG: Overpass nicht erreichbar, benutze Zwischenstand vom", cache["fetched"])
            return _from_cache(cache, refs)
        log("WARNUNG: keine Linienverlaeufe, Linien werden als Verbindung der Haltestellen gezeichnet")
        return {}, {}
    by_line, ways = _parse_overpass(data, refs)
    os.makedirs(os.path.dirname(OSM_CACHE), exist_ok=True)
    with open(OSM_CACHE, "w") as f:
        json.dump({"fetched": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                   "lines": {"%s|%s" % k: v for k, v in by_line.items()},
                   "ways": {str(k): v for k, v in ways.items()}}, f, separators=(",", ":"))
    return by_line, ways


def _from_cache(cache, refs):
    by_line = {tuple(k.split("|")): v for k, v in cache["lines"].items() if k.split("|")[0] in refs}
    used = {w for v in by_line.values() for w in v}
    return by_line, {w: cache["ways"][str(w)] for w in used}


def _parse_overpass(data, refs):
    ways = {}
    rels = []
    for e in data["elements"]:
        if e["type"] == "way" and "geometry" in e:
            ways[e["id"]] = [[round(p["lat"], 5), round(p["lon"], 5)] for p in e["geometry"]]
        elif e["type"] == "relation":
            rels.append(e)

    by_line = collections.defaultdict(list)
    for rel in rels:
        t = rel.get("tags", {})
        ref, mode = t.get("ref", ""), t.get("route")
        op = t.get("operator", "")
        if ref not in refs or (op and AGENCY_ID_HINT not in op):
            continue
        for m in rel.get("members", []):
            if m["type"] == "way" and m["ref"] in ways and m.get("role", "") in ("", "forward", "backward"):
                if m["ref"] not in by_line[(ref, mode)]:
                    by_line[(ref, mode)].append(m["ref"])
    used = {w for v in by_line.values() for w in v}
    log("OSM: %d Linien mit Verlauf, %d Wegstuecke" % (len(by_line), len(used)))
    return dict(by_line), {w: ways[w] for w in used}


# Plan: Die dichte Innenstadt wird vor LOOM gedehnt, damit dort Namen in lesbarer Groesse Platz haben.
PLAN_CENTER = (52.13155, 11.63667)  # Alter Markt
PLAN_SPREAD = 0.5                   # r' = R * (r/R)^p; 1 = unverzerrt, kleiner = Mitte staerker gedehnt
PLAN_STATION_TEXT = 100             # transitmap --station-label-textsize (Vorgabe 60)
PLAN_LINE_TEXT = 66                 # transitmap --line-label-textsize (Vorgabe 40)


def spread_center(points, center=PLAN_CENTER, p=PLAN_SPREAD):
    """Radiale Verzerrung um center: der aeusserste Punkt bleibt, die Mitte wird gedehnt."""
    kx = math.cos(math.radians(center[0])) * 111.32
    ky = 110.57
    xy = {k: ((lon - center[1]) * kx, (lat - center[0]) * ky) for k, (lat, lon) in points.items()}
    R = max((math.hypot(x, y) for x, y in xy.values()), default=0) or 1
    out = {}
    for k, (x, y) in xy.items():
        d = math.hypot(x, y)
        f = R * (d / R) ** p / d if d > 0 else 1
        out[k] = (center[0] + y * f / ky, center[1] + x * f / kx)
    return out


def write_loom_gtfs(out_dir, kind, routes, trips, st, station_of, stations, services, window, colors):
    """Kleiner GTFS-Ordner fuer LOOM: nur Tages- oder nur Nachtlinien, Steige durch ihre
    Station ersetzt (sonst zeichnet LOOM weit auseinanderliegende Steige doppelt)."""
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir)

    def keep_line(name, days):
        if kind == "night":
            return name.startswith("N")
        return not name.startswith("N") and len(days) >= 5  # Sonderlinien mit einzelnen Fahrtagen weglassen

    line_days = collections.defaultdict(set)
    for t in trips.values():
        line_days[routes[t["route_id"]]["route_short_name"]].update(services.get(t["service_id"], set()) & window)
    rids = {rid for rid, r in routes.items() if keep_line(r["route_short_name"], line_days[r["route_short_name"]])}

    def w(name, header, rows):
        with open(os.path.join(out_dir, name), "w", newline="", encoding="utf-8") as f:
            c = csv.writer(f)
            c.writerow(header)
            c.writerows(rows)

    w("agency.txt", ["agency_id", "agency_name", "agency_url", "agency_timezone"],
      [["mvb", "MVB (inoffiziell)", "https://example.invalid", "Europe/Berlin"]])
    w("routes.txt", ["route_id", "agency_id", "route_short_name", "route_type", "route_color", "route_text_color"],
      [[rid, "mvb", r["route_short_name"], r["route_type"],
        colors.get(r["route_short_name"], "#78858a").lstrip("#"), "ffffff"] for rid, r in routes.items() if rid in rids])
    tr = [t for tid, t in trips.items() if t["route_id"] in rids and tid in st
          and services.get(t["service_id"], set()) & window]
    w("trips.txt", ["route_id", "service_id", "trip_id"], [[t["route_id"], t["service_id"], t["trip_id"]] for t in tr])
    hms = lambda m: "%02d:%02d:00" % (m // 60, m % 60)
    rows, used = [], set()
    for t in tr:
        last = None
        for seq, m, sid, _ in st[t["trip_id"]]:
            s = station_of(sid)
            if s == last:
                continue  # zwei Steige derselben Station hintereinander
            last = s
            used.add(s)
            rows.append([t["trip_id"], hms(m), hms(m), s, seq])
    w("stop_times.txt", ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"], rows)
    short = json.load(open(os.path.join(ROOT, "site", "assets", "plan-short-names.json"), encoding="utf-8"))
    names = {stations[k]["n"] for k in stations}
    stale = [n for n in short if not n.startswith("_") and n not in names]
    if stale:
        log("WARNUNG: plan-short-names.json nennt unbekannte Haltestellen:", stale)
    pos = spread_center({k: (stations[k]["lat"], stations[k]["lon"]) for k in used})
    w("stops.txt", ["stop_id", "stop_name", "stop_lat", "stop_lon"],
      [[k, short.get(stations[k]["n"], stations[k]["n"]), "%.6f" % pos[k][0], "%.6f" % pos[k][1]] for k in sorted(used)])
    sids = {t["service_id"] for t in tr}
    w("calendar_dates.txt", ["service_id", "date", "exception_type"],
      [[sid, d.strftime("%Y%m%d"), 1] for sid in sorted(sids) for d in sorted(services[sid] & window)])
    log("LOOM-Eingabe %s: %d Routen, %d Fahrten, %d Stationen" % (kind, len(rids), len(tr), len(used)))


def run_loom(gtfs_dir, svg_path, loom_bin):
    """gtfs2graph | topo | loom | octi | transitmap. Gibt True bei Erfolg zurueck."""
    import subprocess
    b = lambda n: os.path.join(loom_bin, n)
    steps = [[b("gtfs2graph"), "-m", "tram,bus", gtfs_dir], [b("topo")], [b("loom")],
             [b("octi"), "-g", "75%"],  # ohne -g fuehrte octi Linie 56 als Achteck um das Netz
             [b("transitmap"), "-l", "--line-width", "14", "--line-spacing", "4",
              "--station-label-textsize", str(PLAN_STATION_TEXT), "--line-label-textsize", str(PLAN_LINE_TEXT)]]
    data = None
    for cmd in steps:
        p = subprocess.run(cmd, input=data, capture_output=True, timeout=900)
        if p.returncode != 0 or not p.stdout:
            log("WARNUNG: %s scheiterte (%d): %s" % (os.path.basename(cmd[0]), p.returncode, p.stderr.decode()[-400:]))
            return False
        data = p.stdout
    with open(svg_path, "wb") as f:
        f.write(data)
    log("Plan geschrieben:", svg_path, len(data), "Bytes")
    return True


def pick_ref_dates(services, start):
    """Je ein Stichtag Mo–Fr, Sa, So im gueltigen Zeitraum (fuer die Taktangabe)."""
    alld = sorted({d for v in services.values() for d in v if d >= start})
    out = {}
    for d in alld:
        k = "wk" if d.weekday() < 5 else ("sa" if d.weekday() == 5 else "su")
        # Mo–Fr: lieber Di–Do, das sind die regulaersten Tage
        if k == "wk" and d.weekday() not in (1, 2, 3) and any(x.weekday() in (1, 2, 3) for x in alld):
            continue
        out.setdefault(k, d)
    return out


def headway(times):
    if len(times) < 2:
        return None
    gaps = [b - a for a, b in zip(times, times[1:]) if b > a]
    return round(statistics.median(gaps)) if gaps else None


def build(gtfs_path, force_osm=False, loom_bin=None):
    routes, trips, st, stops_all, services, feed = load_gtfs(gtfs_path)
    today = dt.date.today()
    window = {today + dt.timedelta(days=i) for i in range(DAYS_AHEAD)}

    # Haltestellen zusammenfassen: Steige gehoeren zu ihrer uebergeordneten Station
    def station_of(sid):
        s = stops_all[sid]
        return s["parent_station"] or sid

    stations = {}
    for sid in {s[2] for v in st.values() for s in v}:
        key = station_of(sid)
        p = stops_all.get(key, stops_all[sid])
        e = stations.setdefault(key, {"n": short_name(p["stop_name"]), "lat": float(p["stop_lat"]),
                                      "lon": float(p["stop_lon"]), "ids": [], "lines": set()})
        e["ids"].append(sid)

    # Linien: Routen mit gleichem Kurznamen bilden eine Linie (N1 faehrt teils Tram, teils Bus)
    lines = {}
    for rid, r in routes.items():
        name = r["route_short_name"]
        mode = "tram" if r["route_type"] in ("0", "900") else "bus"
        L = lines.setdefault(name, {"id": name, "modes": set(), "night": name.startswith("N"),
                                    "routes": set(), "osm_color": r.get("route_color") or ""})
        L["modes"].add(mode)
        L["routes"].add(rid)

    ref_dates = pick_ref_dates(services, today)
    log("Stichtage fuer den Takt:", {k: str(v) for k, v in ref_dates.items()})

    deps = collections.defaultdict(list)  # Station -> Abfahrten
    line_files = {}  # Linie -> alle Fahrten fuer den Linienfahrplan
    for L in lines.values():
        pat_index = {}
        lf = line_files[L["id"]] = {"patterns": [], "heads": [], "trips": []}
        patt = collections.Counter()
        heads = {}
        firsts = collections.defaultdict(list)  # (Tagtyp, Muster) -> Abfahrtszeiten an der Starthaltestelle
        for tid, t in trips.items():
            if t["route_id"] not in L["routes"] or tid not in st:
                continue
            seq = tuple(station_of(s[2]) for s in st[tid])
            patt[seq] += 1
            heads.setdefault(seq, st[tid][-1][3] or stops_all[st[tid][-1][2]]["stop_name"])
            if seq not in pat_index:
                pat_index[seq] = len(lf["patterns"])
                lf["patterns"].append(list(seq))
                lf["heads"].append(short_name(heads[seq]))
            lf["trips"].append([tid, t["service_id"], pat_index[seq], [s[1] for s in st[tid]]])
            days = services.get(t["service_id"], set())
            for k, d in ref_dates.items():
                if d in days:
                    firsts[(k, seq)].append(op_min(st[tid][0][1], 720 if L["night"] else 240))
            L.setdefault("days", set()).update(d for d in days if d in window)
            for i, (sq, m, sid, hs) in enumerate(st[tid]):
                if i == len(st[tid]) - 1:
                    continue  # an der Endhaltestelle keine Abfahrt
                stations[station_of(sid)]["lines"].add(L["id"])
                deps[station_of(sid)].append([m, L["id"], short_name(hs or heads[seq]), t["service_id"], tid, sq])

        # Hauptmuster je Richtung: die zwei haeufigsten mit verschiedenem Ziel
        main = []
        for seq, c in patt.most_common():
            if all(seq[-1] != m["stops"][-1] for m in main) and len(main) < 2:
                main.append({"to": short_name(heads[seq]), "stops": list(seq), "trips": c})
        L["patterns"] = main
        L["variants"] = len(patt)

        # Takt je Tagtyp und Zeitfenster, gemessen am Startpunkt des Hauptmusters
        L["headway"] = {}
        L["span"] = {}
        for k in ref_dates:
            times = sorted(x for (kk, seq), v in firsts.items() if kk == k and main and seq[0] == main[0]["stops"][0] for x in v)
            if not times:
                continue
            L["span"][k] = [times[0], times[-1]]
            L["headway"][k] = {b: headway([x for x in times if lo <= x < hi]) for b, _, lo, hi in BANDS}

    # Ausgabe
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(os.path.join(OUT, "dep"))

    win_services = {}
    for sid, days in services.items():
        ds = sorted(d.strftime("%Y%m%d") for d in days if d in window)
        if ds:
            win_services[sid] = ds
    os.makedirs(os.path.join(OUT, "line"))
    for name, lf in line_files.items():
        lf["trips"] = sorted((x for x in lf["trips"] if x[1] in win_services), key=lambda x: (x[2], x[3][0]))
        with open(os.path.join(OUT, "line", name + ".json"), "w") as f:
            json.dump(lf, f, ensure_ascii=False, separators=(",", ":"))
    for key, rows in deps.items():
        rows = [r for r in rows if r[3] in win_services]
        rows.sort()
        with open(os.path.join(OUT, "dep", key + ".json"), "w") as f:
            json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))

    osm_lines, ways = overpass_ways(set(lines), force=force_osm)
    colors = json.load(open(os.path.join(ROOT, "site", "assets", "line-colors.json")))
    missing = [n for n in lines if n not in colors]
    if missing:
        log("WARNUNG: Linien ohne Farbe in line-colors.json (werden grau):", missing)
    out_lines = []
    for name in sorted(lines, key=lambda s: (s.startswith("N"), len(s), s)):
        L = lines[name]
        w = []
        for mode in sorted(L["modes"]):
            w += [x for x in osm_lines.get((name, mode), []) if x not in w]
        out_lines.append({
            "id": name, "modes": sorted(L["modes"]), "night": L["night"],
            "patterns": L["patterns"], "variants": L["variants"],
            "headway": L["headway"], "span": L["span"], "ways": w,
            "days": sorted(d.strftime("%Y%m%d") for d in L.get("days", ())),
            "color": colors.get(name),
        })

    out_stations = {k: {"n": v["n"], "lat": round(v["lat"], 5), "lon": round(v["lon"], 5),
                         "ids": sorted(v["ids"]), "lines": sorted(v["lines"], key=lambda s: (s.startswith("N"), len(s), s))}
                    for k, v in stations.items() if v["lines"]}

    meta = {
        "version": open(os.path.join(ROOT, "VERSION")).read().strip(),
        "built": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "feed": feed.get("feed_version", ""),
        "valid": [min(min(v) for v in win_services.values()), max(max(v) for v in win_services.values())] if win_services else None,
        "ref_dates": {k: v.strftime("%Y%m%d") for k, v in ref_dates.items()},
        "bands": [[b, label] for b, label, _, _ in BANDS],
        "counts": {"lines": len(out_lines), "stations": len(out_stations), "trips": len(trips),
                   "ways": len(ways), "lines_with_osm": sum(1 for l in out_lines if l["ways"])},
    }
    dump = lambda name, obj: json.dump(obj, open(os.path.join(OUT, name), "w"), ensure_ascii=False, separators=(",", ":"))
    dump("meta.json", meta)
    dump("lines.json", out_lines)
    dump("stations.json", out_stations)
    dump("ways.json", {str(k): v for k, v in ways.items()})
    dump("services.json", win_services)
    # Fuer den Echtzeit-Worker: welche trip_ids zur MVB gehoeren, und zu welcher Linie
    dump("trips.json", {tid: routes[t["route_id"]]["route_short_name"] for tid, t in trips.items()})
    plans = {}
    if loom_bin:
        for kind in ("day", "night"):
            d = os.path.join(ROOT, ".cache", "loom-" + kind)
            write_loom_gtfs(d, kind, routes, trips, st, station_of, stations, services, window, colors)
            plans[kind] = run_loom(d, os.path.join(OUT, "plan-%s.svg" % kind), loom_bin)
    else:
        log("Hinweis: ohne --loom kein schematischer Plan")
    meta["plans"] = plans
    dump("meta.json", meta)
    log("Fertig:", json.dumps(meta["counts"]), "Plaene:", plans)
    return meta


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--gtfs", help="vorhandene GTFS-ZIP statt Download")
    ap.add_argument("--osm", action="store_true", help="Linienverlaeufe neu holen, auch wenn der Zwischenstand jung ist")
    ap.add_argument("--loom", help="Ordner mit den LOOM-Programmen; erzeugt den schematischen Plan")
    a = ap.parse_args()
    path = a.gtfs
    if not path:
        path = os.path.join(ROOT, ".cache", "gtfs.zip")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        download_gtfs(path)
    t0 = time.time()
    build(path, force_osm=a.osm, loom_bin=a.loom)
    log("Laufzeit %.0f s" % (time.time() - t0))
