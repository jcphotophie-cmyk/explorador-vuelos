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

const ok = /^[A-Z]{3}$/, okMes = /^\d{4}-\d{2}$/;

const leg = (de, a, x) => ({ de, a, precio: x.price, escalas: x.transfers || 0, aerolinea: x.airline || "" });

async function route(u) {
  const p = u.searchParams;
  if (u.pathname === "/api/estado") return { ok: !!TOKEN };
  if (!TOKEN) throw new Error("Falta TP_TOKEN");
  const o = p.get("o"), mes = p.get("mes");
  if (!ok.test(o || "") || !okMes.test(mes || "")) throw new Error("Parámetros no válidos");
  if (u.pathname === "/api/precio") {
    const d = p.get("d");
    if (!ok.test(d || "")) throw new Error("Destino no válido");
    const [x] = await tp({ origin: o, destination: d, departure_at: mes, limit: "1" });
    return x ? { precio: x.price, escalas: x.transfers, aerolinea: x.airline } : { precio: null };
  }
  if (u.pathname === "/api/explorar") {
    const xs = await tp({ origin: o, departure_at: mes, unique: "true", limit: "30" });
    return {
      destinos: xs.map(x => ({ destino: x.destination, precio: x.price, escalas: x.transfers, aerolinea: x.airline })),
    };
  }
  if (u.pathname === "/api/ruta") {
    // Directo (o con las escalas que dé la API) + combinaciones de 2 vuelos directos pasando por un hub.
    const d = p.get("d");
    if (!ok.test(d || "") || d === o) throw new Error("Destino no válido");
    const [dir, hubs] = await Promise.all([
      tp({ origin: o, destination: d, departure_at: mes, limit: "1" }),
      tp({ origin: o, departure_at: mes, unique: "true", direct: "true", limit: "30" }),
    ]);
    const hs = hubs.filter(h => h.destination !== d).slice(0, 12);
    const segundos = await Promise.all(
      hs.map(h => tp({ origin: h.destination, destination: d, departure_at: mes, direct: "true", limit: "1" }).catch(() => []))
    );
    const rutas = [];
    if (dir[0]) {
      const x = dir[0];
      rutas.push({ tramos: [leg(o, d, x)], total: x.price, score: x.price + 25 * (x.transfers || 0) });
    }
    hs.forEach((h, i) => {
      const y = segundos[i][0];
      if (!y) return;
      const total = h.price + y.price;
      const des = Math.max(h.price, y.price) / Math.min(h.price, y.price) > 2.2;
      rutas.push({
        tramos: [leg(o, h.destination, h), leg(h.destination, d, y)],
        total, desequilibrado: des, score: total + 25 + (des ? 30 : 0),
      });
    });
    rutas.sort((a, b) => a.score - b.score);
    return { rutas: rutas.slice(0, 6) };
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
