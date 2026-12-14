// Subtle WebAudio cues for the arena: click, hit, win, release. Muted by default off.
let ctx: AudioContext | null = null;
let muted = false;

export function setMuted(m: boolean) { muted = m; }
export function isMuted() { return muted; }

function ac(): AudioContext | null {
  if (muted) return null;
  try {
    ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch { return null; }
}

function blip(freq: number, dur: number, type: OscillatorType, gain = 0.08, slide = 0) {
  const c = ac();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, c.currentTime);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), c.currentTime + dur);
  g.gain.setValueAtTime(gain, c.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
  o.connect(g).connect(c.destination);
  o.start();
  o.stop(c.currentTime + dur + 0.02);
}

export const sfx = {
  click: () => blip(660, 0.06, 'square', 0.03),
  hit: () => blip(880, 0.09, 'triangle', 0.07, 220),
  clutch: () => { blip(990, 0.1, 'triangle', 0.08, 330); setTimeout(() => blip(1320, 0.12, 'triangle', 0.06), 70); },
  miss: () => blip(180, 0.12, 'sawtooth', 0.04, -60),
  win: () => { blip(660, 0.12, 'triangle', 0.08); setTimeout(() => blip(880, 0.14, 'triangle', 0.08), 110); setTimeout(() => blip(1175, 0.2, 'triangle', 0.08), 230); },
  release: () => blip(320, 0.2, 'sine', 0.07, -120),
  tick: () => blip(520, 0.04, 'square', 0.02),
  hold: () => blip(440, 0.1, 'sine', 0.05, 110),
};
