/**
 * Cloudflare Pages advanced-mode worker (single file, no imports).
 *
 * GET /api/departures — Dornach departure monitor (stop 60500960).
 * GET /api/vehicles — trimmed realtime monitors for a few stops on lines 1 and 2,
 *   so the page can estimate positions. There is no public GPS feed.
 * Everything else is the static site via env.ASSETS.
 * On GitHub Pages this file is only a static asset.
 */
const DM = "https://www.linzag.at/static/XML_DM_REQUEST";
const DORNACH =
  `${DM}?locationServerActive=1&stateless=1&outputFormat=JSON&type_dm=stopID&name_dm=60500960&itdDateTimeDepArr=dep&limit=40&mode=direct&useRealtime=1`;
const SAMPLE_STOPS = [
  "60500920",
  "60500960",
  "60501050",
  "60501010",
  "60501720",
  "60501200",
  "60501110",
  "60501150",
  "60501500",
  "60501810",
  "60500410",
  "60500450",
  "60500296",
];
const VEHICLE_TTL_MS = 25000;

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=25",
  "access-control-allow-origin": "*",
};

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extra },
  });
}

function monitorUrl(stopId, limit) {
  return `${DM}?locationServerActive=1&stateless=1&outputFormat=JSON&type_dm=stopID&name_dm=${stopId}&itdDateTimeDepArr=dep&limit=${limit}&mode=direct&useRealtime=1`;
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (value) return [value];
  return [];
}

function trimTrips(payload) {
  const trips = [];
  for (const dep of asList(payload?.departureList)) {
    const line = dep.servingLine || {};
    const number = String(line.symbol || line.number || "");
    if (String(line.motType) !== "4" || (number !== "1" && number !== "2")) continue;
    const countdown = Number(dep.countdown);
    if (!Number.isFinite(countdown)) continue;
    const attr = asList(dep.attrs).find((item) => item.name === "AVMSTripID");
    const planned = dep.dateTime || {};
    const delay = Number(line.delay);
    trips.push({
      id: String(attr?.value || `${number}|${line.stateless}|${line.key}|${planned.hour}:${planned.minute}`),
      line: number,
      destination: String(line.direction || ""),
      countdown,
      delayMin: Number.isFinite(delay) ? delay : null,
    });
  }
  return trips;
}

async function upstream(url) {
  const response = await fetch(url, {
    cf: { cacheTtl: 25, cacheEverything: true },
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.text();
}

async function vehicles() {
  const monitors = await Promise.all(SAMPLE_STOPS.map(async (stopId) => {
    try {
      const text = await upstream(monitorUrl(stopId, 16));
      return { stopId, trips: trimTrips(JSON.parse(text)) };
    } catch {
      return { stopId, trips: [] };
    }
  }));
  if (!monitors.some((monitor) => monitor.trips.length)) {
    return json({ error: "empty", monitors }, 502, { "cache-control": "no-store" });
  }
  return json({ estimated: true, monitors }, 200, { "x-fetched-at": String(Date.now()) });
}

async function cachedVehicles(request) {
  const key = new Request(new URL("/api/vehicles", request.url).href, { method: "GET" });
  try {
    const hit = await caches.default.match(key);
    const fetched = Number(hit?.headers.get("x-fetched-at") || 0);
    if (hit && Date.now() - fetched < VEHICLE_TTL_MS) return hit;
  } catch {
    /* cache unavailable */
  }
  const response = await vehicles();
  if (response.ok) {
    try {
      await caches.default.put(key, response.clone());
    } catch {
      /* ignore */
    }
  }
  return response;
}

async function departures(request) {
  try {
    const body = await upstream(DORNACH);
    return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: JSON_HEADERS });
  } catch {
    return json({ error: "fetch" }, 502, { "cache-control": "no-store" });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const api = url.pathname === "/api/departures" || url.pathname === "/api/vehicles";
    if (api) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: "method" }, 405, { allow: "GET, HEAD", "cache-control": "no-store" });
      }
      if (url.pathname === "/api/vehicles") return cachedVehicles(request);
      return departures(request);
    }
    return env.ASSETS.fetch(request);
  },
};
