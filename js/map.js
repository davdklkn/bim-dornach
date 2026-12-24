import { STOP_ID } from "./efa.js";
import {
  advance,
  headingOnRoute,
  isCitybound,
  loadMonitors,
  locateVehicles,
  minutesTo,
  nextStop,
  pointOnRoute,
  prepareRoutes,
  reconcileVehicles,
  shownMinute,
} from "./vehicles.js";

const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const REFRESH_MS = 30000;
const RETRY_MS = [8000, 15000, 30000, 60000];
/** Pins sit this many pixels to the right of travel, so passing trams stay apart. */
const SIDE_PX = 9;

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const clock = new Intl.DateTimeFormat("de-AT", {
  timeZone: "Europe/Vienna",
  hour: "2-digit",
  minute: "2-digit",
});
const statusEl = document.getElementById("map-status");

/** id → { marker, vehicle, route, minute, drawnAt, popup } */
const pins = new Map();
let map;
let routes = [];
let vehicles = [];
let casings = [];
let zooming = false;
let controller = null;
let refreshTimer = 0;
let failures = 0;
let freshAt = 0;

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setStatus(text) {
  if (statusEl && statusEl.textContent !== text) statusEl.textContent = text;
}

function applyTheme() {
  const mode = document.documentElement.dataset.theme || "tag";
  const holder = document.getElementById("map");
  holder.classList.toggle("is-dark", mode === "nacht");
  holder.classList.toggle("is-neon", mode === "neon");
  for (const casing of casings) casing.setStyle({ color: mode === "tag" ? "#ffffff" : "#0b1020" });
}

function drawRoutes() {
  const L = window.L;
  const latLngs = (route) => route.path.map(([lon, lat]) => [lat, lon]);
  // Both lines share the track to Simonystraße: line 2 is drawn wide with
  // line 1 on top, so both colours stay visible.
  const drawn = [...routes].sort((a, b) => Number(b.line) - Number(a.line));
  casings = drawn.map((route) => L.polyline(latLngs(route), {
    weight: 10,
    opacity: 0.9,
    interactive: false,
  }).addTo(map));
  for (const route of drawn) {
    L.polyline(latLngs(route), {
      color: route.color,
      weight: route.line === "2" ? 7 : 3.5,
      opacity: 1,
      interactive: false,
    }).addTo(map);
  }

  const seen = new Set();
  for (const stop of routes.flatMap((route) => route.stops)) {
    if (seen.has(stop.id)) continue;
    seen.add(stop.id);
    const dornach = stop.id === STOP_ID;
    L.circleMarker([stop.lat, stop.lon], {
      radius: dornach ? 8 : 3.5,
      color: dornach ? "#0e8a45" : "#241910",
      weight: dornach ? 3 : 1,
      fillColor: dornach ? "#3ddc84" : "#fff",
      fillOpacity: 1,
    }).addTo(map).bindTooltip(esc(stop.name), {
      permanent: dornach,
      pane: dornach ? "label" : "tooltipPane",
      direction: "right",
      className: dornach ? "dornach-tip" : "stop-tip",
      offset: [8, 0],
    });
  }
}

function showDornach() {
  const stop = routes[0]?.stops.find((item) => item.id === STOP_ID);
  if (stop) map.setView([stop.lat, stop.lon], 15);
}

function showAll() {
  map.closePopup();
  const points = routes.flatMap((route) => route.path.map(([lon, lat]) => [lat, lon]));
  if (points.length) map.fitBounds(points, { padding: [18, 18] });
}

function icon(vehicle) {
  const bound = isCitybound(vehicle) ? "pin-in" : "pin-out";
  const plan = vehicle.delayMin == null ? " is-plan" : "";
  return window.L.divIcon({
    className: "tram-pin",
    html: `<span class="pin ${bound}${plan}"><i class="hdg"></i><span class="mm line-${vehicle.line}">${vehicle.line}</span></span>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -12],
  });
}

function inMinutes(value) {
  const minutes = Math.round(value);
  return minutes < 1 ? "jetzt" : `in ~${minutes} Min`;
}

function delayText(delayMin) {
  if (delayMin == null) return "nur Fahrplan, ohne Echtzeit";
  if (delayMin === 0) return "pünktlich";
  return delayMin > 0 ? `+${delayMin} Min` : `${-delayMin} Min früher`;
}

function popupHtml(vehicle, route, now) {
  const lines = [`<strong>Linie ${vehicle.line} → ${esc(vehicle.destination)}</strong>`];
  const next = nextStop(route, vehicle, now);
  if (next) lines.push(`Nächster Halt: ${esc(next.name)} ${inMinutes(next.inMin)}`);
  const dornach = minutesTo(route, vehicle, STOP_ID, now);
  if (dornach != null && next?.name !== "Dornach") lines.push(`Dornach ${inMinutes(dornach)}`);
  lines.push(`${delayText(vehicle.delayMin)} · ungefährer Standort`);
  return lines.join("<br>");
}

function draw(pin, now) {
  const { route, marker, vehicle } = pin;
  pin.minute = advance(pin.minute, shownMinute(vehicle, now), now - pin.drawnAt);
  pin.drawnAt = now;
  const [lon, lat] = pointOnRoute(route, pin.minute);
  marker.setLatLng([lat, lon]);

  const heading = headingOnRoute(route, pin.minute);
  const body = marker.getElement()?.querySelector(".pin");
  if (body) {
    const side = ((heading + 90) * Math.PI) / 180;
    body.style.transform = `translate(${(Math.sin(side) * SIDE_PX).toFixed(1)}px, ${(-Math.cos(side) * SIDE_PX).toFixed(1)}px)`;
    body.firstElementChild.style.transform = `rotate(${heading.toFixed(1)}deg) translateY(-16px)`;
  }
  if (marker.isPopupOpen()) {
    const html = popupHtml(vehicle, route, now);
    if (html !== pin.popup) {
      pin.popup = html;
      marker.setPopupContent(html);
    }
  }
}

function syncPins() {
  const now = Date.now();
  const live = new Set(vehicles.map((vehicle) => vehicle.id));
  for (const [id, pin] of pins) {
    if (live.has(id)) continue;
    pin.marker.remove();
    pins.delete(id);
  }
  for (const vehicle of vehicles) {
    const route = routes.find((item) =>
      item.line === vehicle.line && item.direction === vehicle.direction);
    let pin = pins.get(vehicle.id);
    if (!pin) {
      const [lon, lat] = pointOnRoute(route, shownMinute(vehicle, now));
      const marker = window.L.marker([lat, lon], {
        icon: icon(vehicle),
        zIndexOffset: 500,
        title: `Linie ${vehicle.line} → ${vehicle.destination}`,
      }).addTo(map);
      pin = { marker, vehicle, route, minute: null, drawnAt: now, popup: "" };
      pins.set(vehicle.id, pin);
      const made = pin;
      marker.bindPopup(() => popupHtml(made.vehicle, made.route, Date.now()));
      // Pan the popup into view once, then let the user move the map freely.
      marker.on("popupopen", ({ popup }) => { popup.options.autoPan = false; });
      marker.on("popupclose", ({ popup }) => { popup.options.autoPan = true; });
    } else {
      const hadPlan = pin.vehicle.delayMin == null;
      if (pin.route !== route) pin.minute = null;
      pin.vehicle = vehicle;
      pin.route = route;
      if (hadPlan !== (vehicle.delayMin == null)) pin.marker.setIcon(icon(vehicle));
    }
    draw(pin, now);
  }
}

function tick() {
  if (document.hidden || zooming) return;
  const now = Date.now();
  const alive = reconcileVehicles(vehicles, [], false, now);
  if (alive.length !== vehicles.length) {
    vehicles = alive;
    syncPins();
    report();
    return;
  }
  for (const pin of pins.values()) draw(pin, now);
}

function report() {
  const count = vehicles.length === 1 ? "1 Bim" : `${vehicles.length} Bims`;
  if (!failures) {
    setStatus(vehicles.length
      ? `${count} unterwegs · geschätzter Standort · Stand ${clock.format(freshAt)}`
      : "Gerade keine Bim auf der Karte");
  } else {
    setStatus(vehicles.length
      ? `${count} · gerade keine neuen Daten, hochgerechnet seit ${clock.format(freshAt)}`
      : "Standorte gerade nicht erreichbar");
  }
}

async function refresh() {
  clearTimeout(refreshTimer);
  controller?.abort();
  const ctrl = new AbortController();
  controller = ctrl;
  let ok = false;
  try {
    const monitors = await loadMonitors(ctrl.signal);
    if (ctrl.signal.aborted) return;
    ok = monitors.some((monitor) => monitor.ok);
    const now = Date.now();
    vehicles = reconcileVehicles(vehicles, ok ? locateVehicles(monitors, routes, now) : [], ok, now);
    if (ok) freshAt = now;
  } catch (error) {
    if (ctrl.signal.aborted) return;
    console.error(error);
  }
  failures = ok ? 0 : failures + 1;
  syncPins();
  report();
  refreshTimer = setTimeout(refresh, ok
    ? REFRESH_MS
    : RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
}

async function boot() {
  const holder = document.getElementById("map");
  if (!holder || !window.L) {
    setStatus("Karte konnte nicht geladen werden");
    return;
  }
  map = window.L.map(holder, { scrollWheelZoom: false, zoomSnap: 0.25, zoomDelta: 1 }).setView([48.3318, 14.3125], 13);
  window.L.tileLayer(OSM, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(map);
  // Below the tram pins (600), so the Dornach sign never hides a tram.
  map.createPane("label").style.zIndex = 550;
  map.on("zoomstart", () => { zooming = true; });
  map.on("zoomend", () => { zooming = false; });
  try {
    const response = await fetch(new URL("../data/routes.json", import.meta.url));
    if (!response.ok) throw new Error(String(response.status));
    routes = prepareRoutes((await response.json()).routes);
  } catch {
    setStatus("Routen gerade nicht da");
    return;
  }
  drawRoutes();
  applyTheme();
  new MutationObserver(applyTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  showAll();
  document.getElementById("map-dornach")?.addEventListener("click", showDornach);
  document.getElementById("map-all")?.addEventListener("click", showAll);

  // At street scale a tram moves well under a pixel in 100 ms.
  setInterval(tick, reduced.matches ? 5000 : 100);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearTimeout(refreshTimer);
      controller?.abort();
    } else {
      refresh();
    }
  });
  if (!document.hidden) refresh();
}

boot();
