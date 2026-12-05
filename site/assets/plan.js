// Schematischer Plan: laedt das von LOOM erzeugte SVG und raeumt Beschriftungen auf.
// LOOM berechnet die Beschriftungen fuer "Ubuntu Condensed"; die Seite muss diese Schrift laden.

// Rechtecke ueberlappen (mit 1 px Toleranz)?
const rectsHit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;

// Ueberlappende Stationsnamen entzerren: erst entlang des eigenen Pfades verschieben,
// dann schrittweise verkleinern (bis 75 %). Gibt die Zahl der verbliebenen Ueberlappungen zurueck.
function fixLabels(svg) {
  const labels = [...svg.querySelectorAll("text.station-label")];
  const fs0 = new Map(labels.map((t) => [t, parseFloat(t.getAttribute("font-size")) || 7]));
  const box = (t) => t.getBoundingClientRect();
  const clash = (t) => labels.some((o) => o !== t && rectsHit(box(t), box(o)));
  for (let pass = 0; pass < 3; pass++) {
    for (const t of labels) {
      if (!clash(t)) continue;
      const tp = t.querySelector("textPath");
      const start = parseFloat(tp.getAttribute("startOffset")) || 0;
      let done = false;
      for (const off of [3, 6, 10, 15]) {  // Prozent der Pfadlaenge
        tp.setAttribute("startOffset", (start + off) + "%");
        if (!clash(t)) { done = true; break; }
      }
      if (done) continue;
      tp.setAttribute("startOffset", start + "%");
      const dy0 = t.getAttribute("dy") || "0em";  // LOOM setzt teils .75em selbst
      for (const dy of ["1.1em", "-1.1em", "2.2em", "-2.2em"]) {  // quer zum Pfad
        t.setAttribute("dy", dy);
        if (!clash(t)) { done = true; break; }
      }
      if (done) continue;
      t.setAttribute("dy", dy0);
      for (const f of [0.9, 0.82, 0.75]) {
        t.setAttribute("font-size", fs0.get(t) * f);
        if (!clash(t)) break;
      }
    }
  }
  let left = 0;
  for (let i = 0; i < labels.length; i++)
    for (let j = i + 1; j < labels.length; j++) if (rectsHit(box(labels[i]), box(labels[j]))) left++;
  return left;
}

// stamp: Bauzeit aus meta.json; haengt am Abruf, damit nach jedem Neubau nicht der alte Plan aus dem Cache kommt
async function loadPlan(container, kind, base = "", stamp = "") {
  const r = await fetch(`${base}data/plan-${kind}.svg${stamp ? "?v=" + encodeURIComponent(stamp) : ""}`);
  if (!r.ok) throw new Error(`Plan ${kind}: HTTP ${r.status}`);
  const t = await r.text();
  container.innerHTML = t.slice(t.indexOf("<svg"));
  const svg = container.querySelector("svg");
  await document.fonts.load('10px "Ubuntu Condensed"');
  return { svg, overlaps: fixLabels(svg) };
}
