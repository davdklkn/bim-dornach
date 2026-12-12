/**
 * Estimated tram positions along the committed route file.
 * Linz AG does not publish GPS. A vehicle due at a stop in N minutes is placed
 * N minutes of scheduled running time before that stop. Label it as approximate.
 */
import { buildStopMonitorUrl, proxyUrl } from "./efa.js";

/**
 * Stops are spaced so the longest gap on lines 1 and 2, either direction, stays
 * under about 15 minutes. Five stops left a ~40 minute hole between Hauptplatz
 * and solarCity, so trams in that stretch never appeared on a monitor.
 */
export const SAMPLE_STOPS = [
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

function fold(value) {
  return String(value || "")
    .toLowerCase()
    .replaceAll("ä", "a")
    .replaceAll("ö", "o")
    .replaceAll("ü", "u")
    .replaceAll("ß", "ss")
    .replace(/jku/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (value) return [value];
  return [];
}

export function tripsFromDepartureJson(json) {
  const trips = [];
  for (const dep of asList(json?.departureList)) {
    const line = dep.servingLine || {};
    const number = String(line.symbol || line.number || "");
    if (String(line.motType) !== "4" || (number !== "1" && number !== "2")) continue;
    const countdown = Number(dep.countdown);
    if (!Number.isFinite(countdown)) continue;
    const attr = asList(dep.attrs).find((item) => item.name === "AVMSTripID");
    const planned = dep.dateTime || {};
    const id = attr?.value
      || `${number}|${line.stateless}|${line.key}|${planned.hour}:${planned.minute}`;
    const delay = Number(line.delay);
    trips.push({
      id: String(id),
      line: number,
      destination: String(line.direction || ""),
      countdown,
      delayMin: Number.isFinite(delay) ? delay : null,
    });
  }
  return trips;
}

function namesMatch(a, b) {
  const left = fold(a);
  const right = fold(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

export function pickRoute(routes, trip, stopId) {
  const sameLine = routes.filter((route) => route.line === trip.line);
  const exact = sameLine.find((route) => namesMatch(route.direction, trip.destination));
  if (exact) return exact;
  let fallback = null;
  for (const route of sameLine) {
    const here = route.stops.findIndex((stop) => stop.id === stopId);
    const dest = route.stops.findIndex((stop) => namesMatch(stop.name, trip.destination));
    if (here >= 0 && dest >= here) return route;
    if (here >= 0) fallback = route;
  }
  return fallback;
}

function hav(a, b) {
  const R = 6371000;
  const p1 = (a[1] * Math.PI) / 180;
  const p2 = (b[1] * Math.PI) / 180;
  const dp = ((b[1] - a[1]) * Math.PI) / 180;
  const dl = ((b[0] - a[0]) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function prepareRoutes(routes) {
  for (const route of routes) {
    const cum = [0];
    for (let i = 1; i < route.path.length; i += 1) {
      cum.push(cum[i - 1] + hav(route.path[i - 1], route.path[i]));
    }
    route.cum = cum;
  }
  return routes;
}

function distanceForMinute(route, minute) {
  const stops = route.stops;
  const start = stops[0].min;
  const end = stops[stops.length - 1].min;
  const t = Math.min(Math.max(minute, start), end);
  let index = 0;
  while (index < stops.length - 2 && stops[index + 1].min <= t) index += 1;
  const a = stops[index];
  const b = stops[index + 1] || a;
  const span = b.min - a.min;
  const fraction = span > 0 ? (t - a.min) / span : 0;
  return a.dist + (b.dist - a.dist) * Math.min(Math.max(fraction, 0), 1);
}

export function pointOnRoute(route, minute) {
  const stops = route.stops;
  if (!stops?.length || !route.path?.length) return null;
  return pointAtDistance(route, distanceForMinute(route, minute));
}

/** Degrees clockwise from north, along the route at this minute. */
export function headingOnRoute(route, minute) {
  if (!route?.cum?.length) return 0;
  const dist = distanceForMinute(route, minute);
  const last = route.cum[route.cum.length - 1];
  const here = pointAtDistance(route, dist);
  const ahead = pointAtDistance(route, Math.min(dist + 35, last));
  const lat = (here[1] * Math.PI) / 180;
  const dy = ahead[1] - here[1];
  const dx = (ahead[0] - here[0]) * Math.cos(lat);
  if (Math.abs(dx) + Math.abs(dy) < 1e-9) return 0;
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

export function isCitybound(destination) {
  return !/universit|jku/i.test(String(destination || ""));
}

/**
 * Keep the trams already on the map when a refresh fails or comes back empty.
 * A successful non-empty refresh may drop a tram only after it has been missing twice.
 */
export function reconcileVehicles(previous, incoming, ok) {
  if (!ok || !incoming.length) return previous.slice();
  const fresh = new Map(incoming.map((vehicle) => [vehicle.id, vehicle]));
  const merged = [];
  for (const old of previous) {
    const next = fresh.get(old.id);
    if (next) {
      merged.push({ ...next, misses: 0 });
      fresh.delete(old.id);
    } else {
      const misses = (old.misses || 0) + 1;
      if (misses < 2) merged.push({ ...old, misses });
    }
  }
  for (const vehicle of fresh.values()) merged.push({ ...vehicle, misses: 0 });
  return merged;
}

function pointAtDistance(route, dist) {
  const { path, cum } = route;
  if (!cum) return path[0];
  if (dist <= 0) return path[0];
  const last = cum[cum.length - 1];
  if (dist >= last) return path[path.length - 1];
  let index = 1;
  while (index < cum.length && cum[index] < dist) index += 1;
  const prev = index - 1;
  const span = cum[index] - cum[prev] || 1;
  const fraction = (dist - cum[prev]) / span;
  const a = path[prev];
  const b = path[index];
  return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
}

export function locateVehicles(monitors, routes, now = Date.now()) {
  const best = new Map();
  for (const monitor of monitors) {
    for (const trip of monitor.trips || []) {
      const prev = best.get(trip.id);
      if (!prev || trip.countdown < prev.trip.countdown) {
        best.set(trip.id, { trip, stopId: monitor.stopId });
      }
    }
  }
  const vehicles = [];
  for (const { trip, stopId } of best.values()) {
    const route = pickRoute(routes, trip, stopId);
    const stop = route?.stops.find((item) => item.id === stopId);
    if (!route || !stop) continue;
    let atMin = stop.min - trip.countdown;
    const first = route.stops[0];
    if (atMin < -0.2) {
      const waitingAtStart = stop.id === first.id && trip.countdown <= 2;
      if (!waitingAtStart) continue;
      atMin = 0;
    }
    const pos = pointOnRoute(route, atMin);
    if (!pos) continue;
    vehicles.push({
      id: trip.id,
      line: trip.line,
      destination: trip.destination,
      delayMin: trip.delayMin,
      atMin,
      seenAt: now,
      lon: pos[0],
      lat: pos[1],
      direction: route.direction,
    });
  }
  return vehicles;
}

export function positionNow(route, vehicle, now = Date.now()) {
  const elapsedMin = (now - vehicle.seenAt) / 60000;
  return pointOnRoute(route, vehicle.atMin + elapsedMin);
}

async function fetchJson(url, signal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function withTimeout(parent, ms) {
  if (typeof AbortSignal !== "undefined" && AbortSignal.timeout && AbortSignal.any) {
    return AbortSignal.any([parent, AbortSignal.timeout(ms)].filter(Boolean));
  }
  return parent;
}

/** Same-origin bundle, then each stop via the CORS proxy, then Linz AG directly. */
export async function loadMonitors(parent) {
  const signal = parent || new AbortController().signal;
  try {
    const same = new URL("/api/vehicles", window.location.origin).href;
    const bundle = await fetchJson(same, withTimeout(signal, 8000));
    if (bundle?.monitors?.some((monitor) => monitor.trips?.length)) return bundle.monitors;
  } catch (error) {
    if (signal.aborted) throw error;
  }
  const monitors = await Promise.all(SAMPLE_STOPS.map(async (stopId) => {
    const target = buildStopMonitorUrl(stopId);
    for (const step of [
      { url: proxyUrl(target), timeout: 12000 },
      { url: target, timeout: 8000 },
    ]) {
      try {
        const json = await fetchJson(step.url, withTimeout(signal, step.timeout));
        return { stopId, trips: tripsFromDepartureJson(json) };
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    return { stopId, trips: [] };
  }));
  return monitors;
}
