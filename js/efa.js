/**
 * Linz AG EFA departure monitor for the tram stop Dornach.
 *
 * Stop 60500960 is "Linz/Donau, Dornach" (the Straßenbahn stop on lines 1 and 2,
 * not the nearby bus stop "VH Dornach"). The public endpoint answers JSON but
 * does not send Access-Control-Allow-Origin, so a page on another origin cannot
 * read it directly. The page tries same-origin /api/departures (Cloudflare
 * Pages), then a free CORS proxy, then this URL.
 */

export const STOP_ID = "60500960";
export const STOP_LABEL = "Dornach";

/** Keyless GET proxy. Reflects the page Origin and needs no account. */
export const CORS_PROXY_PREFIX = "https://proxy.cors.dev/";

const UNI_BOUND = /universit|jku|schumpeter/i;

export function buildEfaUrl() {
  return buildStopMonitorUrl(STOP_ID, 40);
}

export function proxyUrl(target) {
  // The path form (prefix + bare URL) is answered with 400 in Chromium.
  return `${CORS_PROXY_PREFIX}?url=${encodeURIComponent(target)}`;
}

/** Departure monitor for any stop. Same realtime flags as the Dornach board. */
export function buildStopMonitorUrl(stopId, limit = 24) {
  const params = new URLSearchParams({
    locationServerActive: "1",
    stateless: "1",
    outputFormat: "JSON",
    type_dm: "stopID",
    name_dm: String(stopId),
    itdDateTimeDepArr: "dep",
    limit: String(limit),
    mode: "direct",
    useRealtime: "1",
  });
  return `https://www.linzag.at/static/XML_DM_REQUEST?${params.toString()}`;
}

/**
 * Wall-clock parts from EFA are Europe/Vienna local time, not UTC.
 * Two passes settle the CET/CEST offset, including around a DST change.
 */
export function viennaWallTimeToDate(dt) {
  if (!dt) return null;
  const year = Number(dt.year);
  const month = Number(dt.month);
  const day = Number(dt.day);
  const hour = Number(dt.hour);
  const minute = Number(dt.minute);
  if ([year, month, day, hour, minute].some((n) => Number.isNaN(n))) return null;

  const desired = Date.UTC(year, month - 1, day, hour, minute, 0);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Vienna",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const asUtc = (date) => {
    const map = {};
    for (const part of fmt.formatToParts(date)) {
      if (part.type !== "literal") map[part.type] = part.value;
    }
    return Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      Number(map.hour),
      Number(map.minute),
      Number(map.second),
    );
  };

  let utc = desired;
  for (let i = 0; i < 2; i += 1) {
    const offset = asUtc(new Date(utc)) - utc;
    utc = desired - offset;
  }
  return new Date(utc);
}

export function clockLabel(dt) {
  if (!dt) return "";
  const hour = String(dt.hour ?? "").padStart(2, "0");
  const minute = String(dt.minute ?? "").padStart(2, "0");
  return `${hour}:${minute}`;
}

/** Realtime departure is known, not just the timetable. */
export function isMonitored(dep) {
  return String(dep?.servingLine?.realtime) === "1" || dep?.realtimeTripStatus === "MONITORED";
}

/** EFA marks a cancelled trip with a delay of -9999 or a CANCELLED trip status. */
export function isCancelled(dep) {
  return Number(dep?.servingLine?.delay) === -9999
    || /cancel/i.test(String(dep?.realtimeTripStatus || ""));
}

export function isCityboundTram(dep) {
  const line = dep?.servingLine || {};
  const mot = String(line.motType ?? "");
  const product = String(line.name || "");
  const isTram = mot === "4" || /stra(ß|ss)enbahn/i.test(product);
  if (!isTram) return false;
  const destination = String(line.direction || "").trim();
  if (!destination || UNI_BOUND.test(destination)) return false;
  return true;
}

export function asDepartures(json) {
  const raw = json?.departureList;
  if (raw == null) return [];
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw.departure)) return raw.departure;
  if (raw.departure) return [raw.departure];
  return [raw];
}

function stamp(dt) {
  if (!dt) return "x";
  return `${dt.year}${dt.month}${dt.day}${dt.hour}${dt.minute}`;
}

/**
 * Citybound trams only, soonest first.
 * `delayMin` is realtime minus planned, in minutes. Null when the trip is not monitored.
 */
export function parseDepartures(json) {
  if (!json || typeof json !== "object") {
    throw new Error("Die Auskunft hat keine Daten geschickt.");
  }
  if (json.departureList == null && json.dm == null && !Array.isArray(json)) {
    throw new Error("Die Auskunft hat ein unbekanntes Format geschickt.");
  }

  const trips = [];
  for (const dep of asDepartures(json)) {
    if (!isCityboundTram(dep) || isCancelled(dep)) continue;
    const line = dep.servingLine || {};
    const planned = dep.dateTime || null;
    const real = dep.realDateTime || null;
    const monitored = isMonitored(dep);
    const plannedMs = viennaWallTimeToDate(planned)?.getTime() ?? null;
    const realtimeMs =
      monitored && real ? viennaWallTimeToDate(real)?.getTime() ?? null : null;
    const whenMs = realtimeMs ?? plannedMs;
    if (whenMs == null) continue;

    let delayMin = null;
    if (monitored && plannedMs != null && realtimeMs != null) {
      delayMin = Math.round((realtimeMs - plannedMs) / 60000);
    }

    const destination = String(line.direction || "Linz").trim();
    const number = String(line.symbol || line.number || "?").trim();
    trips.push({
      id: `${number}|${destination}|${stamp(planned)}`,
      line: number,
      destination,
      plannedLabel: clockLabel(planned),
      realtimeLabel: realtimeMs != null ? clockLabel(real) : null,
      plannedMs,
      whenMs,
      delayMin,
      monitored: monitored && realtimeMs != null,
    });
  }

  trips.sort((a, b) => a.whenMs - b.whenMs);
  return trips;
}

export function delayInfo(trip) {
  if (!trip.monitored || trip.delayMin == null) {
    return { kind: "plan", text: "ohne Echtzeit" };
  }
  if (trip.delayMin === 0) return { kind: "ok", text: "pünktlich" };
  if (trip.delayMin > 0) return { kind: "late", text: `+${trip.delayMin} Min` };
  const early = Math.abs(trip.delayMin);
  return {
    kind: "early",
    text: early === 1 ? "1 Min früher" : `${early} Min früher`,
  };
}

/** Null once the tram is more than 20s gone. */
export function countdown(whenMs, now = Date.now()) {
  const sec = Math.round((whenMs - now) / 1000);
  if (sec < -20) return null;
  if (sec <= 20) return { text: "jetzt", minutes: 0, urgent: true, now: true };
  const minutes = Math.ceil(sec / 60);
  return {
    text: minutes === 1 ? "1 Min" : `${minutes} Min`,
    minutes,
    urgent: minutes <= 2,
    now: false,
  };
}

export function oracle(minutes) {
  if (minutes <= 0) return "Tür auf, einsteigen!";
  if (minutes === 1) return "Schon am Horizont.";
  if (minutes <= 3) return "Zeit für einen letzten Schluck.";
  if (minutes <= 6) return "Noch schnell die Tasche schließen.";
  if (minutes <= 10) return "Gemütlich bis zur Kante vortasten.";
  return "Die Bim lässt sich Zeit. Du auch.";
}

export function blindText(destination) {
  const raw = String(destination || "STADT").trim();
  if (/solar/i.test(raw)) return "SOLARCITY";
  if (/auwiesen/i.test(raw)) return "AUWIESEN";
  if (/hauptbahn/i.test(raw)) return "HBF";
  if (/remise/i.test(raw)) return "REMISE";
  const upper = raw.toLocaleUpperCase("de-AT");
  return upper.length > 10 ? `${upper.slice(0, 9)}…` : upper;
}
