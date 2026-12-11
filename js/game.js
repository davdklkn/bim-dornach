import { playCatch, playMiss } from "./audio.js";
import { burst } from "./fx.js";

const field = document.getElementById("field");
const idle = document.getElementById("idle");
const startBtn = document.getElementById("game-start");
const scoreEl = document.getElementById("score");
const bestEl = document.getElementById("best");
const timerEl = document.getElementById("game-timer");
const tramTpl = document.getElementById("tram-svg");

const BEST_KEY = "bim-dornach-best";
const ROUND_MS = 20000;

function storedBest() {
  try {
    return Number(localStorage.getItem(BEST_KEY) || 0) || 0;
  } catch {
    return 0;
  }
}

function storeBest(value) {
  try {
    localStorage.setItem(BEST_KEY, String(value));
  } catch {
    /* private mode */
  }
}

let score = 0;
let best = storedBest();
let playing = false;
let spawnTimer = 0;
let endAt = 0;
let tickTimer = 0;

function readBest() {
  bestEl.textContent = best > 0 ? `Rekord ${best}` : "Noch kein Rekord";
}

function setScore(next) {
  score = Math.max(0, next);
  scoreEl.textContent = String(score);
}

function clearTrams() {
  field.querySelectorAll(".g-tram").forEach((node) => node.remove());
}

function makeTram(uni) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `g-tram${uni ? " is-uni" : " is-city"}`;
  const line = uni ? "Uni" : Math.random() < 0.5 ? "1" : "2";
  button.style.top = `${4 + Math.random() * 40}%`;
  button.style.animationDuration = `${3.1 + Math.random() * 2.8}s`;
  button.dataset.uni = uni ? "1" : "0";
  button.setAttribute("aria-label", uni ? "Uni-Bim, nicht fangen" : `Stadt-Bim Linie ${line}`);
  const art = tramTpl.content.cloneNode(true);
  const label = document.createElement("span");
  label.textContent = line;
  button.append(art, label);
  button.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!playing || button.dataset.hit) return;
    button.dataset.hit = "1";
    const rect = button.getBoundingClientRect();
    if (uni) {
      setScore(score - 1);
      playMiss();
      button.classList.add("miss");
      toast("Hoppla — die fährt zur Uni.");
    } else {
      setScore(score + 1);
      playCatch();
      burst(rect.left + rect.width / 2, rect.top + rect.height / 2);
      button.classList.add("pop");
    }
    setTimeout(() => button.remove(), 180);
  });
  button.addEventListener("animationend", () => button.remove());
  return button;
}

function spawn() {
  if (!playing) return;
  const uni = Math.random() < 0.3;
  field.appendChild(makeTram(uni));
}

function finish() {
  playing = false;
  clearInterval(spawnTimer);
  clearInterval(tickTimer);
  timerEl.textContent = "0s";
  const beaten = score > best && score > 0;
  if (beaten) {
    best = score;
    storeBest(best);
    readBest();
  }
  idle.hidden = false;
  idle.querySelector("p").textContent = beaten
    ? `${score} gefangen — neuer Rekord!`
    : score === 1
      ? "1 Bim gefangen."
      : `${score} Bims gefangen.`;
  startBtn.textContent = "Nochmal";
  startBtn.disabled = false;
}

function frameTimer() {
  const left = Math.max(0, endAt - Date.now());
  timerEl.textContent = `${Math.ceil(left / 1000)}s`;
  if (left <= 0) finish();
}

function start() {
  clearTrams();
  playing = true;
  setScore(0);
  idle.hidden = true;
  startBtn.disabled = true;
  startBtn.textContent = "Läuft …";
  endAt = Date.now() + ROUND_MS;
  timerEl.textContent = "20s";
  spawn();
  spawnTimer = setInterval(spawn, 680);
  tickTimer = setInterval(frameTimer, 200);
}

let toastTimer = 0;
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1600);
}

startBtn.addEventListener("click", start);
readBest();

export function gameToast(message) {
  toast(message);
}
