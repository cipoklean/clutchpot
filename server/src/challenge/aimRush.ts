import crypto from "node:crypto";

export const AIM_RUSH_DEFAULTS = {
  targetGoal: 12,
  durationSec: 15,
  pledgeWindowSec: 180,
  pledgeOptionsCkb: [1, 5, 10, 25],
  verifierLabel: "Server-Authoritative Aim Rush Engine",
};

export type AimTargetKind = "standard" | "clutch";

export interface AimTarget {
  id: string;
  x: number; // 0.10 .. 0.90
  y: number; // 0.14 .. 0.86
  radius: number; // 0.055 .. 0.075
  spawnOffsetMs: number;
  ttlMs: number; // 2600 .. 3400
  points: number; // 1
  kind: AimTargetKind;
  expiresAtMs?: number;
}

export interface HitValidationResult {
  accepted: boolean;
  reason?: string;
  target?: AimTarget;
  points: number;
  distance?: number;
}

const HIT_RADIUS_TOLERANCE = 1.35;
const EXPIRY_NETWORK_GRACE_MS = 150;
const SIMULTANEOUS_TARGETS = 3;

function createSeededRng(seed: string): () => number {
  const hash = crypto.createHash("sha256").update(seed).digest();
  let state = hash.readUInt32LE(0) || 0x9e3779b9;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export class AimRushSession {
  readonly seed: string;
  readonly startedAtMs: number;
  readonly endsAtMs: number;
  readonly durationMs: number;

  private readonly rng: () => number;
  private readonly spawned = new Map<string, AimTarget>();
  private readonly hitIds = new Set<string>();
  private nextIndex = 0;

  constructor(seed: string, startedAtMs: number, durationSec: number) {
    this.seed = seed;
    this.startedAtMs = startedAtMs;
    this.durationMs = durationSec * 1000;
    this.endsAtMs = startedAtMs + this.durationMs;
    this.rng = createSeededRng(seed);

    // Deterministically spawn 3 initial non-overlapping targets at round start
    this.replenishTargets(startedAtMs);
  }

  getActiveTargets(nowMs: number = Date.now()): AimTarget[] {
    if (nowMs <= this.endsAtMs) {
      this.replenishTargets(nowMs);
    }

    const elapsedMs = Math.max(0, nowMs - this.startedAtMs);
    const active: AimTarget[] = [];
    for (const target of this.spawned.values()) {
      if (this.hitIds.has(target.id)) continue;
      if (
        elapsedMs >= target.spawnOffsetMs &&
        elapsedMs <= target.spawnOffsetMs + target.ttlMs
      ) {
        active.push({
          ...target,
          expiresAtMs: this.startedAtMs + target.spawnOffsetMs + target.ttlMs,
        });
      }
    }
    return active;
  }

  validateHit(params: {
    targetId: string;
    x: number;
    y: number;
    nowMs?: number;
  }): HitValidationResult {
    const nowMs = params.nowMs ?? Date.now();
    if (nowMs > this.endsAtMs) {
      return { accepted: false, reason: "Round timer has expired", points: 0 };
    }

    if (
      typeof params.x !== "number" ||
      typeof params.y !== "number" ||
      !Number.isFinite(params.x) ||
      !Number.isFinite(params.y) ||
      params.x < 0 ||
      params.x > 1 ||
      params.y < 0 ||
      params.y > 1
    ) {
      return { accepted: false, reason: "Invalid normalized hit coordinates", points: 0 };
    }

    this.replenishTargets(nowMs);

    const target = this.spawned.get(params.targetId);
    if (!target) {
      return { accepted: false, reason: "Target not found", points: 0 };
    }

    if (this.hitIds.has(target.id)) {
      return { accepted: false, reason: "Target already hit", points: 0 };
    }

    const elapsedMs = Math.max(0, nowMs - this.startedAtMs);
    if (elapsedMs < target.spawnOffsetMs) {
      return { accepted: false, reason: "Target not yet active", points: 0 };
    }
    if (elapsedMs > target.spawnOffsetMs + target.ttlMs + EXPIRY_NETWORK_GRACE_MS) {
      return { accepted: false, reason: "Target expired", points: 0 };
    }

    const distance = Math.hypot(params.x - target.x, params.y - target.y);
    const maxHitRadius = target.radius * HIT_RADIUS_TOLERANCE;
    if (distance > maxHitRadius) {
      return {
        accepted: false,
        reason: `Hit missed target (distance ${distance.toFixed(3)} > ${maxHitRadius.toFixed(3)})`,
        points: 0,
        distance,
      };
    }

    this.hitIds.add(target.id);
    this.replenishTargets(nowMs);

    return {
      accepted: true,
      target,
      points: target.points,
      distance,
    };
  }

  private replenishTargets(nowMs: number): void {
    const elapsedMs = Math.max(0, nowMs - this.startedAtMs);
    if (elapsedMs >= this.durationMs) return;

    const currentlyActive: AimTarget[] = [];
    for (const t of this.spawned.values()) {
      if (this.hitIds.has(t.id)) continue;
      if (elapsedMs >= t.spawnOffsetMs && elapsedMs <= t.spawnOffsetMs + t.ttlMs) {
        currentlyActive.push(t);
      }
    }

    while (currentlyActive.length < SIMULTANEOUS_TARGETS) {
      const target = this.generateNextTarget(elapsedMs, currentlyActive);
      this.spawned.set(target.id, target);
      currentlyActive.push(target);
    }
  }

  private generateNextTarget(
    spawnOffsetMs: number,
    existingActive: AimTarget[]
  ): AimTarget {
    const idx = this.nextIndex++;
    const kind: AimTargetKind = idx % 4 === 3 ? "clutch" : "standard";
    const radius = round4(
      kind === "clutch"
        ? 0.055 + this.rng() * 0.01 // 0.055..0.065
        : 0.062 + this.rng() * 0.013 // 0.062..0.075
    );
    const ttlMs = Math.round(2600 + this.rng() * 800); // 2600..3400ms

    // Pick coordinates with generous spacing from other active targets
    let bestX = 0.5;
    let bestY = 0.5;
    let bestMinDist = -1;

    for (let attempt = 0; attempt < 12; attempt++) {
      const cx = round4(clamp(0.1 + this.rng() * 0.8, 0.1, 0.9));
      const cy = round4(clamp(0.14 + this.rng() * 0.72, 0.14, 0.86));

      if (existingActive.length === 0) {
        bestX = cx;
        bestY = cy;
        break;
      }

      let minDist = Infinity;
      for (const other of existingActive) {
        const d = Math.hypot(cx - other.x, cy - other.y);
        if (d < minDist) minDist = d;
      }

      if (minDist >= 0.22) {
        bestX = cx;
        bestY = cy;
        break;
      }

      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        bestX = cx;
        bestY = cy;
      }
    }

    return {
      id: `tgt-${idx}`,
      x: bestX,
      y: bestY,
      radius,
      spawnOffsetMs,
      ttlMs,
      points: 1,
      kind,
      expiresAtMs: this.startedAtMs + spawnOffsetMs + ttlMs,
    };
  }
}
