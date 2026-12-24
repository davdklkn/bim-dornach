/**
 * Estimated tram positions along the committed route file.
 * Linz AG does not publish GPS. A tram due at a stop at time T is placed
 * (T - now) of scheduled running time before that stop. Label it as approximate.
 *
 * Positions hang on the absolute departure time, not on EFA's whole-minute
 * countdown: that one stays the same between two refreshes, so trams used to
 * jump back by up to a minute every 30 seconds.
 */
import {
  asDepartures,
  buildStopMonitorUrl,
  isCancelled,
  isMonitored,
  proxyUrl,
  viennaWallTimeToDate,
} from "./efa.js";
import { fetchApi, fetchJson } from "./net.js";

/**
 * Stops are spaced so the longest gap on lines 1 and 2, either direction, stays
 * under 15 minutes. The stop just before each terminus is included: a terminus
 * only lists trams leaving it, so arriving trams would vanish on the last leg.
 * Keep in step with SAMPLE_STOPS in _worker.js (a test compares them).
 */
export const SAMPLE_STOPS = [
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

const MINUTE = 60000;
/** Show a tram waiting at its first stop this long before it leaves. */
const WAIT_MIN = 2;
/** Without fresh data an estimate is worthless after this long. */
const MAX_AGE_MS = 10 * MINUTE;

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
  return value ? [value] : [];
}

export function tripsFromDepartureJson(json, now = Date.now()) {
  const trips = [];
  for (const dep of asDepartures(json)) {
    const line = dep.servingLine || {};
    const number = String(line.symbol || line.number || "");
    if (String(line.motType) !== "4" || (number !== "1" && number !== "2")) continue;
    if (isCancelled(dep)) continue;

    const plannedMs = viennaWallTimeToDate(dep.dateTime)?.getTime() ?? null;
    const realMs = isMonitored(dep)
      ? viennaWallTimeToDate(dep.realDateTime)?.getTime() ?? null
      : null;
    let dueMs = realMs ?? plannedMs;
    if (dueMs == null) {
      const countdown = Number.parseFloat(dep.countdown);
      if (!Number.isFinite(countdown)) continue;
      dueMs = now + countdown * MINUTE;
    }

    // The trip id must be the same at every stop, so no departure time in it
    // unless there is nothing better.
    const attr = asList(dep.attrs).find((item) => item.name === "AVMSTripID");
    const planned = dep.dateTime || {};
    const id = attr?.value
      || `${number}|${line.stateless}|${line.key || `${planned.hour}:${planned.minute}`}`;
    trips.push({
      id: String(id),
      line: number,
      destination: String(line.direction || "").trim(),
      // "H" (hin) or "R" (retour) in e.g. esg:01001:E:H:f26
      way: /:([HR]):/.exec(String(line.stateless || ""))?.[1] || null,
      dueMs,
      delayMin: realMs != null && plannedMs != null
        ? Math.round((realMs - plannedMs) / MINUTE)
        : null,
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

function stopOn(route, stopId) {
  return route.stops.find((stop) => stop.id === stopId);
}

function endStop(route, destination) {
  return route.stops.find((stop) => namesMatch(stop.name, destination)) || null;
}

/**
 * Which direction a trip runs. In order: the terminus name, a destination
 * further down the line, the order in which several stops see the tram, and
 * finally the H/R flag as used by trips whose direction is already known.
 * Null when nothing settles it: no pin is better than one going the wrong way.
 */
export function pickRoute(routes, trip, sightings, ways = new Map()) {
  const sameLine = routes.filter((route) => route.line === trip.line);
  const exact = sameLine.find((route) => namesMatch(route.direction, trip.destination));
  if (exact) return exact;
  for (const route of sameLine) {
    const here = stopOn(route, sightings[0].stopId);
    const end = endStop(route, trip.destination);
    if (here && end && end.min > here.min) return route;
  }
  const first = sightings[0];
  const last = sightings[sightings.length - 1];
  if (last.trip.dueMs > first.trip.dueMs) {
    for (const route of sameLine) {
      const a = stopOn(route, first.stopId);
      const b = stopOn(route, last.stopId);
      if (a && b && b.min > a.min) return route;
    }
  }
  return ways.get(`${trip.line}${trip.way}`) || null;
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
  const from = Math.max(0, Math.min(dist, last - 35));
  const here = pointAtDistance(route, from);
  const ahead = pointAtDistance(route, from + 35);
  const lat = (here[1] * Math.PI) / 180;
  const dy = ahead[1] - here[1];
  const dx = (ahead[0] - here[0]) * Math.cos(lat);
  if (Math.abs(dx) + Math.abs(dy) < 1e-9) return 0;
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

export function isCitybound(vehicle) {
  return !/universit/i.test(vehicle.direction);
}

/** Position in route minutes, before clamping to the ends. */
export function minuteAt(vehicle, now = Date.now()) {
  return vehicle.stopMin + (now - vehicle.dueMs) / MINUTE;
}

/** Position to draw: waits at the first stop, stays at the last one. */
export function shownMinute(vehicle, now = Date.now()) {
  return Math.min(Math.max(minuteAt(vehicle, now), 0), vehicle.endMin);
}

/**
 * Move the drawn position toward a new estimate. Trams do not reverse: when
 * the estimate falls back a little the pin waits, when it runs ahead the pin
 * catches up at a few times normal speed. Large corrections jump.
 */
export function advance(shown, target, elapsedMs) {
  if (shown == null || Math.abs(target - shown) > 2) return target;
  if (target <= shown) return shown;
  return Math.min(target, shown + (Math.max(elapsedMs, 0) / MINUTE) * 5);
}

/** The next stop with its estimated time, or null at the end of the trip. */
export function nextStop(route, vehicle, now = Date.now()) {
  const minute = minuteAt(vehicle, now);
  const stop = route.stops.find((item) => item.min >= minute && item.min <= vehicle.endMin);
  return stop ? { name: stop.name, inMin: stop.min - minute } : null;
}

/** Minutes until the tram reaches a stop, null if it has passed or ends before. */
export function minutesTo(route, vehicle, stopId, now = Date.now()) {
  const stop = stopOn(route, stopId);
  if (!stop || stop.min > vehicle.endMin) return null;
  const left = stop.min - minuteAt(vehicle, now);
  return left >= 0 ? left : null;
}

/**
 * Merge a refresh into the trams already on the map. A failed or empty one
 * keeps them. A good one drops a tram after it was missing twice, unless it is
 * on its last leg, which no monitor covers. Arrived trams and estimates that
 * were not confirmed for too long go in any case.
 */
export function reconcileVehicles(previous, incoming, ok, now = Date.now()) {
  const alive = previous.filter((vehicle) =>
    minuteAt(vehicle, now) <= vehicle.endMin + 0.5 && now - vehicle.seenAt < MAX_AGE_MS);
  if (!ok || !incoming.length) return alive;
  const fresh = new Set(incoming.map((vehicle) => vehicle.id));
  const kept = [];
  for (const old of alive) {
    if (fresh.has(old.id)) continue;
    const misses = (old.misses || 0) + 1;
    const lastLeg = old.lastSeenMin != null && minuteAt(old, now) >= old.lastSeenMin;
    if (misses < 2 || lastLeg) kept.push({ ...old, misses });
  }
  return [...kept, ...incoming.map((vehicle) => ({ ...vehicle, misses: 0 }))];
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

/**
 * A stop upstream of the estimate should list the tram too. If it answered,
 * looks far enough ahead and does not, the trip starts further down the line
 * (e.g. out of the depot) and is not on the road yet.
 */
function startsLater(route, monitors, sighting, minute) {
  const here = stopOn(route, sighting.stopId);
  return monitors.some((monitor) => {
    if (monitor.ok === false || !monitor.trips?.length) return false;
    const stop = stopOn(route, monitor.stopId);
    if (!stop || stop.min >= here.min || stop.min < minute + 1.5) return false;
    const expected = sighting.trip.dueMs - (here.min - stop.min) * MINUTE;
    return Math.max(...monitor.trips.map((trip) => trip.dueMs)) > expected + 2 * MINUTE;
  });
}

export function locateVehicles(monitors, routes, now = Date.now()) {
  const byTrip = new Map();
  for (const monitor of monitors) {
    for (const trip of monitor.trips || []) {
      if (!byTrip.has(trip.id)) byTrip.set(trip.id, []);
      byTrip.get(trip.id).push({ trip, stopId: monitor.stopId });
    }
  }

  const ways = new Map();
  for (const [{ trip }] of byTrip.values()) {
    const route = trip.way && routes.find((item) =>
      item.line === trip.line && namesMatch(item.direction, trip.destination));
    if (route) ways.set(`${trip.line}${trip.way}`, route);
  }

  const vehicles = [];
  for (const [id, sightings] of byTrip) {
    sightings.sort((a, b) => a.trip.dueMs - b.trip.dueMs);
    const route = pickRoute(routes, sightings[0].trip, sightings, ways);
    if (!route) continue;
    const onRoute = sightings.filter((item) => stopOn(route, item.stopId));
    // The next stop ahead knows best. One the tram should have left already is
    // only used when nothing further down the line sees it.
    const sighting = onRoute.find((item) => item.trip.dueMs >= now - MINUTE / 2)
      || onRoute[onRoute.length - 1];
    if (!sighting) continue;

    const { trip, stopId } = sighting;
    const stop = stopOn(route, stopId);
    const end = endStop(route, trip.destination);
    const vehicle = {
      id,
      line: trip.line,
      destination: trip.destination,
      direction: route.direction,
      delayMin: trip.delayMin,
      stopMin: stop.min,
      dueMs: trip.dueMs,
      endMin: (end && end.min >= stop.min ? end : route.stops[route.stops.length - 1]).min,
      seenAt: now,
    };
    // Past this minute no monitor can see the tram any more. Unknown for a
    // short working whose destination is not on the route.
    const watched = route.stops.filter((item) =>
      end && item.min < end.min && monitors.some((monitor) => monitor.stopId === item.id));
    vehicle.lastSeenMin = watched.length ? watched[watched.length - 1].min : null;

    const minute = minuteAt(vehicle, now);
    if (minute < -WAIT_MIN || minute > vehicle.endMin + 0.5) continue;
    if (startsLater(route, monitors, sighting, minute)) continue;
    vehicles.push(vehicle);
  }
  return vehicles;
}

function toMonitor(stopId, json) {
  // An EFA answer always has these keys, a proxy error page does not.
  if (!json || (json.departureList === undefined && json.dm === undefined)) {
    throw new Error("Unbekanntes Format");
  }
  return { stopId, ok: true, trips: tripsFromDepartureJson(json) };
}

/** Same-origin bundle, then each stop via the CORS proxy, then Linz AG directly. */
export async function loadMonitors(signal) {
  try {
    const bundle = await fetchApi("/api/vehicles", { signal, timeout: 8000 });
    const monitors = bundle.monitors.map((item) =>
      item.ok ? toMonitor(item.stopId, item) : { stopId: item.stopId, ok: false, trips: [] });
    if (monitors.some((monitor) => monitor.ok)) return monitors;
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  return Promise.all(SAMPLE_STOPS.map(async (stopId) => {
    const target = buildStopMonitorUrl(stopId);
    for (const [url, timeout] of [[proxyUrl(target), 12000], [target, 4000]]) {
      try {
        return toMonitor(stopId, await fetchJson(url, { signal, timeout }));
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    return { stopId, ok: false, trips: [] };
  }));
}
