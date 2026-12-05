"use strict";
// Hauptseite des inoffiziellen Netzplans Magdeburg.
// Nutzt lines.js (badge, lineColor, esc, hhmm) und plan.js (loadPlan, fixLabels) sowie Leaflet (L).
{
  // Adresse des Echtzeit-Workers. Leer = Echtzeit aus (Spalte ausgeblendet).
  const REALTIME_URL = "";
  const REALTIME_EVERY_MS = 30000;
  const REALTIME_STALE_S = 180;
  const DAY_NAMES = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  const DAY_LABEL = { wk: "Mo–Fr", sa: "Sa", su: "So" };
  const PRINT_CHUNK = 14;      // Fahrten je Druckblock im Linienfahrplan

  // ---------- Hilfen ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
  const parseYmd = (s) => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
  const fmtDay = (s) => { const d = parseYmd(s); return `${DAY_NAMES[d.getDay()]} ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.`; };
  const fmtDM = (s) => `${s.slice(6, 8)}.${s.slice(4, 6)}.`;
  const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const normName = (s) => String(s).replace(/\s+/g, " ").trim();
  const hrefLine = (id) => "#linie-" + encodeURIComponent(id);
  const hrefStop = (k) => "#halt-" + encodeURIComponent(k);
  const hrefAushang = (k, id) => "#aushang-" + encodeURIComponent(k) + "-" + encodeURIComponent(id);
  const timeOf = (m) => (m == null ? "–" : hhmm(m));
  const spanText = (a, b) => hhmm(a) + "–" + hhmm(b) + (b >= 1440 ? " (+1)" : "");
  const today = () => ymd(new Date());

  const S = {
    meta: null, lines: [], byId: {}, stations: {}, services: {},
    stationList: [], nameToKeys: new Map(), shortInv: {},
    dates: [],               // alle Tage aus services, sortiert
    date: "today",           // "today" oder JJJJMMTT
    time: null,              // null = jetzt, sonst Minuten
    view: "state", token: 0,
    dep: {}, lineData: {},   // Zwischenspeicher
    rt: null, rtErr: null,
    planViews: {}, map: null, mapInit: null,
    halt: null, line: null,
  };

  // Alle Daten eines Baus gehören zusammen: meta.json kommt immer frisch, alles andere mit der Bauzeit
  // als Cache-Schlüssel, damit nach dem täglichen Neubau keine alten und neuen Dateien gemischt werden.
  async function getJson(path, fresh = false) {
    let r;
    const url = fresh ? path : (S.meta ? `${path}?v=${encodeURIComponent(S.meta.built)}` : path);
    try { r = await fetch(url, fresh ? { cache: "no-cache" } : undefined); } catch (e) { throw new Error(`${path}: Netzwerkfehler`); }
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    try { return await r.json(); } catch (e) { throw new Error(`${path}: ungültiges JSON`); }
  }
  const getDep = (key) => (S.dep[key] ||= getJson(`data/dep/${key}.json`).catch((e) => { delete S.dep[key]; throw e; }));
  const getLine = (id) => (S.lineData[id] ||= getJson(`data/line/${encodeURIComponent(id)}.json`).catch((e) => { delete S.lineData[id]; throw e; }));

  const effDate = () => (S.date === "today" ? today() : S.date);
  const runsOn = (service, date) => (S.services[service] || []).includes(date);
  const lineLink = (id) => { const l = S.byId[id]; return l ? badge(l, "a", `href="${hrefLine(id)}" title="Linie ${esc(id)}"`) : esc(id); };

  // ---------- Auswahlmenü (eigenes Listenfeld) ----------
  function closeAllMenus(except) {
    for (const m of $$(".select .menu")) {
      if (except && except.contains(m)) continue;
      m.hidden = true;
      const t = m.parentElement.querySelector("[aria-expanded]");
      if (t) t.setAttribute("aria-expanded", "false");
    }
  }
  document.addEventListener("click", (e) => closeAllMenus(e.target.closest(".select")));

  function makeSelect(root, items, selected, onPick, label) {
    root.classList.add("select");
    root.innerHTML = `<button type="button" class="btn" aria-haspopup="listbox" aria-expanded="false"${label ? ` aria-label="${esc(label)}"` : ""}></button><ul class="menu" role="listbox" hidden></ul>`;
    const btn = root.firstElementChild, menu = root.lastElementChild;
    let cur = selected, kb = -1;
    const fill = () => {
      menu.innerHTML = items.map((it, i) =>
        `<li role="option" data-i="${i}" aria-selected="${i === cur}"${it.disabled ? ' aria-disabled="true"' : ""}>${esc(it.label)}</li>`).join("");
      btn.textContent = items[cur] ? items[cur].label : "–";
    };
    const setKb = (i) => {
      kb = i;
      [...menu.children].forEach((li, j) => li.classList.toggle("kb", j === i));
      if (menu.children[i]) menu.children[i].scrollIntoView({ block: "nearest" });
    };
    const open = () => { closeAllMenus(); menu.hidden = false; btn.setAttribute("aria-expanded", "true"); setKb(cur); };
    const close = () => { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); kb = -1; };
    const pick = (i) => { if (!items[i] || items[i].disabled) return; cur = i; fill(); close(); onPick && onPick(i); };
    const step = (dir) => {
      let i = kb;
      do { i += dir; } while (items[i] && items[i].disabled);
      if (items[i]) setKb(i);
    };
    btn.addEventListener("click", (e) => { e.stopPropagation(); menu.hidden ? open() : close(); });
    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (menu.hidden) open(); else step(e.key === "ArrowDown" ? 1 : -1);
      } else if (e.key === "Enter" && !menu.hidden && kb >= 0) {
        e.preventDefault(); pick(kb);
      } else if (e.key === "Escape" && !menu.hidden) {
        e.preventDefault(); close();
      }
    });
    menu.addEventListener("click", (e) => {
      const li = e.target.closest("li"); if (li) { e.stopPropagation(); pick(+li.dataset.i); }
    });
    fill();
    return { set(i) { cur = i; fill(); } };
  }

  // ---------- Abfahrten berechnen ----------
  // rows: dep-Zeilen [minute, line, head, service, trip, seq]. Zeit t = Minuten ab Mitternacht von `date`.
  // Quellen: Vortag (nur Abfahrten >= 1440, erscheinen früh am Tag), der Tag selbst, der Folgetag (t >= 1440).
  function computeDeps(rows, date, startMin, n) {
    const prev = addDays(date, -1), next = addDays(date, 1), out = [];
    for (const r of rows) {
      const sv = S.services[r[3]];
      if (!sv) continue;
      if (r[0] >= 1440 && sv.includes(prev) && r[0] - 1440 >= startMin) out.push({ t: r[0] - 1440, r });
      if (sv.includes(date) && r[0] >= startMin) out.push({ t: r[0], r });
      if (sv.includes(next) && r[0] + 1440 >= startMin) out.push({ t: r[0] + 1440, r });
    }
    out.sort((a, b) => a.t - b.t || String(a.r[1]).localeCompare(String(b.r[1]), "de", { numeric: true }));
    return out.slice(0, n);
  }

  // ---------- Echtzeit ----------
  function delayFor(trip, seq) {
    const e = S.rt && S.rt.trips && S.rt.trips[trip];
    if (!e || !e.length) return null;
    let best = null;
    for (const [sq, dl] of e) {
      if (sq === seq) return dl;
      if (sq < seq && (best === null || sq > best[0])) best = [sq, dl];
    }
    return best ? best[1] : null;
  }
  function rtCell(r) {
    const d = S.rt ? delayFor(r[4], r[5]) : null;
    if (d == null || Number.isNaN(+d)) return `<td class="r num">–</td>`;
    if (Math.abs(d) < 60) return `<td class="r num ontime">pünktlich</td>`;
    if (d > 0) { const m = Math.round(d / 60); return `<td class="r num${m >= 3 ? " late" : ""}">+${m} min</td>`; }
    return `<td class="r num">−${Math.round(-d / 60)} min</td>`;
  }
  function rtNoteHtml() {
    if (!REALTIME_URL) return "Echtzeit noch nicht verbunden";
    if (S.rtErr) return `Echtzeit nicht erreichbar (${esc(S.rtErr)})`;
    if (!S.rt) return "Echtzeit wird abgerufen …";
    const d = new Date(S.rt.ts * 1000);
    const stale = Date.now() / 1000 - S.rt.ts > REALTIME_STALE_S;
    return `Stand ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` + (stale ? ` · <span class="late">Echtzeit veraltet</span>` : "");
  }
  async function pollRealtime() {
    if (!REALTIME_URL) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const r = await fetch(REALTIME_URL, { cache: "no-store", signal: ctrl.signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      if (!j || typeof j.ts !== "number" || !j.trips || typeof j.trips !== "object") throw new Error("unerwartetes Format");
      S.rt = j; S.rtErr = null;
    } catch (e) {
      S.rt = null; S.rtErr = e.name === "AbortError" ? "Zeitüberschreitung" : (e.message || "Fehler");
    } finally { clearTimeout(timer); }
    refreshLive();
  }
  function refreshLive() {
    if (S.view === "halt" && S.halt && S.halt.render) S.halt.render();
    for (const pv of Object.values(S.planViews)) pv.rerenderPanel();
  }

  // ---------- Abfahrtstafel (HTML) ----------
  function depTableHtml(items, emptyText) {
    const rt = !!REALTIME_URL;
    const cols = rt ? 4 : 3;
    const body = items.length
      ? items.map((it, i) => {
          const r = it.r;
          return `<tr class="${i === 0 ? "now" : ""}"><td class="num">${hhmm(it.t)}${it.t >= 1440 ? ' <small title="Folgetag">+1</small>' : ""}</td>` +
            `<td>${lineLink(r[1])}</td><td>${esc(r[2])}</td>${rt ? rtCell(r) : ""}</tr>`;
        }).join("")
      : `<tr><td colspan="${cols}">${esc(emptyText)}</td></tr>`;
    return `<table class="dep"><thead><tr><th>Plan</th><th>Linie</th><th>Ziel</th>${rt ? '<th class="r">Echtzeit</th>' : ""}</tr></thead><tbody>${body}</tbody></table>`;
  }
  const rtNoteBlock = () => `<p class="note rt-note">${rtNoteHtml()}</p>`;

  // ---------- Zustände ----------
  function showState(html) { $("#v-state").innerHTML = html; showView("state"); }
  function showUnknown(what) {
    showState(`<p class="err">${esc(what)}</p><p><a class="btn" href="#plan">Zum Netzplan</a></p>`);
  }
  function loadError(e) { return `<p class="err">Daten konnten nicht geladen werden: ${esc(e.message)}</p><p><a class="btn" href="#plan">Zum Netzplan</a></p>`; }

  // ---------- Ansichten, Reiter, Druckmodus ----------
  const VIEWS = ["state", "plan", "nachtplan", "linien", "linie", "halt", "aushang", "karte"];
  const TAB_OF = { plan: "plan", nachtplan: "nachtplan", linien: "linien", linie: "linien", karte: "karte" };
  function showView(name) {
    S.view = name;
    for (const v of VIEWS) $("#v-" + v).hidden = v !== name;
    for (const t of $$('[role="tab"]')) t.setAttribute("aria-selected", String(t.dataset.tab === TAB_OF[name]));
    applyPrintMode();
  }
  // Druckmodus: Klasse am <html>, damit auch Strg+P stimmt. Der @page-Wert kommt zusätzlich als
  // dynamische Regel (Fallback für Browser ohne benannte Seiten).
  function applyPrintMode() {
    const plan = S.view === "plan" || S.view === "nachtplan";
    const root = document.documentElement;
    root.classList.toggle("print-plan", plan);
    root.classList.toggle("print-a4", !plan);
    let land = false;
    if (plan) {
      const pv = S.planViews && S.planViews[S.view === "plan" ? "day" : "night"];
      if (pv) pv.preparePrint();
      land = !!$(`#v-${S.view} .plan-page.land`);
    }
    let st = $("#page-rule");
    if (!st) { st = document.createElement("style"); st.id = "page-rule"; document.head.appendChild(st); }
    st.textContent = plan ? `@page { size: A3 ${land ? "landscape" : "portrait"}; margin: 8mm }` : "@page { size: A4 portrait; margin: 12mm }";
  }

  // ---------- Tageswahl ----------
  function dayItems() {
    return [{ label: `Heute (${fmtDay(today())})`, value: "today" }, ...S.dates.map((d) => ({ label: fmtDay(d), value: d }))];
  }
  function daySelect(root, onChange) {
    const items = dayItems();
    const idx = Math.max(0, items.findIndex((i) => i.value === S.date));
    makeSelect(root, items, idx, (i) => { S.date = items[i].value; onChange(); }, "Fahrplantag");
  }

  // ---------- Haltestellensuche ----------
  function initSearch() {
    const input = $("#search"), menu = $("#search-menu");
    let items = [], kb = -1;
    const close = () => { menu.hidden = true; input.setAttribute("aria-expanded", "false"); kb = -1; };
    const setKb = (i) => {
      kb = i;
      [...menu.children].forEach((li, j) => li.classList.toggle("kb", j === i));
      if (menu.children[i]) menu.children[i].scrollIntoView({ block: "nearest" });
    };
    const rank = (s, terms) => {
      if (s.lc.startsWith(terms[0])) return 0;
      return s.words.some((w) => w.startsWith(terms[0])) ? 1 : 2;
    };
    const render = () => {
      const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      if (!terms.length) { close(); input.removeAttribute("aria-invalid"); return; }
      items = S.stationList.filter((s) => terms.every((t) => s.lc.includes(t)))
        .map((s) => ({ s, k: rank(s, terms) }))
        .sort((a, b) => a.k - b.k || a.s.n.localeCompare(b.s.n, "de")).slice(0, 40).map((x) => x.s);
      menu.innerHTML = items.length
        ? items.map((s, i) => `<li role="option" data-i="${i}" aria-selected="false">${esc(s.n)} <small class="muted">${esc(s.lines.join(", "))}</small></li>`).join("")
        : `<li role="option" aria-disabled="true">Keine Haltestelle gefunden</li>`;
      input.setAttribute("aria-invalid", String(!items.length));
      menu.hidden = false; input.setAttribute("aria-expanded", "true");
      setKb(items.length ? 0 : -1);
    };
    const pick = (s) => { if (!s) return; input.value = s.n; close(); input.blur(); location.hash = hrefStop(s.key); };
    input.addEventListener("input", render);
    input.addEventListener("focus", () => { if (input.value) render(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (menu.hidden) { render(); return; }
        if (items.length) setKb((kb + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (menu.hidden) render();
        pick(items[kb >= 0 ? kb : 0]);
      } else if (e.key === "Escape") {
        close();
      }
    });
    menu.addEventListener("mousedown", (e) => e.preventDefault());  // Fokus im Feld behalten
    menu.addEventListener("click", (e) => {
      const li = e.target.closest("li[data-i]"); e.stopPropagation(); if (li) pick(items[+li.dataset.i]);
    });
    document.addEventListener("click", (e) => { if (!e.target.closest(".search")) close(); });
  }

  // ---------- Netzplan (Verschieben/Zoomen) ----------
  function createPlanView(kind) {
    const sec = $(kind === "day" ? "#v-plan" : "#v-nachtplan");
    const title = kind === "day" ? "Tagesnetz" : "Nachtnetz";
    sec.innerHTML =
      `<h2 class="plan-title">${title}</h2>` +
      `<p class="note no-print">Ziehen verschiebt, Mausrad oder zwei Finger zoomen. Haltestelle anklicken zeigt die nächsten Abfahrten.</p>` +
      `<div class="plan-layout">` +
      `<div class="plan-box" tabindex="0" role="application" aria-label="${title}, verschiebbar und zoombar">` +
      `<div class="plan-stage"></div><div class="plan-msg">Plan wird geladen…</div>` +
      `<div class="plan-ctl no-print"><button type="button" class="btn" data-z="in" aria-label="Vergrößern">+</button>` +
      `<button type="button" class="btn" data-z="out" aria-label="Verkleinern">−</button>` +
      `<button type="button" class="btn" data-z="center">Innenstadt</button>` +
      `<button type="button" class="btn" data-z="fit">Ganzes Netz</button></div></div>` +
      `<aside class="plan-panel card no-print" hidden aria-live="polite"></aside></div>` +
      `<div class="plan-legend no-print" aria-label="Linien hervorheben"></div>` +
      `<div class="controls plan-print-ctl no-print"><div class="field">Drucken als<div data-printmode></div></div>` +
      `<p class="note">Drucken über den Knopf oben rechts oder Strg/⌘+P.</p></div>` +
      `<div class="plan-print print-only"></div>`;
    const box = $(".plan-box", sec), stage = $(".plan-stage", sec), msg = $(".plan-msg", sec);
    const panel = $(".plan-panel", sec);
    const st = { k: 1, x: 0, y: 0, w: 1, h: 1, fit: 1, touched: false };
    let loaded = false, loading = false, labels = [];
    let current = null;     // {name, keys, rows}

    const apply = () => { stage.style.transform = `translate(${st.x}px,${st.y}px) scale(${st.k})`; };
    const clampK = (k) => Math.min(Math.max(k, st.fit * 0.6), st.fit * 12);
    const fit = () => {
      const r = box.getBoundingClientRect();
      if (!r.width || !r.height) return;
      st.fit = Math.min(r.width / st.w, r.height / st.h) * 0.98;
      st.k = st.fit; st.x = (r.width - st.w * st.k) / 2; st.y = (r.height - st.h * st.k) / 2;
      st.touched = false; st.mode = "fit"; apply();
    };
    // Startansicht: Innenstadt um „Alter Markt“, etwa ein Drittel der Planbreite sichtbar
    const showCenter = () => {
      const r = box.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const ref = labels.find((l) => l.name === "Alter Markt");
      const b = ref ? ref.t.getBBox() : { x: st.w / 2, y: st.h / 2, width: 0, height: 0 };
      st.k = clampK(r.width / (st.w * 0.36));
      st.x = r.width / 2 - (b.x + b.width / 2) * st.k; st.y = r.height / 2 - (b.y + b.height / 2) * st.k;
      st.touched = false; st.mode = "center"; apply();
    };
    const zoomAt = (cx, cy, factor) => {
      const k = clampK(st.k * factor), f = k / st.k;
      st.x = cx - (cx - st.x) * f; st.y = cy - (cy - st.y) * f; st.k = k; st.touched = true; apply();
    };
    const zoomCenter = (f) => { const r = box.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, f); };

    $(".plan-ctl", sec).addEventListener("click", (e) => {
      const b = e.target.closest("[data-z]"); if (!b) return;
      if (b.dataset.z === "in") zoomCenter(1.4); else if (b.dataset.z === "out") zoomCenter(1 / 1.4);
      else if (b.dataset.z === "center") showCenter(); else fit();
    });
    box.addEventListener("wheel", (e) => {
      if (!loaded) return;
      e.preventDefault();
      const r = box.getBoundingClientRect();
      const speed = e.ctrlKey ? 0.01 : (e.deltaMode === 1 ? 0.05 : 0.0015);
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * speed));
    }, { passive: false });
    box.addEventListener("keydown", (e) => {
      if (!loaded) return;
      const m = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
      if (m) { e.preventDefault(); st.x += m[0]; st.y += m[1]; st.touched = true; apply(); }
      else if (e.key === "+" || e.key === "=") zoomCenter(1.25);
      else if (e.key === "-") zoomCenter(1 / 1.25);
      else if (e.key === "0") fit();
    });

    // Zeiger: ein Finger/Maus = Ziehen (Schwelle 5 px), zwei Finger = Pinch
    const ptrs = new Map();
    let drag = null, moved = false, pinch = null;
    const boxPoint = (x, y) => { const r = box.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
    box.addEventListener("pointerdown", (e) => {
      if (!loaded || e.target.closest(".plan-ctl")) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      box.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) { drag = { sx: e.clientX, sy: e.clientY, ox: st.x, oy: st.y }; moved = false; }
      else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const mid = boxPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
        pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, k0: st.k, wx: (mid.x - st.x) / st.k, wy: (mid.y - st.y) / st.k };
        moved = true; drag = null;
      }
    });
    box.addEventListener("pointermove", (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size >= 2 && pinch) {
        const [a, b] = [...ptrs.values()];
        const mid = boxPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
        st.k = clampK(pinch.k0 * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0);
        st.x = mid.x - pinch.wx * st.k; st.y = mid.y - pinch.wy * st.k; st.touched = true; apply();
      } else if (drag) {
        const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
        if (!moved && Math.hypot(dx, dy) > 5) { moved = true; box.classList.add("dragging"); }
        if (moved) { st.x = drag.ox + dx; st.y = drag.oy + dy; st.touched = true; apply(); }
      }
    });
    const endPtr = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (ptrs.size === 0) {
        box.classList.remove("dragging");
        if (e.type === "pointerup" && !moved) handleClick(e.clientX, e.clientY);
        drag = null; pinch = null;
      } else if (ptrs.size === 1) {
        const [p] = [...ptrs.values()];
        drag = { sx: p.x, sy: p.y, ox: st.x, oy: st.y }; pinch = null; moved = true;
      }
    };
    box.addEventListener("pointerup", endPtr);
    box.addEventListener("pointercancel", endPtr);

    // Klick: Beschriftung (Rechteck um den Zeiger) oder Stationsfläche -> nächstgelegene Beschriftung
    const center = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
    function handleClick(cx, cy) {
      let best = null, bd = Infinity;
      for (const L1 of labels) {
        const r = L1.t.getBoundingClientRect(), c = center(r);
        if (cx < r.left - 4 || cx > r.right + 4 || cy < r.top - 4 || cy > r.bottom + 4) continue;
        const d = Math.hypot(c.x - cx, c.y - cy);
        if (d < bd) { bd = d; best = L1; }
      }
      if (!best) {
        const poly = document.elementFromPoint(cx, cy);
        const p = poly && poly.closest && poly.closest("polygon.station-poly");
        if (p) {
          const c = center(p.getBoundingClientRect());
          for (const L1 of labels) {
            const d = Math.hypot(center(L1.t.getBoundingClientRect()).x - c.x, center(L1.t.getBoundingClientRect()).y - c.y);
            if (d < bd) { bd = d; best = L1; }
          }
        }
      }
      if (best) openPanel(best.name);
    }

    // Plan-Name -> Haltestellenschlüssel (Kurzformen rückwärts auflösen)
    function keysFor(planName) {
      const n = normName(planName);
      const full = S.shortInv[n] || n;
      return S.nameToKeys.get(full.toLowerCase()) || null;
    }

    // Seitenfeld mit den nächsten Abfahrten
    async function openPanel(name) {
      const keys = keysFor(name);
      current = { name, keys, rows: null, err: null };
      panel.hidden = false;
      renderPanel();
      panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
      if (!keys) return;
      try {
        const lists = await Promise.all(keys.map(getDep));
        if (!current || current.name !== name) return;
        current.rows = lists.flat();
      } catch (e) { if (current && current.name === name) current.err = e.message; }
      renderPanel();
    }
    function renderPanel() {
      if (!current) return;
      const c = current;
      const full = c.keys ? S.stations[c.keys[0]].n : c.name;
      let body;
      if (!c.keys) body = `<p class="err">Zu „${esc(c.name)}“ gibt es keine zugeordnete Haltestelle.</p>`;
      else if (c.err) body = `<p class="err">Daten konnten nicht geladen werden: ${esc(c.err)}</p>`;
      else if (!c.rows) body = `<p>Wird geladen…</p>`;
      else {
        const t = nowMinutes();
        const items = computeDeps(c.rows, today(), t, 8);
        body = depTableHtml(items, `Keine Abfahrten heute ab ${hhmm(t)}`) + rtNoteBlock() +
          `<p><a class="btn primary" href="${hrefStop(c.keys[0])}">Alle Abfahrten</a></p>`;
      }
      panel.innerHTML = `<div class="panel-head"><h3>${esc(full)}</h3><button type="button" class="btn" data-close aria-label="Schließen">×</button></div>${body}`;
    }
    panel.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) { panel.hidden = true; current = null; } });

    const refit = () => { if (st.mode === "center") showCenter(); else fit(); };
    new ResizeObserver(() => { if (loaded && !st.touched) refit(); }).observe(box);

    // Legende: Linie anklicken hebt sie hervor, die übrigen werden abgeblendet.
    // LOOM benennt Linien nur als line-<n>; zugeordnet wird über die (eindeutige) Linienfarbe.
    let lineOf = new Map(), hl = null;
    function buildLegend(svg) {
      const byColor = new Map(S.lines.map((l) => [String(l.color).toLowerCase(), l]));
      lineOf = new Map();
      for (const pl of svg.querySelectorAll("polyline[class*='line-']")) {
        const cls = [...pl.classList].find((c) => /^line-\d+$/.test(c));
        const m = /stroke:\s*(#[0-9a-f]{6})/i.exec(pl.getAttribute("style") || "");
        if (cls && m && !lineOf.has(cls) && byColor.has(m[1].toLowerCase())) lineOf.set(cls, byColor.get(m[1].toLowerCase()));
      }
      const ids = [...new Set([...lineOf.values()].map((l) => l.id))]
        .sort((a, b) => a.localeCompare(b, "de", { numeric: true }));
      $(".plan-legend", sec).innerHTML = ids.map((id) => badge(S.byId[id], "button",
        `type="button" data-l="${esc(id)}" aria-pressed="false" title="Linie ${esc(id)} hervorheben"`)).join("");
    }
    $(".plan-legend", sec).addEventListener("click", (e) => {
      const b = e.target.closest("[data-l]"); if (!b) return;
      hl = hl === b.dataset.l ? null : b.dataset.l;
      $$("[data-l]", $(".plan-legend", sec)).forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.l === hl)));
      const svg = $("svg", stage);
      svg.classList.toggle("has-hl", !!hl);
      for (const [cls, l] of lineOf) for (const el of svg.getElementsByClassName(cls)) el.classList.toggle("hl", l.id === hl);
    });

    // Druck: ganzes Netz auf 2×2 Seiten, auf einer Seite, oder der sichtbare Ausschnitt (je A3)
    const PRINT_MODES = [
      { label: "Ganzes Netz, 6 Seiten A3 quer (gut lesbar)", v: "tiles" },
      { label: "Ganzes Netz, 1 Seite A3 (Übersicht)", v: "one" },
      { label: "Sichtbarer Ausschnitt, 1 Seite A3", v: "view" },
    ];
    let printMode = "tiles";
    makeSelect($("[data-printmode]", sec), PRINT_MODES, 0, (i) => { printMode = PRINT_MODES[i].v; }, "Drucken als");
    function preparePrint() {
      const out = $(".plan-print", sec);
      const svg = $("svg", stage);
      if (!svg || !loaded) { out.innerHTML = ""; return; }
      const r = box.getBoundingClientRect();
      let parts;
      if (printMode === "one") parts = [[0, 0, st.w, st.h, ""]];
      else if (printMode === "view") parts = [[-st.x / st.k, -st.y / st.k, r.width / st.k, r.height / st.k, "Ausschnitt"]];
      else {
        // 2 Spalten × 3 Zeilen, je A3 quer; Teile überlappen, damit Namen an den Kanten ganz auf eine Seite kommen
        const cols = 2, rows = 3, ov = 0.06, w = st.w / cols, h = st.h / rows;
        const rowName = ["oben", "Mitte", "unten"], colName = ["links", "rechts"];
        parts = [];
        for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
          const x0 = Math.max(0, cx * w - w * ov), y0 = Math.max(0, cy * h - h * ov);
          const x1 = Math.min(st.w, (cx + 1) * w + w * ov), y1 = Math.min(st.h, (cy + 1) * h + h * ov);
          parts.push([x0, y0, x1 - x0, y1 - y0, `Teil ${parts.length + 1} von ${cols * rows} (${rowName[cy]} ${colName[cx]})`]);
        }
      }
      const base = `Netzplan Magdeburg (inoffiziell, ohne Gewähr) · ${title} · Datenstand ${validText()} · Fahrplan: DELFI e.V. (CC BY 4.0) · Plan: LOOM (Uni Freiburg) · Version ${S.meta.version}`;
      out.innerHTML = "";
      parts.forEach(([x, y, w, h, label], n) => {
        const c = svg.cloneNode(true);
        // eigene ids je Kopie, sonst zeigen die Beschriftungen auf die Pfade des Bildschirmplans
        for (const el of c.querySelectorAll("[id]")) el.id = el.id + "-p" + n;
        for (const el of c.querySelectorAll("textPath")) {
          for (const a of ["href", "xlink:href"]) {
            const v = el.getAttribute(a);
            if (v && v.startsWith("#")) el.setAttribute(a, v + "-p" + n);
          }
        }
        c.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
        c.setAttribute("width", "100%"); c.setAttribute("height", "100%");
        c.setAttribute("preserveAspectRatio", "xMidYMid meet");
        c.classList.toggle("has-hl", false);
        const page = document.createElement("div");
        page.className = "plan-page " + (w > h * 1.1 ? "land" : "port");
        page.appendChild(c);
        page.insertAdjacentHTML("beforeend", `<p class="print-caption">${esc(base)}${label ? " · " + esc(label) : ""}</p>`);
        out.appendChild(page);
      });
    }

    function setMsg(html) { msg.hidden = !html; msg.innerHTML = html || ""; }

    return {
      async ensure() {
        if (loaded) { if (!st.touched) refit(); return; }
        if (loading) return;
        if (S.meta.plans && S.meta.plans[kind] === false) {
          setMsg(`Der ${title === "Tagesnetz" ? "Tagesplan" : "Nachtplan"} liegt in dieser Ausgabe nicht vor.`);
          return;
        }
        loading = true; setMsg("Plan wird geladen…");
        try {
          const { svg } = await loadPlan(stage, kind, "", S.meta.built);
          const vb = svg.viewBox && svg.viewBox.baseVal;
          st.w = (vb && vb.width) || parseFloat(svg.getAttribute("width")) || 1000;
          st.h = (vb && vb.height) || parseFloat(svg.getAttribute("height")) || 1000;
          svg.setAttribute("width", st.w); svg.setAttribute("height", st.h);
          stage.style.width = st.w + "px"; stage.style.height = st.h + "px";
          labels = $$("text.station-label", svg).map((t) => ({ t, name: normName(t.textContent) }));
          loaded = true; setMsg(""); buildLegend(svg); showCenter();
        } catch (e) {
          setMsg(`<span class="err">Plan konnte nicht geladen werden: data/plan-${esc(kind)}.svg (${esc(e.message)})</span>`);
        } finally { loading = false; }
      },
      rerenderPanel() { if (current && !panel.hidden) renderPanel(); },
      preparePrint,
    };
  }

  const validText = () => {
    const v = S.meta.valid;
    return v && v.length === 2 ? `${fmtDM(v[0])}–${fmtDM(v[1])}` : "unbekannt";
  };

  // ---------- Haltestelle ----------
  async function showHalt(key, token) {
    const st = S.stations[key];
    if (!st) return showUnknown(`Haltestelle „${key}“ ist nicht bekannt.`);
    const v = $("#v-halt");
    const lines = S.lines.filter((l) => (st.lines || []).includes(l.id));
    v.innerHTML =
      `<h2>${esc(st.n)}</h2>` +
      `<div class="chips">${lines.map((l) => badge(l, "a", `href="${hrefLine(l.id)}" title="Linie ${esc(l.id)}"`)).join("")}</div>` +
      `<div class="card aushang-links no-print"><h3>Aushangfahrpläne</h3><p class="note">Alle Abfahrten je Linie und Richtung, Stunde für Stunde, zum Ansehen und Drucken.</p>` +
      `<div class="chips">${lines.map((l) => `<a class="btn" href="${hrefAushang(key, l.id)}">${badge(l)} Fahrplan</a>`).join("")}</div></div>` +
      `<div class="controls no-print"><div class="field">Fahrplantag<div id="halt-day"></div></div>` +
      `<label class="field">Abfahrt ab<input type="time" class="input" id="halt-time"></label></div>` +
      `<p class="note" id="halt-ctx"></p><div id="halt-out"><p>Abfahrten werden geladen…</p></div>`;
    showView("halt");
    S.time = null;
    const timeIn = $("#halt-time");
    timeIn.value = `${pad(Math.floor(nowMinutes() / 60))}:${pad(nowMinutes() % 60)}`;
    let rows = null;
    const render = () => {
      if (!rows) return;
      const start = S.time == null ? nowMinutes() : S.time;
      const date = effDate();
      const items = computeDeps(rows, date, start, 30);
      $("#halt-ctx").textContent = `Nächste 30 Abfahrten am ${fmtDay(date)} ab ${hhmm(start)}`;
      $("#halt-out").innerHTML = depTableHtml(items, `Keine Abfahrten an diesem Tag ab ${hhmm(start)}`) + rtNoteBlock();
    };
    S.halt = { render };
    daySelect($("#halt-day"), render);
    timeIn.addEventListener("input", () => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(timeIn.value);
      S.time = m ? (+m[1]) * 60 + (+m[2]) : null;
      render();
    });
    try { rows = await getDep(key); } catch (e) {
      if (token === S.token) $("#halt-out").innerHTML = loadError(e);
      return;
    }
    if (token === S.token) render();
  }

  // ---------- Aushangfahrplan ----------
  async function showAushang(key, id, token) {
    const st = S.stations[key], l = S.byId[id];
    if (!st) return showUnknown(`Haltestelle „${key}“ ist nicht bekannt.`);
    if (!l) return showUnknown(`Linie „${id}“ ist nicht bekannt.`);
    const v = $("#v-aushang");
    const others = S.lines.filter((x) => (st.lines || []).includes(x.id) && x.id !== id);
    v.innerHTML =
      `<p class="crumbs no-print"><a href="${hrefStop(key)}">← ${esc(st.n)}</a> · <a href="${hrefLine(id)}">Linie ${esc(id)}</a></p>` +
      `<h2 class="no-print">Fahrplan ${badge(l)} ${esc(st.n)}</h2>` +
      (others.length ? `<div class="chips no-print">Weitere Linien hier: ${others.map((x) => badge(x, "a", `href="${hrefAushang(key, x.id)}" title="Fahrplan Linie ${esc(x.id)}"`)).join("")}</div>` : "") +
      `<div id="aushang-out"><p>Fahrplan wird geladen…</p></div>`;
    showView("aushang");
    let lf;
    try { lf = await getLine(id); } catch (e) {
      if (token === S.token) $("#aushang-out").innerHTML = loadError(e);
      return;
    }
    if (token !== S.token) return;
    const rd = S.meta.ref_dates || {};
    const dirs = Aushang.build(lf, key, S.services, rd, !!l.night);
    const valid = `Stichtage ${["wk", "sa", "su"].filter((d) => rd[d]).map((d) => fmtDM(rd[d])).join(", ")}, Fahrplan gültig ${validText()}, Version ${S.meta.version}`;
    $("#aushang-out").innerHTML = dirs.length
      ? dirs.map((d) => Aushang.html(l, key, d, S.stations, { valid, stopHref: (k) => hrefAushang(k, id) })).join("")
      : `<p>Linie ${esc(id)} fährt an dieser Haltestelle nur an oder endet hier.</p>`;
  }

  // ---------- Linienübersicht ----------
  const endpoints = (l) => {
    const seen = [];
    for (const p of [...l.patterns].sort((a, b) => b.trips - a.trips)) if (!seen.includes(p.to)) seen.push(p.to);
    return seen;
  };
  const routeText = (l) => {
    const e = endpoints(l);
    if (!e.length) return "–";
    return e.length === 1 ? `→ ${e[0]}` : `${e[0]} ↔ ${e[1]}`;
  };
  function showLinien() {
    const groups = [
      ["Straßenbahn", (l) => !l.night && l.modes.includes("tram")],
      ["Bus", (l) => !l.night && !l.modes.includes("tram")],
      ["Nacht", (l) => l.night],
    ];
    let html = `<h2>Linien</h2>`;
    for (const [name, f] of groups) {
      const ls = S.lines.filter(f);
      if (!ls.length) continue;
      html += `<h3 class="group-title">${name}</h3><div class="line-list">` + ls.map((l) => {
        const wk = l.span && l.span.wk;
        const only = l.days.length < 5 ? `<br><small>fährt nur am ${esc(l.days.map(fmtDM).join(", "))}</small>` : "";
        return `<a class="line-row" href="${hrefLine(l.id)}">${badge(l)}<span class="line-route">${esc(routeText(l))}${only}</span>` +
          `<span class="num muted line-span">${wk ? "Mo–Fr " + spanText(wk[0], wk[1]) : "Mo–Fr –"}</span></a>`;
      }).join("") + `</div>`;
    }
    $("#v-linien").innerHTML = html;
    showView("linien");
  }

  // ---------- Linie ----------
  function taktHtml(l) {
    const fmt = (v) => (v == null ? "–" : v > 30 ? "ca. " + v : v);
    const days = ["wk", "sa", "su"].filter((k) => (l.headway && l.headway[k]) || (l.span && l.span[k]));
    if (!days.length) return `<p>Keine Taktangaben vorhanden.</p>`;
    return `<table><thead><tr><th>Zeit</th>${days.map((k) => `<th class="r">${DAY_LABEL[k]}</th>`).join("")}</tr></thead><tbody>` +
      S.meta.bands.map(([b, label]) => `<tr><td class="num">${esc(label)}</td>${days.map((k) => `<td class="r num">${fmt(l.headway && l.headway[k] ? l.headway[k][b] : null)}</td>`).join("")}</tr>`).join("") +
      `<tr><td>Betrieb</td>${days.map((k) => `<td class="r num">${l.span && l.span[k] ? hhmm(l.span[k][0]) + "–<br>" + hhmm(l.span[k][1]) : "–"}</td>`).join("")}</tr></tbody></table>`;
  }
  function gridHtml(cls, pat, trips, from, to) {
    const part = trips.slice(from, to);
    return `<table class="${cls}"><thead><tr><th>Haltestelle</th>${part.map((t) => `<th class="num">${timeOf(t[3][0])}</th>`).join("")}</tr></thead><tbody>` +
      pat.map((s, i) => {
        const nm = S.stations[s] ? `<a href="${hrefStop(s)}">${esc(S.stations[s].n)}</a>` : esc(s);
        return `<tr><td>${nm}</td>${part.map((t) => `<td>${timeOf(t[3][i])}</td>`).join("")}</tr>`;
      }).join("") + `</tbody></table>`;
  }
  async function showLine(id, token) {
    const l = S.byId[id];
    if (!l) return showUnknown(`Linie „${id}“ ist nicht bekannt.`);
    const v = $("#v-linie");
    v.innerHTML =
      `<h2 class="line-head">${badge(l)} <span>${esc(routeText(l))}</span></h2>` +
      `<div class="card takt"><h3>Takt in Minuten</h3><div class="scroll">${taktHtml(l)}</div></div>` +
      `<h3 class="group-title">Linienfahrplan</h3><div id="line-tt"><p>Fahrplan wird geladen…</p></div>`;
    showView("linie");
    let lf;
    try { lf = await getLine(id); } catch (e) {
      if (token === S.token) $("#line-tt").innerHTML = loadError(e);
      return;
    }
    if (token !== S.token) return;
    const counts = lf.patterns.map((_, i) => lf.trips.filter((t) => t[2] === i).length);
    const order = lf.patterns.map((_, i) => i).sort((a, b) => counts[b] - counts[a] || a - b);
    let pi = order[0] ?? 0;
    $("#line-tt").innerHTML =
      `<div class="controls no-print"><div class="field grow">Richtung<div id="line-pat"></div></div>` +
      `<div class="field">Fahrplantag<div id="line-day"></div></div></div>` +
      `<p class="note" id="line-ctx"></p><div id="line-out"></div>`;
    const render = () => {
      const date = effDate();
      const pat = lf.patterns[pi] || [];
      const trips = lf.trips.filter((t) => t[2] === pi && runsOn(t[1], date)).sort((a, b) => (a[3][0] ?? 1e9) - (b[3][0] ?? 1e9));
      $("#line-ctx").textContent = `Linie ${id} → ${lf.heads[pi] || "?"}, ${fmtDay(date)}, ${trips.length} Fahrten`;
      if (!trips.length) { $("#line-out").innerHTML = `<p>Keine Fahrten an diesem Tag in dieser Richtung.</p>`; return; }
      let chunks = "";
      for (let i = 0; i < trips.length; i += PRINT_CHUNK) {
        chunks += `<div class="tt-chunk">${gridHtml("tt", pat, trips, i, i + PRINT_CHUNK)}</div>`;
      }
      $("#line-out").innerHTML =
        `<div class="scroll grid-tt screen-only">${gridHtml("tt", pat, trips, 0, trips.length)}</div>` +
        `<div class="print-only tt-chunks">${chunks}</div>` +
        `<div class="card aushang-links no-print"><h3>Aushangfahrpläne dieser Linie</h3>` +
        `<p class="note">Abfahrten an einer Haltestelle, Stunde für Stunde, für Montag–Freitag, Samstag und Sonntag.</p><div class="stop-links">` +
        pat.slice(0, -1).filter((s) => S.stations[s]).map((s) => `<a href="${hrefAushang(s, id)}">${esc(S.stations[s].n)}</a>`).join("") +
        `</div></div>`;
    };
    const patItems = order.map((i) => ({
      label: `→ ${lf.heads[i] || "?"} · ${lf.patterns[i].length} Halte · ${counts[i]} Fahrten`, i,
    }));
    makeSelect($("#line-pat"), patItems, 0, (k) => { pi = patItems[k].i; render(); }, "Richtung");
    daySelect($("#line-day"), render);
    render();
  }

  // ---------- Karte ----------
  function setTiles() {
    if (!S.map) return;
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    $("#map").classList.toggle("dark", dark);
  }
  async function showMap() {
    showView("karte");
    if (S.map) { S.map.invalidateSize(); return; }
    if (S.mapInit) return;
    const msg = $("#map-msg");
    if (typeof L === "undefined") { msg.hidden = false; msg.textContent = "Kartenbibliothek (Leaflet) konnte nicht geladen werden."; return; }
    S.mapInit = true;
    let ways = {};
    try { ways = await getJson("data/ways.json"); }
    catch (e) { msg.hidden = false; msg.textContent = `Linienverläufe konnten nicht geladen werden: ${e.message}. Es wird die Haltestellenverbindung gezeigt.`; }
    const map = L.map("map", { zoomSnap: 0.5 }).setView([52.125, 11.63], 12);
    S.map = map;
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende', maxZoom: 19, className: "basemap",
    }).addTo(map);
    setTiles();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", setTiles);
    const layers = {};
    const order = [...S.lines].sort((a, b) => a.modes.includes("tram") - b.modes.includes("tram"));
    let hl = null;
    const highlight = (id) => {
      hl = hl === id ? null : id;
      for (const [k, ly] of Object.entries(layers)) ly.setStyle({ opacity: !hl || k === hl ? 0.9 : 0.12 });
      if (hl && layers[hl]) layers[hl].bringToFront();
    };
    for (const l of order) {
      const tram = l.modes.includes("tram") && !l.night;
      const style = { color: lineColor(l), weight: tram ? 5 : 3, opacity: 0.9, dashArray: l.night ? "6 6" : null };
      let geo = (l.ways || []).map((w) => ways[w]).filter(Boolean);
      if (!geo.length && l.patterns[0]) geo = [l.patterns[0].stops.map((s) => S.stations[s]).filter(Boolean).map((s) => [s.lat, s.lon])];
      layers[l.id] = L.polyline(geo, style).addTo(map).bindTooltip(`Linie ${l.id}`, { sticky: true });
      layers[l.id].on("click", () => highlight(l.id));
    }
    $("#chips").innerHTML = S.lines.map((l) => badge(l, "button", `type="button" data-l="${esc(l.id)}" title="Linie ${esc(l.id)} ein-/ausblenden" aria-pressed="true"`)).join("");
    $("#chips").onclick = (e) => {
      const b = e.target.closest("[data-l]"); if (!b) return;
      b.classList.toggle("off");
      b.setAttribute("aria-pressed", String(!b.classList.contains("off")));
      const ly = layers[b.dataset.l];
      b.classList.contains("off") ? ly.remove() : ly.addTo(map);
    };
    for (const [key, s] of Object.entries(S.stations)) {
      L.circleMarker([s.lat, s.lon], { radius: 3, color: "#14201b", weight: 1, fillColor: "#fff", fillOpacity: 1 })
        .bindTooltip(esc(s.n)).bindPopup(`<strong>${esc(s.n)}</strong><br><a href="${hrefStop(key)}">Abfahrten</a>`).addTo(map);
    }
    map.invalidateSize();
  }

  // ---------- Fuß ----------
  function renderFooter() {
    const m = S.meta, b = new Date(m.built);
    const built = isNaN(b) ? esc(m.built) : `${pad(b.getDate())}.${pad(b.getMonth() + 1)}.${b.getFullYear()} ${pad(b.getHours())}:${pad(b.getMinutes())}`;
    $("#foot").innerHTML =
      `<p>Inoffizielle Darstellung, keine Gewähr. Fahrplan: gtfs.de / DELFI e.V. (CC BY 4.0), Datenstand ${esc(validText())}, gebaut ${built}. ` +
      `Linienverläufe: © OpenStreetMap-Mitwirkende (ODbL). Plan: erzeugt mit LOOM (Universität Freiburg).</p>` +
      `<p>Version ${esc(m.version)}</p>`;
  }

  // ---------- Routing ----------
  async function route() {
    const token = ++S.token;
    let h = location.hash.replace(/^#/, "");
    try { h = decodeURIComponent(h); } catch (e) { /* unverändert lassen */ }
    if (!h) h = "plan";
    const base = "Netzplan Magdeburg (inoffiziell)";
    window.scrollTo(0, 0);
    if (h === "plan" || h === "nachtplan") {
      const kind = h === "plan" ? "day" : "night";
      showView(h); document.title = `${h === "plan" ? "Netzplan" : "Nachtplan"} – ${base}`;
      await S.planViews[kind].ensure();
    } else if (h === "linien") {
      showLinien(); document.title = `Linien – ${base}`;
    } else if (h.startsWith("linie-")) {
      document.title = `Linie ${h.slice(6)} – ${base}`;
      await showLine(h.slice(6), token);
    } else if (h.startsWith("halt-")) {
      const k = h.slice(5);
      document.title = `${S.stations[k] ? S.stations[k].n : "Haltestelle"} – ${base}`;
      await showHalt(k, token);
    } else if (h.startsWith("aushang-")) {
      const m = /^aushang-([^-]+)-(.+)$/.exec(h);
      const k = m ? m[1] : "", id = m ? m[2] : "";
      document.title = `Fahrplan ${id} ${S.stations[k] ? S.stations[k].n : ""} – ${base}`;
      await showAushang(k, id, token);
    } else if (h === "karte") {
      document.title = `Karte – ${base}`;
      await showMap();
    } else {
      showUnknown(`Die Adresse „#${h}“ ist unbekannt.`);
    }
  }

  // ---------- Start ----------
  async function boot() {
    for (const t of $$('[role="tab"]')) t.addEventListener("click", () => { location.hash = "#" + t.dataset.tab; });
    $("#print-btn").addEventListener("click", () => { applyPrintMode(); window.print(); });
    window.addEventListener("beforeprint", applyPrintMode);
    try {
      S.meta = await getJson("data/meta.json", true);
      const [lines, stations, services] = await Promise.all(["lines", "stations", "services"].map((n) => getJson(`data/${n}.json`)));
      S.lines = lines; S.stations = stations; S.services = services;
    } catch (e) {
      showState(loadError(e)); return;
    }
    S.byId = Object.fromEntries(S.lines.map((l) => [l.id, l]));
    S.dates = [...new Set(Object.values(S.services).flat())].sort();
    S.stationList = Object.entries(S.stations).map(([key, s]) => ({
      key, n: s.n, lc: s.n.toLowerCase(), words: s.n.toLowerCase().split(/[\s/,.\-()]+/).filter(Boolean), lines: s.lines || [],
    }));
    for (const s of S.stationList) {
      const k = normName(s.n).toLowerCase();
      if (!S.nameToKeys.has(k)) S.nameToKeys.set(k, []);
      S.nameToKeys.get(k).push(s.key);
    }
    try {
      const short = await getJson("assets/plan-short-names.json");
      for (const [full, kurz] of Object.entries(short)) if (!full.startsWith("_")) S.shortInv[normName(kurz)] = normName(full);
    } catch (e) { /* ohne Kurzformen weiter */ }
    renderFooter();
    initSearch();
    S.planViews.day = createPlanView("day");
    S.planViews.night = createPlanView("night");
    window.addEventListener("hashchange", route);
    if (REALTIME_URL) { pollRealtime(); setInterval(pollRealtime, REALTIME_EVERY_MS); }
    await route();
  }
  boot();
}
