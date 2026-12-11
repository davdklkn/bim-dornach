import { loadMonitors, locateVehicles, positionNow, prepareRoutes } from "./vehicles.js";

const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const markers = new Map();
let map;
let tiles;
let routes = [];
let vehicles = [];
let frame = 0;

function theme() {
  return document.documentElement.dataset.theme || "tag";
}

function setTiles() {
  if (!map || !window.L) return;
  const mode = theme();
  if (tiles) map.removeLayer(tiles);
  tiles = window.L.tileLayer(OSM, {
    attribution: ATTRIBUTION,
    maxZoom: 19,
  }).addTo(map);
  const frame = document.getElementById("map");
  frame?.classList.toggle("is-dark", mode === "nacht");
  frame?.classList.toggle("is-neon", mode === "neon");
}

function latLngs(path) {
  return path.map(([lon, lat]) => [lat, lon]);
}

function drawRoutes() {
  const L = window.L;
  const bounds = [];
  const drawn = [...routes].sort((a, b) => Number(b.line) - Number(a.line));
  for (const route of drawn) {
    L.polyline(latLngs(route.path), {
      color: theme() === "tag" ? "#ffffff" : "#0b1020",
      weight: 8,
      opacity: 0.9,
    }).addTo(map);
    const line = L.polyline(latLngs(route.path), {
      color: route.color,
      weight: 4.5,
      opacity: 0.95,
    }).addTo(map);
    line.bindTooltip(`Linie ${route.line} → ${route.direction}`, { sticky: true });
    bounds.push(line.getBounds());
  }
  const seen = new Set();
  for (const route of routes) {
    for (const stop of route.stops) {
      if (seen.has(stop.id)) continue;
      seen.add(stop.id);
      const dornach = stop.id === "60500960";
      const marker = L.circleMarker([stop.lat, stop.lon], {
        radius: dornach ? 8 : 3.5,
        color: dornach ? "#0e8a45" : "#241910",
        weight: dornach ? 3 : 1,
        fillColor: dornach ? "#3ddc84" : "#fff",
        fillOpacity: 1,
      }).addTo(map);
      marker.bindTooltip(dornach ? "Dornach" : stop.name, {
        permanent: dornach,
        direction: "right",
        className: dornach ? "dornach-tip" : "stop-tip",
        offset: [8, 0],
      });
    }
  }
  if (bounds.length) map.fitBounds(L.latLngBounds(bounds), { padding: [18, 18] });
}

function icon(vehicle) {
  return window.L.divIcon({
    className: "tram-pin",
    html: `<span class="mm line-${vehicle.line}">${vehicle.line}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
}

function nudged(vehicle, pos) {
  const shift = vehicle.line === "2" ? 0.00018 : 0;
  return [pos[1] + shift, pos[0] + shift];
}

function popup(vehicle) {
  const delay = vehicle.delayMin == null
    ? ""
    : vehicle.delayMin === 0
      ? " · pünktlich"
      : vehicle.delayMin > 0
        ? ` · +${vehicle.delayMin} Min`
        : ` · ${Math.abs(vehicle.delayMin)} Min früher`;
  return `<strong>Linie ${vehicle.line} → ${vehicle.destination}</strong><br>ungefährer Standort${delay}`;
}

function syncMarkers() {
  const L = window.L;
  const live = new Set(vehicles.map((vehicle) => vehicle.id));
  for (const [id, marker] of markers) {
    if (!live.has(id)) {
      marker.remove();
      markers.delete(id);
    }
  }
  for (const vehicle of vehicles) {
    let marker = markers.get(vehicle.id);
    if (!marker) {
      marker = L.marker(nudged(vehicle, [vehicle.lon, vehicle.lat]), { icon: icon(vehicle), zIndexOffset: 500 })
        .addTo(map)
        .bindPopup(popup(vehicle));
      markers.set(vehicle.id, marker);
    } else {
      marker.setPopupContent(popup(vehicle));
    }
  }
  const status = document.getElementById("map-status");
  if (status) {
    status.textContent = vehicles.length
      ? `${vehicles.length} Bims · ungefährer Standort`
      : "Gerade keine Bim auf der Karte";
  }
}

function animate() {
  frame = requestAnimationFrame(animate);
  if (!routes.length) return;
  const now = Date.now();
  for (const vehicle of vehicles) {
    const route = routes.find((item) => item.line === vehicle.line && item.direction === vehicle.direction);
    const marker = markers.get(vehicle.id);
    if (!route || !marker) continue;
    const pos = positionNow(route, vehicle, now);
    if (pos) marker.setLatLng(nudged(vehicle, pos));
  }
}

async function refresh() {
  try {
    const monitors = await loadMonitors();
    const any = monitors.some((monitor) => monitor.trips?.length);
    vehicles = any ? locateVehicles(monitors, routes, Date.now()) : [];
    syncMarkers();
  } catch {
    const status = document.getElementById("map-status");
    if (status && !vehicles.length) status.textContent = "Standorte gerade nicht erreichbar";
  }
}

async function boot() {
  const holder = document.getElementById("map");
  const status = document.getElementById("map-status");
  if (!holder || !window.L) {
    if (status) status.textContent = "Karte konnte nicht geladen werden";
    return;
  }
  map = window.L.map(holder, { scrollWheelZoom: false, zoomControl: true }).setView([48.3318, 14.3125], 13);
  setTiles();
  new MutationObserver(setTiles).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  try {
    const response = await fetch(new URL("../data/routes.json", import.meta.url));
    const data = await response.json();
    routes = prepareRoutes(data.routes || []);
    drawRoutes();
  } catch {
    if (status) status.textContent = "Routen gerade nicht da";
    return;
  }
  map.invalidateSize();
  window.addEventListener("resize", () => map.invalidateSize());
  await refresh();
  setInterval(refresh, 30000);
  if (!reduced.matches) requestAnimationFrame(animate);
  else {
    setInterval(() => {
      for (const vehicle of vehicles) {
        const route = routes.find((item) => item.line === vehicle.line && item.direction === vehicle.direction);
        const marker = markers.get(vehicle.id);
        const pos = route && marker ? positionNow(route, vehicle, Date.now()) : null;
        if (pos) marker.setLatLng(nudged(vehicle, pos));
      }
    }, 5000);
  }
}

boot();
