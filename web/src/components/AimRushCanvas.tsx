import { useEffect, useRef, useCallback } from 'react';
import type { ArenaTarget } from '../lib/api';
import { sfx } from '../lib/sound';

interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; r: number; }
interface Float { x: number; y: number; text: string; life: number; max: number; color: string; }
interface Ripple { x: number; y: number; life: number; max: number; color: string; }

interface Props {
  targets: ArenaTarget[];
  interactive: boolean;
  onHit?: (targetId: string, x: number, y: number) => void;
  combo?: number;
  running: boolean;
  finished?: boolean;
}

export default function AimRushCanvas({ targets, interactive, onHit, combo, running, finished }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const parts = useRef<Particle[]>([]);
  const floats = useRef<Float[]>([]);
  const ripples = useRef<Ripple[]>([]);
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const prevIds = useRef<Set<string>>(new Set());
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const comboRef = useRef(combo ?? 0);
  comboRef.current = combo ?? 0;
  const runningRef = useRef(running);
  runningRef.current = running;
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const finishedRef = useRef(finished);
  finishedRef.current = finished;

  // detect expired targets (misses) for ripples
  useEffect(() => {
    const prev = prevIds.current;
    const now = new Set(targets.map(t => t.id));
    for (const id of prev) {
      if (!now.has(id)) {
        // a target vanished; server may have counted it as hit or expired
      }
    }
    prevIds.current = now;
  }, [targets]);

  const burst = useCallback((x: number, y: number, bonus: boolean, points = 1) => {
    const c = bonus ? '#ffd97a' : '#f5b942';
    for (let i = 0; i < (bonus ? 26 : 16); i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.5 + Math.random() * (bonus ? 5 : 3.4);
      parts.current.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 28 + Math.random() * 20, color: c, r: 1.4 + Math.random() * 2.2 });
    }
    const n = comboRef.current;
    floats.current.push({ x, y: y - 8, text: bonus ? `CLUTCH +${points}` : (n >= 2 ? `COMBO ×${n}` : `+${points}`), life: 0, max: 55, color: bonus ? '#ffd97a' : '#fff' });
  }, []);

  const draw = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const W = cv.width, H = cv.height;

    // tactical dark ground + coordinate grid
    const grad = g.createRadialGradient(W * 0.3, H * 0.2, 40, W * 0.5, H * 0.6, Math.max(W, H));
    grad.addColorStop(0, '#1d2230');
    grad.addColorStop(1, '#11141c');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,0.045)';
    g.lineWidth = 1;
    const step = Math.max(36, W / 26);
    g.beginPath();
    for (let x = 0.5; x < W; x += step) { g.moveTo(x, 0); g.lineTo(x, H); }
    for (let y = 0.5; y < H; y += step) { g.moveTo(0, y); g.lineTo(W, y); }
    g.stroke();
    // corner brackets (broadcast frame)
    g.strokeStyle = 'rgba(255,255,255,0.14)'; g.lineWidth = 1.5;
    const b = 14, l = 16;
    g.beginPath();
    g.moveTo(b, b + l); g.lineTo(b, b); g.lineTo(b + l, b);
    g.moveTo(W - b - l, b); g.lineTo(W - b, b); g.lineTo(W - b, b + l);
    g.moveTo(W - b, H - b - l); g.lineTo(W - b, H - b); g.lineTo(W - b - l, H - b);
    g.moveTo(b + l, H - b); g.lineTo(b, H - b); g.lineTo(b, H - b - l);
    g.stroke();

    // targets: shrinking lock-on ring + radial TTL arc
    for (const t of targetsRef.current) {
      const x = t.x * W, y = t.y * H;
      const frac = t.expiresAtMs
        ? Math.max(0, Math.min(1, (t.expiresAtMs - Date.now()) / t.ttlMs))
        : 0.8;
      const baseR = t.radius <= 1 ? t.radius * Math.min(W, H) : t.radius;
      const r = Math.max(10, baseR * (0.65 + 0.35 * frac));
      const clutch = t.kind === 'clutch';
      const col = clutch ? '#ffd97a' : '#f5b942';
      // outer shrinking ring
      g.strokeStyle = col; g.lineWidth = 1.5;
      g.globalAlpha = 0.85;
      g.beginPath(); g.arc(x, y, r + 6 + 8 * frac, 0, Math.PI * 2); g.stroke();
      // TTL arc
      g.lineWidth = 3;
      g.beginPath(); g.arc(x, y, r + 3, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); g.stroke();
      g.globalAlpha = 1;
      // core
      const cg = g.createRadialGradient(x, y, 0, x, y, r);
      cg.addColorStop(0, col);
      cg.addColorStop(0.35, col + '55');
      cg.addColorStop(1, col + '00');
      g.fillStyle = cg;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.fillStyle = col;
      g.beginPath(); g.arc(x, y, 3.4, 0, Math.PI * 2); g.fill();
      if (clutch) {
        g.fillStyle = '#ffd97a';
        g.font = '600 9px "IBM Plex Mono", monospace';
        g.textAlign = 'center';
        g.fillText('CLUTCH', x, y - r - 12);
      }
    }

    // particles
    parts.current = parts.current.filter(p => p.life < p.max);
    for (const p of parts.current) {
      p.life++; p.x += p.vx; p.y += p.vy; p.vx *= 0.94; p.vy *= 0.94;
      g.globalAlpha = 1 - p.life / p.max;
      g.fillStyle = p.color;
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;

    // miss ripples
    ripples.current = ripples.current.filter(r => r.life < r.max);
    for (const r of ripples.current) {
      r.life++;
      const k = r.life / r.max;
      g.globalAlpha = (1 - k) * 0.7;
      g.strokeStyle = r.color; g.lineWidth = 1.5;
      g.beginPath(); g.arc(r.x, r.y, 8 + k * 30, 0, Math.PI * 2); g.stroke();
    }
    g.globalAlpha = 1;

    // floating text
    floats.current = floats.current.filter(f => f.life < f.max);
    for (const f of floats.current) {
      f.life++;
      const k = f.life / f.max;
      g.globalAlpha = 1 - k * k;
      g.fillStyle = f.color;
      g.font = '600 15px "IBM Plex Mono", monospace';
      g.textAlign = 'center';
      g.fillText(f.text, f.x, f.y - k * 34);
    }
    g.globalAlpha = 1;

    // crosshair cursor tracking (creator live mode)
    if (interactiveRef.current && mouse.current) {
      const { x, y } = mouse.current;
      g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x - 11, y); g.lineTo(x - 4, y);
      g.moveTo(x + 4, y); g.lineTo(x + 11, y);
      g.moveTo(x, y - 11); g.lineTo(x, y - 4);
      g.moveTo(x, y + 4); g.lineTo(x, y + 11);
      g.stroke();
      g.beginPath(); g.arc(x, y, 1.4, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,255,255,0.7)'; g.fill();
    }

    if (!runningRef.current && !finishedRef.current && targetsRef.current.length === 0) {
      g.fillStyle = 'rgba(255,255,255,0.35)';
      g.font = '500 15px "Familjen Grotesk", sans-serif';
      g.textAlign = 'center';
      g.fillText('Arena idle', W / 2, H / 2);
    }
  }, []);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    let raf = 0;
    const loop = () => { draw(); raf = requestAnimationFrame(loop); };
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = cv.getBoundingClientRect();
      cv.width = Math.max(1, Math.round(rect.width * dpr));
      cv.height = Math.max(1, Math.round(rect.height * dpr));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [draw]);

  const click = (e: React.MouseEvent) => {
    if (!interactive || !onHit) return;
    const cv = canvasRef.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;
    const x = normX * cv.width, y = normY * cv.height;
    let best: ArenaTarget | null = null;
    let bestD = Infinity;
    for (const t of targetsRef.current) {
      const d = Math.hypot(normX - t.x, normY - t.y);
      if (d <= t.radius * 1.35 && d < bestD) { best = t; bestD = d; }
    }
    if (best) {
      const clutch = best.kind === 'clutch';
      burst(best.x * cv.width, best.y * cv.height, clutch, best.points ?? 1);
      if (clutch) sfx.clutch(); else sfx.hit();
      onHit(best.id, normX, normY);
    } else {
      ripples.current.push({ x, y, life: 0, max: 26, color: 'rgba(248,113,113,0.8)' });
      sfx.miss();
    }
  };

  const move = (e: React.MouseEvent) => {
    const cv = canvasRef.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    mouse.current = {
      x: (e.clientX - rect.left) * (cv.width / rect.width),
      y: (e.clientY - rect.top) * (cv.height / rect.height),
    };
  };

  return (
    <canvas
      ref={canvasRef}
      onClick={click}
      onMouseMove={move}
      onMouseLeave={() => { mouse.current = null; }}
      aria-label="Aim Rush arena"
      style={interactive ? { cursor: 'none' } : undefined}
    />
  );
}
