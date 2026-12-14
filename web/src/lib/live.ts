import { useEffect, useRef, useState, useCallback } from 'react';
import {
  api, apiUrl, normalizeChallenge, normalizePledge,
  type Challenge, type FiberInspector, type ArenaTarget, type Pledge,
} from './api';

export interface LiveState {
  challenge: Challenge | null;
  connected: boolean;
  reconnecting: boolean;
}

const EVENT_TYPES = [
  'snapshot', 'challenge_update', 'pledge_held', 'pledge_updated',
  'targets_update', 'hit_result', 'code_result', 'quorum_vote',
  'resolution_progress', 'resolution_complete', 'heartbeat',
];

function mergePledge(list: Pledge[] | undefined, p: ReturnType<typeof normalizePledge>) {
  const out = list ? [...list] : [];
  const i = out.findIndex(x => x.id === p.id);
  if (i >= 0) out[i] = { ...out[i], ...p }; else out.push(p);
  return out;
}

export function useChallengeStream(id: string | undefined) {
  const [state, setState] = useState<LiveState>({ challenge: null, connected: false, reconnecting: false });
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    if (!id) return;
    let dead = false;
    setState(s => ({ ...s, challenge: null, connected: false, reconnecting: false }));

    api.getChallenge(id)
      .then(c => { if (!dead) setState(s => ({ ...s, challenge: c })); })
      .catch(() => {});

    const es = new EventSource(apiUrl(`/api/challenges/${id}/events`));
    esRef.current = es;

    const on = (raw: MessageEvent) => {
      const type = raw.type;
      let data: Record<string, unknown>;
      try { data = JSON.parse(raw.data); } catch { return; }
      if (type === 'heartbeat') {
        setState(s => ({ ...s, connected: true, reconnecting: false }));
        return;
      }
      setState(s => {
        let c = s.challenge;
        if (type === 'snapshot' || type === 'challenge_update') {
          c = normalizeChallenge(data as never);
        } else if (type === 'pledge_held' || type === 'pledge_updated') {
          if (c) {
            const p = normalizePledge(data as never);
            const pledges = mergePledge(c.pledges, p);
            const potCkb = pledges
              .filter(x => ['held', 'settling', 'inflight', 'checking'].includes(x.status))
              .reduce((sum, x) => sum + (x.amountCkb || 0), 0);
            c = { ...c, pledges, potCkb };
          }
        } else if (type === 'targets_update') {
          if (c) c = { ...c, activeTargets: (data.activeTargets ?? []) as ArenaTarget[] };
        } else if (type === 'hit_result') {
          if (data.challenge) c = normalizeChallenge(data.challenge as never);
          if (c) c = {
            ...c,
            score: data.score as number | undefined,
            combo: data.combo as number | undefined,
            maxCombo: data.maxCombo as number | undefined,
            misses: data.misses as number | undefined,
            activeTargets: (data.activeTargets ?? c.activeTargets) as ArenaTarget[],
          };
        } else if (type === 'resolution_progress') {
          if (c) {
            const pledges = (c.pledges ?? []).map(p => p.id === data.pledgeId
              ? { ...p, status: String(data.status ?? p.status), invoiceStatus: data.invoiceStatus as string | undefined, paymentStatus: data.paymentStatus as string | undefined, settlementMs: data.settlementMs as number | undefined }
              : p);
            c = { ...c, pledges };
          }
        }
        // code_result / quorum_vote: challenge_update follows separately
        return { ...s, challenge: c, connected: true, reconnecting: false };
      });
    };

    for (const t of EVENT_TYPES) es.addEventListener(t, on);
    es.onopen = () => setState(s => ({ ...s, connected: true, reconnecting: false }));
    es.onerror = () => setState(s => ({ ...s, connected: false, reconnecting: true }));
    return () => { dead = true; es.close(); esRef.current = null; };
  }, [id]);

  return state;
}

export function useInspector(pollMs = 8000) {
  const [inspector, setInspector] = useState<FiberInspector | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    api.inspector().then(i => { setInspector(i); setError(null); })
      .catch(e => setError(String(e?.message ?? e)));
  }, []);
  useEffect(() => {
    reload();
    const t = setInterval(reload, pollMs);
    return () => clearInterval(t);
  }, [reload, pollMs]);
  return { inspector, error, reload };
}

// Lightweight ~100ms ticker for smooth broadcast countdown clocks.
export function useNow(active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

// Seconds remaining on the live round clock (or the 3-2-1 countdown).
export function challengeClockSec(c: Challenge | null | undefined, now: number): number | null {
  if (!c) return null;
  if (c.status === 'live' && c.endsAt) return Math.max(0, (c.endsAt - now) / 1000);
  if (c.status === 'countdown' && c.countdownEndsAt) return Math.max(0, (c.countdownEndsAt - now) / 1000);
  return null;
}

// re-exported for component imports that predate the move to api.ts
export { saveReceiptToken, receiptToken } from './api';
