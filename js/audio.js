let ctx;

function context() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!ctx) ctx = new AudioCtx();
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

function tone(ac, { freq, start, dur, type = "sine", gain = 0.18, slide }) {
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (slide) osc.frequency.exponentialRampToValueAtTime(slide, start + dur);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.exponentialRampToValueAtTime(gain, start + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(amp);
  amp.connect(ac.destination);
  osc.start(start);
  osc.stop(start + dur + 0.02);
}

/** Two-note tram bell. Needs a user gesture before the first call. */
export function playBell() {
  const ac = context();
  if (!ac) return;
  const now = ac.currentTime;
  tone(ac, { freq: 880, start: now, dur: 0.38, gain: 0.16 });
  tone(ac, { freq: 1175, start: now + 0.16, dur: 0.42, gain: 0.14 });
  tone(ac, { freq: 1760, start: now + 0.02, dur: 0.12, type: "triangle", gain: 0.04 });
}

export function playCatch() {
  const ac = context();
  if (!ac) return;
  const now = ac.currentTime;
  tone(ac, { freq: 620, start: now, dur: 0.09, type: "triangle", gain: 0.08, slide: 880 });
}

export function playMiss() {
  const ac = context();
  if (!ac) return;
  const now = ac.currentTime;
  tone(ac, { freq: 196, start: now, dur: 0.16, type: "square", gain: 0.04, slide: 110 });
}
