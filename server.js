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
