// Cloudflare Worker: Echtzeit (Verspaetungen) fuer den inoffiziellen MVB-Netzplan.
//
// Holt den deutschlandweiten GTFS-Realtime-Feed von gtfs.de (ca. 7 MB, Protobuf),
// behaelt nur Fahrten der MVB und liefert kleines JSON mit CORS-Freigabe:
//   {"ts": <Unix-Sekunden des Feeds>, "trips": {"<trip_id>": [[stop_sequence, delay_s], ...]}}
// Welche trip_ids zur MVB gehoeren, steht in data/trips.json der Netzplan-Seite.
//
// Einstellungen (Cloudflare: Settings → Variables):
//   SITE_URL  Adresse der Netzplan-Seite, z. B. https://<name>.github.io/mvb-netzplan/
// Antworten werden 30 s im Cloudflare-Cache gehalten, damit der Feed hoechstens
// zweimal pro Minute geladen wird, egal wie viele Leute die Seite offen haben.

const FEED_URL = "https://realtime.gtfs.de/realtime-free.pb";
const CACHE_SECONDS = 30;

// ---- Minimaler Protobuf-Leser (nur was GTFS-Realtime hier braucht) ----
// Feldnummern laut gtfs-realtime.proto:
//   FeedMessage: header=1, entity=2          FeedHeader: timestamp=3
//   FeedEntity: trip_update=3                TripUpdate: trip=1, stop_time_update=2
//   TripDescriptor: trip_id=1                StopTimeUpdate: stop_sequence=1, arrival=2, departure=3
//   StopTimeEvent: delay=1 (int32)

class Reader {
  constructor(buf, pos = 0, end = buf.length) { this.b = buf; this.p = pos; this.end = end; }
  more() { return this.p < this.end; }
  // Varint als Number (genau bis 2^53, reicht fuer Laengen und Zeitstempel)
  varint() {
    let r = 0, mul = 1, byte;
    do { byte = this.b[this.p++]; r += (byte & 0x7f) * mul; mul *= 128; } while (byte & 0x80);
    return r;
  }
  // int32-Varint (negative Werte sind als 10 Bytes kodiert): nur die unteren 32 Bit zaehlen
  int32() {
    let lo = 0, shift = 0, byte;
    do {
      byte = this.b[this.p++];
      if (shift < 32) lo |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return lo | 0;
  }
  tag() { const t = this.varint(); return [Math.floor(t / 8), t & 7]; }
  skip(wire) {
    if (wire === 0) { while (this.b[this.p++] & 0x80); }
    else if (wire === 1) this.p += 8;
    else if (wire === 2) { const n = this.varint(); this.p += n; }
    else if (wire === 5) this.p += 4;
    else throw new Error("Protobuf: unbekannter Wire-Typ " + wire);
  }
  sub() { const n = this.varint(); const r = new Reader(this.b, this.p, this.p + n); this.p += n; return r; }
  string() { const n = this.varint(); const s = DEC.decode(this.b.subarray(this.p, this.p + n)); this.p += n; return s; }
}
const DEC = new TextDecoder();

function readDelay(r) {  // StopTimeEvent → delay oder null
  let d = null;
  while (r.more()) { const [f, w] = r.tag(); if (f === 1 && w === 0) d = r.int32(); else r.skip(w); }
  return d;
}

function readStopTimeUpdate(r) {
  let seq = null, arr = null, dep = null;
  while (r.more()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 0) seq = r.varint();
    else if (f === 2 && w === 2) arr = readDelay(r.sub());
    else if (f === 3 && w === 2) dep = readDelay(r.sub());
    else r.skip(w);
  }
  const d = dep !== null ? dep : arr;
  return seq !== null && d !== null ? [seq, d] : null;
}

function readTripId(r) {  // TripDescriptor → trip_id
  while (r.more()) { const [f, w] = r.tag(); if (f === 1 && w === 2) return r.string(); r.skip(w); }
  return null;
}

// Nimmt das Protobuf und die Menge der MVB-trip_ids; liefert das Ausgabe-Objekt.
export function decodeFeed(buf, tripIds) {
  const top = new Reader(buf);
  const out = { ts: null, trips: {} };
  while (top.more()) {
    const [f, w] = top.tag();
    if (f === 1 && w === 2) {  // header
      const h = top.sub();
      while (h.more()) { const [hf, hw] = h.tag(); if (hf === 3 && hw === 0) out.ts = h.varint(); else h.skip(hw); }
    } else if (f === 2 && w === 2) {  // entity
      const e = top.sub();
      while (e.more()) {
        const [ef, ew] = e.tag();
        if (ef !== 3 || ew !== 2) { e.skip(ew); continue; }
        const tu = e.sub();
        let tid = null; const ups = [];
        while (tu.more()) {
          const [tf, tw] = tu.tag();
          if (tf === 1 && tw === 2) {
            tid = readTripId(tu.sub());
            if (!tripIds.has(tid)) break;  // keine MVB-Fahrt: Rest ueberspringen
          } else if (tf === 2 && tw === 2) {
            const u = readStopTimeUpdate(tu.sub());
            if (u) ups.push(u);
          } else tu.skip(tw);
        }
        if (tid && tripIds.has(tid) && ups.length) out.trips[tid] = ups;
      }
    } else top.skip(w);
  }
  return out;
}

// ---- Worker ----
let tripCache = { at: 0, ids: null };

async function mvbTripIds(siteUrl) {
  // trips.json aendert sich einmal am Tag; 1 h im Speicher halten
  if (tripCache.ids && Date.now() - tripCache.at < 3600e3) return tripCache.ids;
  const r = await fetch(new URL("data/trips.json", siteUrl), { cf: { cacheTtl: 3600 } });
  if (!r.ok) throw new Error("trips.json: HTTP " + r.status);
  tripCache = { at: Date.now(), ids: new Set(Object.keys(await r.json())) };
  return tripCache.ids;
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" };

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const cache = caches.default;
    const key = new Request(new URL("/realtime.json", request.url).toString());
    const hit = await cache.match(key);
    if (hit) return hit;
    try {
      if (!env.SITE_URL) throw new Error("SITE_URL ist nicht gesetzt");
      const [ids, feed] = await Promise.all([mvbTripIds(env.SITE_URL), fetch(FEED_URL)]);
      if (!feed.ok) throw new Error("Feed: HTTP " + feed.status);
      const body = JSON.stringify(decodeFeed(new Uint8Array(await feed.arrayBuffer()), ids));
      const resp = new Response(body, { headers: { ...CORS, "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${CACHE_SECONDS}` } });
      ctx.waitUntil(cache.put(key, resp.clone()));
      return resp;
    } catch (e) {
      return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 502,
        headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
    }
  },
};
