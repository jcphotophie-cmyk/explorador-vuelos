// Servidor mínimo (Node 18+, sin dependencias).
// Uso:  TP_TOKEN=tu_token node server.js   ->  http://localhost:3000
// Token gratuito: registro en Travelpayouts (Aviasales Data API).
// Comprueba los parámetros en su documentación: pueden cambiar.
const http = require("http");
const fs = require("fs");
const path = require("path");

const TOKEN = process.env.TP_TOKEN || "";
const PORT = process.env.PORT || 3000;
const BASE = "https://api.travelpayouts.com/aviasales/v3/prices_for_dates";
const cache = new Map(); // clave -> {t, v}
const TTL = 6 * 3600 * 1000;

async function tp(params) {
  const q = new URLSearchParams({ currency: "eur", one_way: "true", sorting: "price", token: TOKEN, ...params });
  const k = q.toString();
  const hit = cache.get(k);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const r = await fetch(`${BASE}?${q}`);
  if (!r.ok) throw new Error("API " + r.status);
  const j = await r.json();
  cache.set(k, { t: Date.now(), v: j.data || [] });
  return j.data || [];
}


// ---- Diccionario de aeropuertos, ciudades y aerolíneas (archivos públicos de Travelpayouts, sin token) ----
const DATA = "https://api.travelpayouts.com/data/";
const norm = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
let DIC = null;
async function jget(url) { const r = await fetch(url); if (!r.ok) throw new Error("data " + r.status); return r.json(); }
async function diccionario() {
  if (DIC) return DIC;
  const [ap, ci, al] = await Promise.all([jget(DATA + "es/airports.json"), jget(DATA + "es/cities.json"), jget(DATA + "en/airlines.json")]);
  const p = {}, l = {}, lugares = [], geo = {}, aps = [];
  const ciudad = {};
  for (const c of ci) { const n = (c.name_translations && c.name_translations.es) || c.name; if (!n) continue; ciudad[c.code] = n; p[c.code] = n; if (c.coordinates && c.coordinates.lat != null) geo[c.code] = { la: c.coordinates.lat, lo: c.coordinates.lon }; lugares.push({ c: c.code, n, p: c.country_code, t: "city" }); }
  for (const a of ap) {
    if (a.flightable === false) continue;
    const an = (a.name_translations && a.name_translations.es) || a.name, cn = ciudad[a.city_code];
    const n = cn && an && norm(an) !== norm(cn) ? cn + " (" + an + ")" : cn || an;
    if (!n) continue;
    if (a.coordinates && a.coordinates.lat != null) { geo[a.code] = { la: a.coordinates.lat, lo: a.coordinates.lon }; aps.push({ c: a.code, n, la: a.coordinates.lat, lo: a.coordinates.lon }); }
    if (ciudad[a.code]) continue;
    p[a.code] = n;
    lugares.push({ c: a.code, n, p: a.country_code, t: "airport" });
  }
  for (const a of al) if (a.code && a.name) l[a.code] = a.name;
  for (const x of lugares) x.k = norm(x.n);
  DIC = { p, l, lugares, geo, aps };
  return DIC;
}
function km(a, b) {
  const r = Math.PI / 180, dl = (b.lo - a.lo) * r, dp = (b.la - a.la) * r;
  const x = Math.sin(dp / 2) ** 2 + Math.cos(a.la * r) * Math.cos(b.la * r) * Math.sin(dl / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
}
function buscar(d, q) {
  const Q = norm(q), U = q.trim().toUpperCase();
  return d.lugares
    .map(x => ({ x, s: x.c === U ? 0 : x.k.startsWith(Q) ? 1 : x.k.includes(Q) ? 2 : 9 }))
    .filter(r => r.s < 9)
    .sort((a, b) => a.s - b.s || (a.x.t === "city" ? 0 : 1) - (b.x.t === "city" ? 0 : 1))
    .slice(0, 8)
    .map(r => ({ c: r.x.c, n: r.x.n, p: r.x.p }));
}

const ok = /^[A-Z]{3}$/, okMes = /^\d{4}-\d{2}$/;

const leg = (de, a, x) => ({ de, a, precio: x.price, escalas: x.transfers || 0, aerolinea: x.airline || "", sale: x.departure_at || "", duracion: x.duration || null });

async function route(u) {
  const p = u.searchParams;
  if (u.pathname === "/api/estado") return { ok: !!TOKEN };
  if (!TOKEN) throw new Error("Falta TP_TOKEN");
  if (u.pathname === "/api/diccionario") { const d = await diccionario(); return { p: d.p, l: d.l }; }
  if (u.pathname === "/api/lugares") { const q = (p.get("q") || "").trim(); return { lugares: q.length < 2 ? [] : buscar(await diccionario(), q) }; }
  if (u.pathname === "/api/cercanos") {
    const c = p.get("c") || "", d = await diccionario(), g = d.geo[c];
    if (!g) return { cercanos: [] };
    return { cercanos: d.aps.filter(a => a.c !== c).map(a => ({ c: a.c, n: a.n, km: Math.round(km(g, a)) })).filter(a => a.km <= 250).sort((a, b) => a.km - b.km).slice(0, 3) };
  }
  const o = p.get("o"), mes = p.get("mes");
  if (!ok.test(o || "") || !okMes.test(mes || "")) throw new Error("Parámetros no válidos");
  if (u.pathname === "/api/precio") {
    const d = p.get("d");
    if (!ok.test(d || "")) throw new Error("Destino no válido");
    const [x] = await tp({ origin: o, destination: d, departure_at: mes, limit: "1" });
    return x ? { precio: x.price, escalas: x.transfers, aerolinea: x.airline } : { precio: null };
  }
  if (u.pathname === "/api/calendario") {
    const d = p.get("d");
    if (!ok.test(d || "")) throw new Error("Destino no válido");
    const xs = await tp({ origin: o, destination: d, departure_at: mes, limit: "100", ...(p.get("directo") === "1" ? { direct: "true" } : {}) });
    const dias = {};
    for (const x of xs) {
      const f = (x.departure_at || "").slice(0, 10);
      if (f && (!dias[f] || x.price < dias[f].precio)) dias[f] = { f, precio: x.price, aerolinea: x.airline, escalas: x.transfers || 0, duracion: x.duration || null };
    }
    return { dias: Object.values(dias).sort((a, b) => (a.f < b.f ? -1 : 1)) };
  }
  if (u.pathname === "/api/explorar") {
    const dr = p.get("directo") === "1";
    const xs = await tp({ origin: o, departure_at: mes, unique: "true", limit: dr ? "100" : "30", ...(dr ? { direct: "true" } : {}) });
    return {
      destinos: xs.map(x => ({ destino: x.destination, precio: x.price, escalas: x.transfers, aerolinea: x.airline, duracion: x.duration || null })),
    };
  }
  if (u.pathname === "/api/ruta") {
    // Directo + combinaciones de 2 vuelos directos por un hub. Con "dia" valida la espera real en el hub.
    const d = p.get("d"), dia = p.get("dia");
    if (!ok.test(d || "") || d === o) throw new Error("Destino no válido");
    const day = /^\d{4}-\d{2}-\d{2}$/.test(dia || "") ? dia : null;
    const when = day || mes;
    const sig = day ? new Date(Date.parse(day + "T00:00:00Z") + 864e5).toISOString().slice(0, 10) : null;
    const [dir, hubs] = await Promise.all([
      tp({ origin: o, destination: d, departure_at: when, limit: "1" }),
      tp({ origin: o, departure_at: when, unique: "true", direct: "true", limit: "30" }),
    ]);
    const hs = hubs.filter(h => h.destination !== d).slice(0, 12);
    const segundos = await Promise.all(hs.map(async h => {
      const q = { origin: h.destination, destination: d, direct: "true", limit: day ? "10" : "1" };
      const a = await tp({ ...q, departure_at: when }).catch(() => []);
      if (!day) return a;
      const b = await tp({ ...q, departure_at: sig }).catch(() => []);
      return a.concat(b);
    }));
    const T = x => Date.parse(x), MIN = ms => Math.round(ms / 6e4);
    const rutas = [];
    if (dir[0]) {
      const x = dir[0];
      rutas.push({ tramos: [leg(o, d, x)], total: x.price, minutos: x.duration || null, esperaMin: null });
    }
    hs.forEach((h, i) => {
      let best = null;
      for (const y of segundos[i]) {
        let espera = null, minutos, estimado = false;
        if (day) {
          if (!h.departure_at || !y.departure_at || !h.duration) continue;
          espera = MIN(T(y.departure_at) - (T(h.departure_at) + h.duration * 6e4));
          if (!(espera >= 60 && espera <= 720)) continue;
          minutos = MIN(T(y.departure_at) + (y.duration || 0) * 6e4 - T(h.departure_at));
        } else {
          minutos = (h.duration || 0) + (y.duration || 0) + 180; // espera supuesta de 3 h
          estimado = true;
        }
        const total = h.price + y.price;
        const des = Math.max(h.price, y.price) / Math.min(h.price, y.price) > 2.2;
        const r = { tramos: [leg(o, h.destination, h), leg(h.destination, d, y)], total, minutos, esperaMin: espera, estimado, desequilibrado: des };
        if (!best || total + 20 * minutos / 60 < best.total + 20 * best.minutos / 60) best = r;
      }
      if (best) rutas.push(best);
    });
    rutas.sort((a, b) => (a.total + 20 * (a.minutos || 600) / 60) - (b.total + 20 * (b.minutos || 600) / 60));
    return { rutas: rutas.slice(0, 12), dia: day };
  }
  return null;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (u.pathname.startsWith("/api/")) {
      const out = await route(u);
      res.writeHead(out ? 200 : 404, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(out || { error: "no existe" }));
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(fs.readFileSync(path.join(__dirname, "index.html")));
  } catch (e) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: e.message }));
  }
}).listen(PORT, () => console.log("http://localhost:" + PORT));
