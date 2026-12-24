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
// Keep in step with SAMPLE_STOPS in js/vehicles.js (a test compares them).
const SAMPLE_STOPS = [
  "60500920", // JKU I Universität
  "60501120", // Schumpeterstraße
  "60500960", // Dornach
  "60501050", // Linke Brückenstraße
  "60501010", // Hauptplatz
  "60501720", // Hauptbahnhof
  "60501200", // WIFI/LINZ AG
  "60501110", // Remise Kleinmünchen
  "60501590", // Rädlerweg
  "60501810", // Auwiesen
  "60500410", // Ebelsberg
  "60500014", // solarCity-Zentrum
  "60500296", // solarCity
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

/** EFA's own shape with only the fields js/vehicles.js reads, trams 1 and 2 only. */
function trimDepartures(payload) {
  if (!payload || (payload.departureList === undefined && payload.dm === undefined)) {
    throw new Error("format");
  }
  const raw = payload.departureList;
  const list = [];
  for (const dep of asList(raw?.departure ?? raw)) {
    const line = dep.servingLine || {};
    const number = String(line.symbol || line.number || "");
    if (String(line.motType) !== "4" || (number !== "1" && number !== "2")) continue;
    list.push({
      countdown: dep.countdown,
      dateTime: dep.dateTime,
      realDateTime: dep.realDateTime,
      realtimeTripStatus: dep.realtimeTripStatus,
      attrs: asList(dep.attrs).filter((item) => item.name === "AVMSTripID"),
      servingLine: {
        symbol: number,
        motType: line.motType,
        direction: line.direction,
        delay: line.delay,
        realtime: line.realtime,
        stateless: line.stateless,
        key: line.key,
      },
    });
  }
  return list;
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
      const text = await upstream(monitorUrl(stopId, 24));
      return { stopId, ok: true, departureList: trimDepartures(JSON.parse(text)) };
    } catch {
      return { stopId, ok: false, departureList: [] };
    }
  }));
  if (!monitors.some((monitor) => monitor.ok)) {
    return json({ error: "fetch" }, 502, { "cache-control": "no-store" });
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
