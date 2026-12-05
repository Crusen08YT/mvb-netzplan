# Netzplan Magdeburg (inoffiziell)

Ein schematischer Liniennetzplan der Magdeburger Straßenbahnen und Busse mit Fahrplänen, Aushangfahrplänen je Haltestelle und Linie, Takten, Nachtlinien und Druckansicht. Er wird jeden Tag automatisch aus den aktuellen Fahrplandaten neu gebaut.

**Inoffiziell:** Das Projekt gehört nicht zur MVB und wird nicht von ihr unterstützt. Alle Angaben sind ohne Gewähr. Verbindlich sind nur die Auskünfte der MVB.

## So entsteht die Seite

`scripts/build.py` erledigt fünf Schritte:

1. Es lädt den GTFS-Fahrplan für den deutschen Nahverkehr von gtfs.de.
2. Es filtert daraus die Fahrten der MVB.
3. Es berechnet je Linie den Takt nach Zeitfenstern, die Betriebszeiten und die Abfahrten je Haltestelle.
4. Es lässt mit [LOOM](https://github.com/ad-freiburg/loom) den schematischen Plan für das Tag- und das Nachtnetz zeichnen. Vorher wird die dichte Innenstadt rechnerisch gedehnt, damit dort die Namen Platz haben. LOOM bekommt beim Bau eine kleine Änderung aus `patches/`: Passt ein Name nicht, setzt es ihn kleiner, statt ihn wegzulassen.
5. Es legt alles unter `site/data/` ab.

Den täglichen Lauf um 03:17 UTC erledigt GitHub Actions (`.github/workflows/build.yml`). Die fertige Seite liegt danach auf GitHub Pages.

```bash
python3 scripts/build.py --loom <Ordner mit den LOOM-Programmen>
python3 -m http.server 8765 --directory site
```

Linienverläufe aus OpenStreetMap stehen als Zwischenstand in `cache/osm.json`. Sie werden höchstens einmal pro Woche neu abgefragt, damit der öffentliche Overpass-Server nicht unnötig belastet wird.

Echtzeitdaten (Verspätungen) liefert ein kleiner Cloudflare Worker (`worker/worker.js`). Er filtert aus dem deutschlandweiten GTFS-Realtime-Feed die Fahrten der MVB heraus.

## Drucken

- **Netzplan:** wahlweise das ganze Netz auf 6 Seiten A3 quer (Stationsnamen um 6,5 pt), auf einer Seite A3 als Übersicht, oder der gerade sichtbare Ausschnitt.
- **Aushangfahrplan:** je Linie und Richtung eine Seite A4.
- **Linienfahrplan und Abfahrten:** A4 hoch.

## Wo was eingestellt wird

| Was | Datei |
| --- | --- |
| Versionsnummer | `VERSION` (einzige Stelle; die Seite zeigt sie im Fuß) |
| Linienfarben | `site/assets/line-colors.json` |
| Kurzformen von Namen im Plan | `site/assets/plan-short-names.json` |
| Dehnung der Innenstadt, Schriftgrößen im Plan | `PLAN_*` oben in `scripts/build.py` |
| Änderungen an LOOM | `patches/*.patch` |
| Farben, Schrift, Abstände | `site/assets/theme.css` |

## Datenquellen und Lizenzen

- Fahrplan: [gtfs.de](https://gtfs.de), Daten von DELFI e.V., CC BY 4.0
- Echtzeit: gtfs.de GTFS-Realtime
- Linienverläufe und Grundkarte: © OpenStreetMap-Mitwirkende, ODbL
- Schematischer Plan: erzeugt mit LOOM (Universität Freiburg, GPL-3.0). LOOM wird beim Bau heruntergeladen und ist nicht in diesem Repository enthalten. Die Änderung in `patches/loom-label-fallback.patch` steht wie LOOM unter GPL-3.0.
