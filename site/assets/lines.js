// Linienfarben: einzige Quelle ist assets/line-colors.json; build.py schreibt sie als
// "color" in data/lines.json. Fehlt eine Farbe (neue Linie), wird Grau benutzt.
const lineColor = (line) => (line && line.color) || "#78858a";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Linienkennung als HTML; line ist ein Eintrag aus data/lines.json
function badge(line, tag = "span", extra = "") {
  const bus = !line.modes.includes("tram");
  const cls = "badge" + (bus ? " bus" : "") + (line.night ? " night" : "");
  return `<${tag} class="${cls}" style="background:${lineColor(line)}" ${extra}>${esc(line.id)}</${tag}>`;
}

const hhmm = (m) => String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
