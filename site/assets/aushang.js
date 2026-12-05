// Aushangfahrplan: Abfahrten einer Linie an einer Haltestelle, je Richtung,
// Stunden in Zeilen, Minuten je Verkehrstag (Mo–Fr, Sa, So), dazu die Folgehalte mit Fahrzeit.
// Reine Rechnung und HTML, ohne Seitenzustand; benutzt esc(), badge(), hhmm() aus lines.js.
const Aushang = (() => {
  const DAYS = [["wk", "Montag – Freitag"], ["sa", "Samstag"], ["su", "Sonntag"]];
  const LETTERS = "abcdefghijklmnopqrstuvwxyz";
  const nextDay = (ymd) => {
    const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + 1));
    return d.toISOString().slice(0, 10).replace(/-/g, "");
  };
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };

  // lf: data/line/<id>.json, key: Stationsschluessel, services: data/services.json, refDates: meta.ref_dates
  // Ergebnis: Liste von Richtungen { head, next, main, stops:[[key, min]], days:{wk:[{t, note}]}, notes:[[letter, text]] }
  function build(lf, key, services, refDates, night = false) {
    const cut = night ? 720 : 240;  // wie op_min() in build.py
    const groups = new Map();
    lf.patterns.forEach((pat, pi) => {
      const i = pat.indexOf(key);
      if (i < 0 || i === pat.length - 1) return;  // haelt hier nicht oder endet hier
      const nx = pat[i + 1];
      if (!groups.has(nx)) groups.set(nx, []);
      groups.get(nx).push({ pi, i });
    });
    const out = [];
    for (const [nx, pats] of groups) {
      const byPi = new Map(pats.map((p) => [p.pi, p.i]));
      const trips = lf.trips.filter((t) => byPi.has(t[2]) && t[3][byPi.get(t[2])] != null);
      if (!trips.length) continue;
      // Hauptmuster = meiste Fahrten; dessen Ziel ist die Richtung
      const cnt = new Map();
      for (const t of trips) cnt.set(t[2], (cnt.get(t[2]) || 0) + 1);
      const main = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const head = lf.heads[main] || "?";
      // Folgehalte mit Fahrzeit (Median ueber die Fahrten des Hauptmusters)
      const mi = byPi.get(main), mp = lf.patterns[main];
      const mt = trips.filter((t) => t[2] === main);
      const stops = mp.slice(mi).map((s, j) => {
        const d = mt.map((t) => (t[3][mi + j] != null && t[3][mi] != null ? t[3][mi + j] - t[3][mi] : null)).filter((x) => x != null);
        return [s, j === 0 ? 0 : median(d)];
      });
      // Abfahrten je Verkehrstag; abweichende Ziele bekommen einen Buchstaben,
      // vergeben nur fuer Ziele, die an den Stichtagen wirklich vorkommen
      const letterOf = new Map(), notes = [];
      const days = {};
      for (const [d] of DAYS) {
        // Spalte = Betriebstag: Abfahrten ab `cut` am Stichtag, dazu die Fahrten bis `cut`
        // des Folgetags (im Datensatz teils als eigener Kalendertag gefuehrt) als Nacht danach
        const date = refDates[d], next = nextDay(date);
        days[d] = [];
        for (const t of trips) {
          const sv = services[t[1]] || [], raw = t[3][byPi.get(t[2])], h = lf.heads[t[2]] || "?";
          const m = raw % 1440;
          if (raw >= 1440) { if (sv.includes(date)) days[d].push({ t: raw, h }); }
          else if (m < cut) { if (sv.includes(next)) days[d].push({ t: m + 1440, h }); }
          else if (sv.includes(date)) days[d].push({ t: m, h });
        }
        days[d].sort((a, b) => a.t - b.t);
      }
      for (const [d] of DAYS) for (const x of days[d]) {
        if (x.h !== head && !letterOf.has(x.h)) {
          const letter = LETTERS[notes.length] || "*";
          letterOf.set(x.h, letter);
          notes.push([letter, `Fahrt nach ${x.h}`]);
        }
        x.note = x.h === head ? "" : letterOf.get(x.h);
      }
      out.push({ head, next: nx, main, stops, days, notes, n: trips.length });
    }
    return out.sort((a, b) => b.n - a.n);
  }

  // Tabelle: eine Zeile je Betriebsstunde (4 … 23, 0 … 3), Spalten je Verkehrstag
  function tableHtml(dir) {
    const used = DAYS.filter(([d]) => dir.days[d].length);
    const hours = new Set();
    for (const [d] of used) for (const x of dir.days[d]) hours.add(Math.floor(x.t / 60));
    const hs = [...hours].sort((a, b) => a - b);
    if (!hs.length) return `<p>Keine Fahrten an den Stichtagen.</p>`;
    const cell = (d, h) => dir.days[d].filter((x) => Math.floor(x.t / 60) === h)
      .map((x) => `<span class="m">${String(x.t % 60).padStart(2, "0")}${x.note ? `<sup>${x.note}</sup>` : ""}</span>`).join("");
    return `<table class="ah-tab"><thead><tr><th class="h">Uhr</th>${used.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody>` +
      hs.map((h) => `<tr><th class="h num">${String(h % 24).padStart(2, "0")}</th>${used.map(([d]) => `<td>${cell(d, h)}</td>`).join("")}</tr>`).join("") +
      `</tbody></table>`;
  }

  // Ganzer Aushang. line: Eintrag aus lines.json, stations: stations.json, opts: { stopHref, valid }
  function html(line, key, dir, stations, opts = {}) {
    const name = (k) => (stations[k] ? stations[k].n : k);
    const link = (k, t) => (opts.stopHref ? `<a href="${opts.stopHref(k)}">${t}</a>` : t);
    const strip = dir.stops.map(([k, m], j) =>
      `<li class="${j === 0 ? "here" : ""}"><span class="ah-min num">${j === 0 ? "" : m == null ? "" : m}</span>` +
      `<span class="ah-dot"></span><span class="ah-stop">${j === 0 ? esc(name(k)) : link(k, esc(name(k)))}</span></li>`).join("");
    return `<article class="aushang" style="--lc:${lineColor(line)}">` +
      `<header class="ah-head">${badge(line)}<div><div class="ah-stopname">${esc(name(key))}</div>` +
      `<div class="ah-dir">Richtung <b>${esc(dir.head)}</b></div></div></header>` +
      `<div class="ah-body"><aside class="ah-strip"><div class="ah-cap">Fahrzeit in Minuten</div><ol>${strip}</ol></aside>` +
      `<div class="ah-times">${tableHtml(dir)}` +
      `<ul class="ah-notes">${dir.notes.map(([l, t]) => `<li><sup>${l}</sup> ${esc(t)}</li>`).join("")}` +
      `<li>Zeiten ab 0 Uhr gelten in der Nacht auf den folgenden Tag.</li></ul>` +
      `</div></div>` +
      `<footer class="ah-foot">${opts.valid ? `${esc(opts.valid)} · ` : ""}Inoffizielle Darstellung, ohne Gewähr. Daten: DELFI e.V. (CC BY 4.0) über gtfs.de</footer>` +
      `</article>`;
  }

  return { build, html, tableHtml };
})();
