// Clutch Pot backend contract (Express + SSE + SQLite on :8787).

// Optional absolute API origin (e.g. a deployed HTTPS backend on Vercel).
// Empty string keeps requests relative so the Express server serves the SPA + /api on one origin.
export const API_BASE = (import.meta.env.VITE_API_BASE ?? '').trim().replace(/\/+$/, '');
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export type ChallengeMode = 'aim-rush' | 'code-sprint' | 'stream-quorum';
export type ChallengeStatus =
  | 'draft' | 'open' | 'countdown' | 'live' | 'verifying'
  | 'won' | 'failed' | 'cancelled' | string;
export type PledgeStatus =
  | 'checking' | 'inflight' | 'held' | 'settling'
  | 'paid' | 'releasing' | 'released' | 'failed' | 'reconciling' | string;

export interface NodeInfo {
  alias: string;
  pubkey: string;
  rpc: string;
}

export interface ChannelLiquidity {
  fundingCkb: number;
  viewerOutboundCkb: number;
  creatorInboundCkb: number;
  heldTlcCkb: number;
  reserveCkbPerSide: number;
  estimatedBaseFeeCkb?: number;
}

export interface RpcTrace {
  ts: number;
  method: string;
  result?: string;
  durationMs?: number;
  error?: string;
}

export interface FiberInspector {
  mode: 'live' | 'simulated';
  requestedMode?: string;
  reason?: string | null;
  network?: string;
  fnnVersion?: string;
  liveNodesDetected?: boolean;
  liveChannelReady?: boolean;
  nodes: { creator: NodeInfo; viewer: NodeInfo };
  channel: ChannelLiquidity;
  rpcLog: RpcTrace[];
}

export interface Pledge {
  id: string;
  challengeId: string;
  handle: string;
  amountCkb: number;
  dare?: string;
  tlvBytes?: number;
  tlvHex?: string;
  status: PledgeStatus;
  invoiceStatus?: string;
  paymentStatus?: string;
  paymentHash?: string;
  invoice?: string;
  feeCkb?: number;
  settlementMs?: number | null;
  createdAt: number;
  updatedAt?: number;
}

export interface ArenaTarget {
  id: string;
  x: number; // 0..1
  y: number; // 0..1
  radius: number; // normalized 0.055..0.075 (fraction of min(W,H))
  spawnOffsetMs: number;
  ttlMs: number;
  points: number;
  kind: 'standard' | 'clutch';
  expiresAtMs?: number; // epoch ms
}

export interface QuorumTally {
  requiredAgreement: number;
  wonVotes: number;
  failedVotes: number;
  totalVotes: number;
  decidedVerdict: 'won' | 'failed' | null;
  votes: { modName: string; verdict: 'won' | 'failed'; createdAt: number }[];
}

export interface Puzzle {
  id: string;
  title: string;
  prompt: string;
  starterCode: string;
  totalTests: number;
  sampleCases: { label: string; args: unknown[]; expected: unknown }[];
}

export interface PotSummary {
  totalHeldCkb: number;
  totalSettledCkb: number;
  totalReleasedCkb: number;
  eligibleCount: number;
  heldCount: number;
  paidCount: number;
  releasedCount: number;
  totalPledgeCount: number;
  settlingCount?: number;
  releasingCount?: number;
  reconcilingCount?: number;
  pendingCount?: number;
  paymentState?: 'idle' | 'holding' | 'settling' | 'paid' | 'releasing' | 'released' | 'partial';
}

export interface Challenge {
  id: string;
  creatorHandle?: string;
  title: string;
  mode: ChallengeMode;
  status: ChallengeStatus;
  verifierLabel?: string;
  goal?: number;
  score?: number;
  combo?: number;
  maxCombo?: number;
  misses?: number;
  durationSec?: number;
  openedAt?: number | null;
  pledgeDeadlineAt?: number | null;
  countdownEndsAt?: number | null;
  startedAt?: number | null;
  endsAt?: number | null;
  resolvedAt?: number | null;
  verdictReason?: string | null;
  serverTime?: number;
  potCkb: number;
  pot?: PotSummary;
  pledges: Pledge[];
  activeTargets?: ArenaTarget[];
  puzzle?: Puzzle | null;
  quorum?: QuorumTally | null;
}

export interface DryRunResult {
  liquidityOk: boolean;
  feeCkb: number;
  availableCkb: number;
  hops: number;
  reason?: string;
  customRecordsBytes?: number;
}

export interface PledgeReceipt {
  pledgeId: string;
  challengeId: string;
  handle: string;
  amountCkb: number;
  feeCkb?: number;
  status: PledgeStatus;
  verdict?: string | null;
  invoiceStatus?: string;
  paymentStatus?: string;
  paymentHash?: string;
  invoice?: string;
  tlvHex?: string;
  settlementMs?: number | null;
  paymentPreimage?: string | null;
  preimageRevealed?: boolean;
}

export interface DemoSession {
  challenge: Challenge;
}

export interface CodeEvaluation {
  passed: boolean;
  passedCount: number;
  totalCount: number;
  runtimeMs: number;
  error: string | null;
  caseResults: {
    label: string; hidden: boolean; passed: boolean;
    error?: string; actual?: unknown; expected?: unknown;
  }[];
}

// ---------- raw response types (server) ----------

type RawPledge = {
  id: string; challengeId: string; viewerHandle: string; dareMessage?: string;
  amountCkb: number; feeCkb?: number; paymentHash?: string; invoiceString?: string;
  invoiceStatus?: string; paymentStatus?: string; status: string;
  customRecords?: Record<string, string>;
  settlementMs?: number | null; createdAt: number; updatedAt?: number;
};

type RawChallenge = {
  id: string; creatorHandle?: string; title: string; mode: string; status: string;
  verifierLabel?: string; targetGoal?: number; score?: number; combo?: number;
  maxCombo?: number; misses?: number; durationSec?: number;
  openedAt?: number | null; pledgeDeadlineAt?: number | null;
  countdownEndsAt?: number | null; startedAt?: number | null; endsAt?: number | null;
  resolvedAt?: number | null; verdictReason?: string | null; serverTime?: number;
  pot?: Partial<PotSummary>; pledges?: RawPledge[];
  activeTargets?: ArenaTarget[]; puzzle?: Puzzle | null; quorum?: QuorumTally | null;
};

type RawInspector = {
  mode: string; requestedMode?: string; fallbackReason?: string | null;
  liveNodesDetected?: boolean; liveChannelReady?: boolean;
  creator?: { nodeName?: string | null; pubkey?: string | null; rpcUrl?: string; version?: string | null };
  viewer?: { nodeName?: string | null; pubkey?: string | null; rpcUrl?: string };
  channelSummary?: {
    channelId?: string | null; state?: string; totalFundingCkb?: number;
    v2ReservePerSideCkb?: number; viewerAvailableCkb?: number;
    viewerPendingHoldCkb?: number; creatorBalanceCkb?: number; estimatedBaseFeeCkb?: number;
  };
  recentRpcEvents?: {
    timestamp: number; node: string; method: string;
    durationMs: number; status: string; summary: string;
  }[];
};

// ---------- normalizers ----------

export function normalizePledge(raw: RawPledge): Pledge {
  const tlvHex = raw.customRecords?.['4097'] ?? raw.customRecords?.['0x1001'] ?? undefined;
  return {
    id: raw.id,
    challengeId: raw.challengeId,
    handle: raw.viewerHandle,
    amountCkb: raw.amountCkb,
    dare: raw.dareMessage || undefined,
    tlvHex,
    tlvBytes: tlvHex ? Math.floor(tlvHex.length / 2) : undefined,
    status: raw.status,
    invoiceStatus: raw.invoiceStatus,
    paymentStatus: raw.paymentStatus,
    paymentHash: raw.paymentHash,
    invoice: raw.invoiceString,
    feeCkb: raw.feeCkb,
    settlementMs: raw.settlementMs ?? null,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

export function normalizeChallenge(raw: RawChallenge): Challenge {
  const pot = raw.pot;
  const st = raw.status;
  let potCkb: number;
  if (st === 'won') {
    // While settlement is still in-flight keep the held amount in the pot so it
    // doesn't flash 0 CKB before invoices confirm.
    const allPaid =
      (pot?.eligibleCount ?? 0) > 0 &&
      (pot?.paidCount ?? 0) >= (pot?.eligibleCount ?? 0) &&
      (pot?.pendingCount ?? 0) === 0 &&
      (pot?.reconcilingCount ?? 0) === 0;
    potCkb = allPaid
      ? (pot?.totalSettledCkb ?? 0)
      : Number(((pot?.totalSettledCkb ?? 0) + (pot?.totalHeldCkb ?? 0)).toFixed(8));
  } else if (st === 'failed' || st === 'cancelled') {
    const allReleased =
      (pot?.totalPledgeCount ?? 0) > 0 &&
      (pot?.releasedCount ?? 0) >= (pot?.totalPledgeCount ?? 0) &&
      (pot?.pendingCount ?? 0) === 0 &&
      (pot?.reconcilingCount ?? 0) === 0;
    potCkb = allReleased
      ? (pot?.totalReleasedCkb ?? 0)
      : Number(((pot?.totalReleasedCkb ?? 0) + (pot?.totalHeldCkb ?? 0)).toFixed(8));
  } else {
    potCkb = pot?.totalHeldCkb ?? 0;
  }
  return {
    id: raw.id,
    creatorHandle: raw.creatorHandle,
    title: raw.title,
    mode: raw.mode as ChallengeMode,
    status: raw.status,
    verifierLabel: raw.verifierLabel,
    goal: raw.targetGoal,
    score: raw.score,
    combo: raw.combo,
    maxCombo: raw.maxCombo,
    misses: raw.misses,
    durationSec: raw.durationSec,
    openedAt: raw.openedAt ?? null,
    pledgeDeadlineAt: raw.pledgeDeadlineAt ?? null,
    countdownEndsAt: raw.countdownEndsAt ?? null,
    startedAt: raw.startedAt ?? null,
    endsAt: raw.endsAt ?? null,
    resolvedAt: raw.resolvedAt ?? null,
    verdictReason: raw.verdictReason ?? null,
    serverTime: raw.serverTime,
    potCkb,
    pot: pot as PotSummary | undefined,
    pledges: (raw.pledges ?? []).map(normalizePledge),
    activeTargets: raw.activeTargets ?? [],
    puzzle: raw.puzzle ?? null,
    quorum: raw.quorum ?? null,
  };
}

// ---------- resolution display (challenge verdict vs payment completion) ----------

export interface ResolutionDisplay {
  bannerText: string | null;
  bannerKind: 'win' | 'fail' | 'settling' | 'releasing' | null;
  potTitle: string;
  potNote: string;
  overlayBanner: string | null;
}

// Single source of truth for terminal-state copy: separates the challenge
// verdict (won/failed) from on-chain payment completion (paid/released).
export function challengeResolutionDisplay(c: Challenge | null): ResolutionDisplay {
  const none: ResolutionDisplay = {
    bannerText: null,
    bannerKind: null,
    potTitle: 'Held pot',
    potNote: 'Held · not yet paid',
    overlayBanner: null,
  };
  if (!c) return none;

  const pot = c.pot;
  const pledges = c.pledges ?? [];
  const paid = pot?.paidCount ?? pledges.filter(p => p.status === 'paid').length;
  const released = pot?.releasedCount ?? pledges.filter(p => p.status === 'released').length;
  const reconciling =
    pot?.reconcilingCount ?? pledges.filter(p => p.status === 'reconciling').length;
  const pending =
    pot?.pendingCount ??
    pledges.filter(p =>
      p.status === 'held' || p.status === 'settling' || p.status === 'releasing' || p.status === 'reconciling'
    ).length;

  if (c.status === 'won') {
    const total = pot?.eligibleCount ?? pledges.length;
    if (total === 0) {
      return {
        bannerText: 'Challenge won — no pledges',
        bannerKind: 'win',
        potTitle: 'Pot',
        potNote: 'No pledges to settle',
        overlayBanner: 'CHALLENGE WON',
      };
    }
    if (paid >= total && pending === 0 && reconciling === 0) {
      return {
        bannerText: 'Verified — pot paid',
        bannerKind: 'win',
        potTitle: 'Settled pot',
        potNote: `${paid} of ${total} invoices paid`,
        overlayBanner: 'SETTLED',
      };
    }
    if (reconciling > 0) {
      return {
        bannerText: `Challenge won — ${paid} of ${total} paid (${reconciling} reconciling)`,
        bannerKind: 'settling',
        potTitle: 'Settling pot',
        potNote: `${paid} of ${total} paid · ${reconciling} reconciling`,
        overlayBanner: `SETTLING ${paid}/${total}`,
      };
    }
    return {
      bannerText: `Challenge won — settling ${paid} of ${total}`,
      bannerKind: 'settling',
      potTitle: 'Settling pot',
      potNote: `Settling ${paid} of ${total} invoices`,
      overlayBanner: `SETTLING ${paid}/${total}`,
    };
  }

  if (c.status === 'failed' || c.status === 'cancelled') {
    const total = pot?.totalPledgeCount ?? pledges.length;
    if (total === 0) {
      return {
        bannerText: 'Challenge ended — no pledges',
        bannerKind: 'fail',
        potTitle: 'Pot',
        potNote: 'No pledges to release',
        overlayBanner: 'ENDED',
      };
    }
    if (released >= total && pending === 0 && reconciling === 0) {
      return {
        bannerText: 'Failed — holds released',
        bannerKind: 'fail',
        potTitle: 'Released pot',
        potNote: `${released} of ${total} holds released`,
        overlayBanner: 'HOLDS RELEASED',
      };
    }
    if (reconciling > 0) {
      return {
        bannerText: `Challenge ended — ${released} of ${total} released (${reconciling} reconciling)`,
        bannerKind: 'releasing',
        potTitle: 'Releasing pot',
        potNote: `${released} of ${total} released · ${reconciling} reconciling`,
        overlayBanner: `RELEASING ${released}/${total}`,
      };
    }
    return {
      bannerText: `Challenge ended — releasing ${released} of ${total}`,
      bannerKind: 'releasing',
      potTitle: 'Releasing pot',
      potNote: `Releasing ${released} of ${total} holds`,
      overlayBanner: `RELEASING ${released}/${total}`,
    };
  }

  return none;
}

export function normalizeDryRun(raw: {
  ok: boolean; estimatedFeeCkb?: number; availableOutboundCkb?: number;
  customRecordsBytes?: number; error?: string;
}): DryRunResult {
  return {
    liquidityOk: raw.ok,
    feeCkb: raw.estimatedFeeCkb ?? 0,
    availableCkb: raw.availableOutboundCkb ?? 0,
    hops: 1,
    reason: raw.error,
    customRecordsBytes: raw.customRecordsBytes,
  };
}

export function normalizeReceipt(raw: Record<string, unknown>): PledgeReceipt {
  const tlvHex = (raw.customRecords as Record<string, string> | undefined)?.['4097']
    ?? (raw.customRecords as Record<string, string> | undefined)?.['0x1001'];
  return {
    pledgeId: String(raw.id ?? ''),
    challengeId: String(raw.challengeId ?? ''),
    handle: String(raw.viewerHandle ?? ''),
    amountCkb: Number(raw.amountCkb ?? 0),
    feeCkb: raw.feeCkb as number | undefined,
    status: String(raw.status ?? 'held'),
    invoiceStatus: raw.invoiceStatus as string | undefined,
    paymentStatus: raw.paymentStatus as string | undefined,
    paymentHash: raw.paymentHash as string | undefined,
    invoice: raw.invoiceString as string | undefined,
    tlvHex,
    settlementMs: (raw.settlementMs as number | null | undefined) ?? null,
    paymentPreimage: (raw.paymentPreimage as string | null | undefined) ?? null,
    preimageRevealed: Boolean(raw.preimageRevealed),
  };
}

export function normalizeInspector(raw: RawInspector): FiberInspector {
  const cs = raw.channelSummary ?? {};
  return {
    mode: raw.mode === 'live-fiber-testnet' ? 'live' : 'simulated',
    requestedMode: raw.requestedMode,
    reason: raw.fallbackReason ?? null,
    fnnVersion: raw.creator?.version ?? 'v0.10.1',
    network: 'CKB Testnet',
    liveNodesDetected: raw.liveNodesDetected,
    liveChannelReady: raw.liveChannelReady,
    nodes: {
      creator: {
        alias: raw.creator?.nodeName ?? 'creator',
        pubkey: raw.creator?.pubkey ?? '—',
        rpc: raw.creator?.rpcUrl ?? '—',
      },
      viewer: {
        alias: raw.viewer?.nodeName ?? 'viewer',
        pubkey: raw.viewer?.pubkey ?? '—',
        rpc: raw.viewer?.rpcUrl ?? '—',
      },
    },
    channel: {
      fundingCkb: cs.totalFundingCkb ?? 0,
      viewerOutboundCkb: cs.viewerAvailableCkb ?? 0,
      creatorInboundCkb: cs.creatorBalanceCkb ?? 0,
      heldTlcCkb: cs.viewerPendingHoldCkb ?? 0,
      reserveCkbPerSide: cs.v2ReservePerSideCkb ?? 100,
      estimatedBaseFeeCkb: cs.estimatedBaseFeeCkb,
    },
    rpcLog: (raw.recentRpcEvents ?? []).map(e => ({
      ts: e.timestamp,
      method: `${e.node}:${e.method}`,
      result: e.summary,
      durationMs: e.durationMs,
      error: e.status === 'error' ? e.summary : undefined,
    })),
  };
}

// ---------- receipt token persistence ----------

const TOKEN_KEY = 'clutchpot.pledgeTokens';
export function saveReceiptToken(pledgeId: string, token: string) {
  try {
    const m = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? '{}');
    m[pledgeId] = token;
    localStorage.setItem(TOKEN_KEY, JSON.stringify(m));
  } catch { /* ignore */ }
}
export function receiptToken(pledgeId: string): string | null {
  try {
    const m = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? '{}');
    return m[pledgeId] ?? null;
  } catch { return null; }
}

// ---------- http ----------

async function req<T>(method: string, path: string, body?: unknown, opts?: { tolerateUnok?: boolean }): Promise<T> {
  const res = await fetch(apiUrl(path), {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = undefined;
  try { data = text ? JSON.parse(text) : undefined; } catch { /* non-json */ }
  if (!res.ok && !opts?.tolerateUnok) {
    const msg = (data as { error?: string; message?: string })?.error
      ?? (data as { message?: string })?.message
      ?? `${res.status} ${res.statusText}`;
    throw new Error(msg);
  }
  return data as T;
}

type FiberModeRequest = 'live-fiber-testnet' | 'simulated-fiber-protocol' | 'auto';

export const api = {
  health: () =>
    req<{ ok: boolean; mode?: string; fiberMode?: string; liveChannelReady?: boolean }>('GET', '/api/health'),
  inspector: async () => normalizeInspector(await req<RawInspector>('GET', '/api/fiber/inspector')),
  setFiberMode: async (mode: FiberModeRequest) =>
    normalizeInspector(await req<RawInspector>('POST', '/api/fiber/mode', { mode })),

  listChallenges: async () => {
    const r = await req<{ challenges?: RawChallenge[] } | RawChallenge[]>('GET', '/api/challenges');
    const list = Array.isArray(r) ? r : (r.challenges ?? []);
    return list.map(normalizeChallenge);
  },
  createChallenge: async (input: {
    creatorHandle: string; title: string; mode: ChallengeMode;
    targetGoal?: number; durationSec?: number; pledgeWindowSec?: number;
    pledgeOptionsCkb?: number[]; openImmediately?: boolean; puzzleId?: string;
  }) => {
    const r = await req<{ challenge?: RawChallenge } | RawChallenge>('POST', '/api/challenges', input);
    return normalizeChallenge('challenge' in r && r.challenge ? r.challenge : (r as RawChallenge));
  },
  demoSession: async () => {
    const r = await req<{
      challenge: RawChallenge;
      seededPledges?: { pledge: RawPledge; receiptToken: string; receiptUrl?: string }[];
    }>('POST', '/api/challenges/demo-session', {});
    for (const s of r.seededPledges ?? []) {
      if (s?.pledge?.id && s?.receiptToken) saveReceiptToken(s.pledge.id, s.receiptToken);
    }
    return { challenge: normalizeChallenge(r.challenge) } as DemoSession;
  },
  getChallenge: async (id: string) => {
    const r = await req<{ challenge?: RawChallenge } | RawChallenge>('GET', `/api/challenges/${id}`);
    return normalizeChallenge('challenge' in r && r.challenge ? r.challenge : (r as RawChallenge));
  },
  open: async (id: string) => {
    const r = await req<{ challenge: RawChallenge }>('POST', `/api/challenges/${id}/open`, {});
    return normalizeChallenge(r.challenge ?? (r as unknown as RawChallenge));
  },
  start: async (id: string) => {
    const r = await req<{ challenge: RawChallenge }>('POST', `/api/challenges/${id}/start`, {});
    return normalizeChallenge(r.challenge ?? (r as unknown as RawChallenge));
  },
  forfeit: async (id: string) => {
    const r = await req<{ challenge: RawChallenge }>('POST', `/api/challenges/${id}/forfeit`, {});
    return normalizeChallenge(r.challenge ?? (r as unknown as RawChallenge));
  },
  hit: (id: string, targetId: string, x: number, y: number) =>
    req<{
      accepted: boolean; reason?: string; score: number; combo: number;
      maxCombo: number; misses: number; won: boolean;
      activeTargets: ArenaTarget[]; challenge: RawChallenge;
    }>('POST', `/api/challenges/${id}/hit`, { targetId, x, y }),
  submitCode: (id: string, code: string) =>
    req<{ evaluation: CodeEvaluation; won: boolean; challenge: RawChallenge }>(
      'POST', `/api/challenges/${id}/submit-code`, { code }),
  quorumVote: async (id: string, modName: string, approve: boolean) => {
    const r = await req<{ challenge?: RawChallenge } | RawChallenge>(
      'POST', `/api/challenges/${id}/quorum-vote`, { modName, verdict: approve ? 'won' : 'failed' });
    const raw = 'challenge' in r && r.challenge ? r.challenge : (r as RawChallenge);
    return normalizeChallenge(raw);
  },
  pledgeDryRun: async (id: string, input: { viewerHandle: string; amountCkb: number; dareMessage?: string }) => {
    // 200 when ok:true, 422 when ok:false — parse the body either way
    const r = await req<Parameters<typeof normalizeDryRun>[0]>(
      'POST', `/api/challenges/${id}/pledges/dry-run`, input, { tolerateUnok: true });
    return normalizeDryRun(r);
  },
  pledge: async (id: string, input: {
    viewerHandle: string; amountCkb: number; dareMessage?: string; idempotencyKey: string;
  }) => {
    const r = await req<{
      pledge: RawPledge; receiptToken?: string; receiptUrl?: string; idempotentReplay?: boolean;
    }>('POST', `/api/challenges/${id}/pledges`, input);
    const p = normalizePledge(r.pledge);
    if (r.receiptToken) saveReceiptToken(p.id, r.receiptToken);
    return { ...p, receiptToken: r.receiptToken };
  },
  receipt: async (pledgeId: string, token: string) => {
    const r = await req<{ receipt: Record<string, unknown> }>(
      'GET', `/api/pledges/${pledgeId}/receipt?token=${encodeURIComponent(token)}`);
    return normalizeReceipt(r.receipt ?? (r as unknown as Record<string, unknown>));
  },
};

export function viewerRoomUrl(id: string): string {
  return `${location.origin}/app/c/${id}`;
}
export function overlayUrl(id: string, transparent = true): string {
  return `${location.origin}/app/overlay/${id}${transparent ? '?transparent=1' : ''}`;
}

// terminal-state helpers shared by pages
export function isFinishedStatus(s?: string): boolean {
  return s === 'won' || s === 'failed' || s === 'cancelled';
}
export function isWonStatus(s?: string): boolean {
  return s === 'won';
}
