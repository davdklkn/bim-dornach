const canvas = document.getElementById("fx");
const ctx = canvas.getContext("2d");
const particles = [];
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

let width = 0;
let height = 0;
let running = false;

function resize() {
  width = window.innerWidth;
  height = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function palette() {
  const style = getComputedStyle(document.documentElement);
  const a = style.getPropertyValue("--spark").trim() || "#e23b2f";
  const b = style.getPropertyValue("--spark-2").trim() || "#ffb703";
  return [a, b];
}

function spawn(x, y, count, speed) {
  if (reduced.matches) return;
  const colors = palette();
  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const velocity = speed * (0.35 + Math.random());
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * velocity,
      vy: Math.sin(angle) * velocity - speed * 0.15,
      life: 1,
      decay: 0.012 + Math.random() * 0.02,
      size: 2 + Math.random() * 3.4,
      color: colors[i % colors.length],
    });
  }
  if (particles.length > 180) particles.splice(0, particles.length - 180);
  kick();
}

function frame() {
  ctx.clearRect(0, 0, width, height);
  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.vy += 0.03;
    p.life -= p.decay;
    if (p.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    ctx.globalAlpha = Math.max(p.life, 0);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (particles.length) requestAnimationFrame(frame);
  else running = false;
}

function kick() {
  if (running) return;
  running = true;
  requestAnimationFrame(frame);
}

export function burst(x, y) {
  spawn(x, y, 18, 4.2);
}

let lastMove = 0;
window.addEventListener("pointermove", (event) => {
  const now = performance.now();
  if (now - lastMove < 40) return;
  lastMove = now;
  spawn(event.clientX, event.clientY, 2, 1.1);
});

window.addEventListener(
  "pointerdown",
  (event) => {
    spawn(event.clientX, event.clientY, 10, 3.2);
  },
  { passive: true },
);

window.addEventListener("resize", resize);
resize();
