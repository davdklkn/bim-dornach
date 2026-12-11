import { playBell } from "./audio.js";
import {
  blindText,
  buildEfaUrl,
  countdown,
  delayInfo,
  oracle,
  parseDepartures,
  proxyUrl,
} from "./efa.js";
import { burst } from "./fx.js";
import "./game.js";

const REFRESH_MS = 30000;
const CACHE_KEY = "bim-dornach-cache-v1";
const MODE_KEY = "bim-efa-mode";

const clockFmt = new Intl.DateTimeFormat("de-AT", {
  timeZone: "Europe/Vienna",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const shortFmt = new Intl.DateTimeFormat("de-AT", {
  timeZone: "Europe/Vienna",
  hour: "2-digit",
  minute: "2-digit",
});

const app = document.getElementById("app");
const statusEl = document.getElementById("status");
const heroEl = document.getElementById("hero");
const rowsEl = document.getElementById("rows");
const clockEl = document.getElementById("clock");
const tramDest = document.getElementById("tram-dest");

let controller = null;
let seq = 0;
let refreshTimer = 0;
let liveTrips = [];
let renderedKey = "";
let haveBoard = false;
let savedAt = 0;
let lastTitle = "";
let showAll = false;

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function lineClass(line) {
  const value = String(line).replace(/\s+/g, "");
  if (/^[1-4]$/.test(value)) return `line line-${value}`;
  if (/^N/i.test(value)) return "line line-n";
  return "line line-x";
}

function lineMarkup(line, big = false) {
  const compact = String(line).length > 2 ? " compact" : "";
  const size = big ? " is-big" : "";
  return `<span class="${lineClass(line)}${size}${compact}">${esc(line)}</span>`;
}

function timeMeta(trip) {
  if (trip.monitored && trip.realtimeLabel && trip.realtimeLabel !== trip.plannedLabel) {
    return `Plan ${trip.plannedLabel} · Echtzeit ${trip.realtimeLabel}`;
  }
  return `Plan ${trip.plannedLabel}`;
}

function visibleTrips(now = Date.now()) {
  return liveTrips.filter((trip) => countdown(trip.whenMs, now));
}

function setStatus(text, state) {
  statusEl.textContent = text;
  app.dataset.state = state;
}

function showToast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2200);
}

function sessionMode(value) {
  try {
    if (value === undefined) return sessionStorage.getItem(MODE_KEY);
    sessionStorage.setItem(MODE_KEY, value);
  } catch {
    return null;
  }
  return value;
}

function saveCache(trips) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: Date.now(), trips }));
  } catch {
    /* ignore quota / private mode */
  }
}

function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.trips) || typeof data.savedAt !== "number") return null;
    if (Date.now() - data.savedAt > 2 * 60 * 60 * 1000) return null;
    return data;
  } catch {
    return null;
  }
}

function humanError(error) {
  if (error?.name === "TimeoutError") return "Die Auskunft hat zu lange gebraucht.";
  if (/JSON|Format|Daten/i.test(error?.message || "")) return "Die Antwort war kein Fahrplan.";
  return "Die Live-Auskunft ist gerade nicht erreichbar.";
}

async function fetchJson(url, signal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`Auskunft antwortet mit ${response.status}`);
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Die Auskunft hat kein JSON geschickt.");
  }
}

function combineSignals(parent, ms) {
  if (typeof AbortSignal !== "undefined" && AbortSignal.timeout && AbortSignal.any) {
    return AbortSignal.any([parent, AbortSignal.timeout(ms)]);
  }
  return parent;
}

async function loadLive(parent) {
  const target = buildEfaUrl();
  const preferred = sessionMode();
  const order = preferred === "direct" ? ["direct", "proxy"] : ["proxy", "direct"];
  let lastError = null;
  for (const mode of order) {
    if (parent.aborted) throw new DOMException("aborted", "AbortError");
    const signal = combineSignals(parent, mode === "direct" ? 4000 : 12000);
    try {
      const json = await fetchJson(mode === "direct" ? target : proxyUrl(target), signal);
      const trips = parseDepartures(json);
      sessionMode(mode);
      return trips;
    } catch (error) {
      if (parent.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError || new Error("Auskunft nicht erreichbar");
}

function renderError(message) {
  heroEl.innerHTML = `<div class="empty">
      <h2>Die Bim-Auskunft macht gerade Pause.</h2>
      <p>${esc(message)} Dornach Richtung Stadt bleibt hier, sobald die Auskunft wieder antwortet.</p>
      <button type="button" id="retry">Nochmal versuchen</button>
    </div>`;
  rowsEl.replaceChildren();
  document.getElementById("retry").addEventListener("click", () => {
    refreshAndArm();
  });
}

function rowHtml(trip, now) {
  const cd = countdown(trip.whenMs, now);
  const delay = delayInfo(trip);
  const mins = cd.now ? "jetzt" : cd.text;
  return `<li class="row${cd.urgent ? " is-soon" : ""}" data-trip="${esc(trip.id)}">
      ${lineMarkup(trip.line)}
      <div class="row-copy">
        <p class="dest">${esc(trip.destination)}</p>
        <p class="times">${esc(timeMeta(trip))} · <span class="delay delay-${delay.kind}">${esc(delay.text)}</span></p>
      </div>
      <p class="mins" data-cd>${esc(mins)}</p>
    </li>`;
}

function render(trips, now) {
  if (!trips.length) {
    heroEl.innerHTML = `<div class="empty">
        <h2>Gerade keine Bim stadteinwärts.</h2>
        <p>Zur JKU fährt die andere Richtung. Sobald eine Bahn Richtung Stadt in der Auskunft steht, liegt sie hier.</p>
      </div>`;
    rowsEl.replaceChildren();
    tramDest.textContent = "STADT";
    return;
  }

  const first = trips[0];
  const rest = trips.slice(1);
  const limit = window.matchMedia("(max-width: 899px)").matches ? 6 : 3;
  const shown = showAll ? rest : rest.slice(0, limit);
  const cd = countdown(first.whenMs, now);
  const delay = delayInfo(first);
  heroEl.innerHTML = `<article class="hero-card${cd.urgent ? " is-urgent" : ""}">
      ${lineMarkup(first.line, true)}
      <div class="hero-copy">
        <p class="kicker">Nächste Bim · Dornach → Stadt</p>
        <h2>${esc(first.destination)}</h2>
        <p class="times">${esc(timeMeta(first))}</p>
        <p class="delay delay-${delay.kind}">${esc(delay.text)}</p>
        <p class="oracle"></p>
      </div>
      <div class="hero-mins${cd.now ? " is-now" : ""}" aria-label="${cd.now ? "fährt jetzt" : `in ${cd.minutes} Minuten`}">
        <strong id="hero-mins"></strong>
        <span></span>
      </div>
    </article>`;
  rowsEl.innerHTML = shown.map((trip) => rowHtml(trip, now)).join("");
  if (!rest.length) {
    rowsEl.insertAdjacentHTML("beforeend", `<li class="solo">Danach ist erstmal Sendepause.</li>`);
  } else if (rest.length > limit) {
    const hidden = rest.length - limit;
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "more";
    button.textContent = showAll ? "Weniger anzeigen" : `Weitere ${hidden} anzeigen`;
    button.addEventListener("click", () => {
      showAll = !showAll;
      renderedKey = "";
      paint(true);
    });
    item.append(button);
    rowsEl.append(item);
  }
  tramDest.textContent = blindText(first.destination);
  updateCountdowns(trips, now);
}

function updateCountdowns(trips, now) {
  const first = trips[0];
  if (first) {
    const cd = countdown(first.whenMs, now);
    const mins = document.getElementById("hero-mins");
    if (mins && cd) {
      mins.textContent = cd.now ? "jetzt" : String(cd.minutes);
      const unit = mins.nextElementSibling;
      if (unit) unit.textContent = cd.now ? "einsteigen" : "Min";
      mins.parentElement.classList.toggle("is-now", cd.now);
      mins.parentElement.setAttribute("aria-label", cd.now ? "fährt jetzt" : `in ${cd.minutes} Minuten`);
    }
    const line = document.querySelector(".oracle");
    if (line && cd) line.textContent = oracle(cd.minutes);
    document.querySelector(".hero-card")?.classList.toggle("is-urgent", Boolean(cd?.urgent));
  }

  for (const row of rowsEl.querySelectorAll(".row")) {
    const trip = trips.find((item) => item.id === row.dataset.trip);
    if (!trip) continue;
    const cd = countdown(trip.whenMs, now);
    const slot = row.querySelector("[data-cd]");
    if (slot && cd) slot.textContent = cd.now ? "jetzt" : cd.text;
    row.classList.toggle("is-soon", Boolean(cd?.urgent));
  }
}

function setTitle(trip, cd) {
  const next = !trip || !cd
    ? "Bim Dornach — Straßenbahn stadteinwärts"
    : cd.now
      ? `Jetzt: Linie ${trip.line} ${trip.destination}`
      : `${cd.text}: Linie ${trip.line} ${trip.destination}`;
  if (next !== lastTitle) {
    document.title = next;
    lastTitle = next;
  }
}

function paint(force) {
  const now = Date.now();
  const trips = visibleTrips(now);
  const key = `${showAll ? "all" : "some"}:${trips.map((trip) => trip.id).join("~")}`;
  if (force || key !== renderedKey) {
    renderedKey = key;
    render(trips, now);
  } else {
    updateCountdowns(trips, now);
  }
  const first = trips[0];
  setTitle(first, first ? countdown(first.whenMs, now) : null);
}

function countLabel(count) {
  return count === 1 ? "1 Bim stadteinwärts" : `${count} Bims stadteinwärts`;
}

function handleFailure(error) {
  if (!haveBoard) {
    const cached = loadCache();
    if (cached) {
      liveTrips = cached.trips;
      savedAt = cached.savedAt;
      haveBoard = true;
      paint(true);
    }
  }

  const base = humanError(error);
  if (haveBoard && savedAt) {
    setStatus(`${base} Letzte Auskunft ${shortFmt.format(savedAt)} Uhr.`, "stale");
  } else {
    setStatus(base, "error");
    renderError(base);
  }
}

async function refresh() {
  controller?.abort();
  const ctrl = new AbortController();
  controller = ctrl;
  const my = ++seq;
  if (!haveBoard) setStatus("Abfahrten werden geladen …", "loading");

  try {
    const trips = await loadLive(ctrl.signal);
    if (my !== seq) return;
    liveTrips = trips;
    savedAt = Date.now();
    haveBoard = true;
    saveCache(trips);
    paint(true);
    setStatus(`${countLabel(visibleTrips().length)} · live, Stand ${shortFmt.format(savedAt)}`, "live");
  } catch (error) {
    if (my !== seq || error.name === "AbortError") return;
    handleFailure(error);
  }
}

function restartRing() {
  const ring = document.querySelector(".ring-fg");
  if (!ring) return;
  ring.style.animation = "none";
  void ring.offsetWidth;
  ring.style.animation = "";
}

function arm() {
  clearTimeout(refreshTimer);
  restartRing();
  refreshTimer = setTimeout(() => {
    if (document.visibilityState !== "visible") return;
    refreshAndArm();
  }, REFRESH_MS);
}

async function refreshAndArm() {
  clearTimeout(refreshTimer);
  await refresh();
  if (document.visibilityState === "visible") arm();
}

function applyTheme(theme, persist) {
  document.documentElement.dataset.theme = theme;
  if (persist) {
    try {
      localStorage.setItem("bim-theme", theme);
    } catch {
      /* ignore */
    }
  }
  const color = getComputedStyle(document.documentElement).getPropertyValue("--theme-color").trim();
  document.getElementById("theme-color")?.setAttribute("content", color);
  for (const button of document.querySelectorAll("[data-theme-set]")) {
    const on = button.dataset.themeSet === theme;
    button.setAttribute("aria-pressed", String(on));
  }
}

function tick() {
  clockEl.textContent = clockFmt.format(new Date());
  clockEl.dateTime = new Date().toISOString();
  if (haveBoard) paint(false);
}

const winterMonth = Number(
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Vienna", month: "numeric" }).format(new Date()),
);
if (winterMonth === 12 || winterMonth <= 2) document.body.classList.add("is-winter");

for (const button of document.querySelectorAll("[data-theme-set]")) {
  button.addEventListener("click", () => applyTheme(button.dataset.themeSet, true));
}
applyTheme(document.documentElement.dataset.theme || "tag", false);

document.getElementById("bell").addEventListener("click", (event) => {
  playBell();
  burst(event.clientX, event.clientY);
  showToast("Bim bim!");
});

document.getElementById("tram").addEventListener("click", (event) => {
  playBell();
  burst(event.clientX, event.clientY);
  const bubble = document.getElementById("bubble");
  bubble.classList.add("show");
  setTimeout(() => bubble.classList.remove("show"), 1200);
});

document.getElementById("refresh").addEventListener("click", () => {
  refreshAndArm();
});

let typed = "";
window.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const tag = event.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  if (!event.key || event.key.length !== 1) return;
  typed = (typed + event.key.toLowerCase()).slice(-3);
  if (typed === "bim") {
    typed = "";
    playBell();
    document.body.classList.add("party");
    setTimeout(() => document.body.classList.remove("party"), 2600);
    showToast("Bim bim bim!");
  }
});

let taps = 0;
let tapTimer = 0;
document.getElementById("totem").addEventListener("click", (event) => {
  taps += 1;
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    taps = 0;
  }, 1400);
  if (taps < 5) return;
  taps = 0;
  applyTheme("neon", true);
  playBell();
  burst(event.clientX, event.clientY);
  showToast("Geheimhaltestelle: Neon.");
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    clearTimeout(refreshTimer);
    controller?.abort();
    return;
  }
  refreshAndArm();
});

window.addEventListener("resize", () => {
  renderedKey = "";
  if (haveBoard) paint(true);
});

tick();
setInterval(tick, 1000);
refreshAndArm();
