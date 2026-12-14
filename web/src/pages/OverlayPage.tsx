import { useEffect, useMemo, useRef, useState } from 'react';
import { useChallengeStream, useNow, challengeClockSec } from '../lib/live';
import { challengeResolutionDisplay, isFinishedStatus, type Pledge } from '../lib/api';

export default function OverlayPage({ id }: { id: string }) {
  const { challenge } = useChallengeStream(id);
  const now = useNow(challenge?.status === 'live' || challenge?.status === 'countdown');
  const remaining = challengeClockSec(challenge, now);
  const preview = new URLSearchParams(location.search).has('preview');
  const [toast, setToast] = useState<Pledge | null>(null);
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    document.body.classList.toggle('obs-preview', preview);
    document.body.classList.toggle('obs', !preview);
    return () => { document.body.classList.remove('obs', 'obs-preview'); };
  }, [preview]);

  // toast on newly-held pledges
  useEffect(() => {
    const ps = challenge?.pledges ?? [];
    const fresh = ps.filter(p => p.status === 'held' && !seen.current.has(p.id));
    for (const p of ps) seen.current.add(p.id);
    if (fresh.length) {
      setToast(fresh[fresh.length - 1]);
      const t = setTimeout(() => setToast(null), 4200);
      return () => clearTimeout(t);
    }
  }, [challenge?.pledges]);

  const goal = challenge?.goal ?? 0;
  const score = challenge?.score ?? 0;
  const frac = goal ? Math.min(1, score / goal) : 0;
  const held = useMemo(() => (challenge?.pledges ?? [])
    .filter(p => ['held', 'settling'].includes(p.status))
    .reduce((s, p) => s + p.amountCkb, 0), [challenge?.pledges]);

  const res = challengeResolutionDisplay(challenge);
  const outcome = res.overlayBanner;
  const finished = isFinishedStatus(challenge?.status);
  const potText = finished
    ? (res.bannerKind === 'win' ? `${challenge?.potCkb ?? held} CKB paid`
      : res.bannerKind === 'fail' ? `${challenge?.potCkb ?? held} CKB released`
      : `${held} CKB held`)
    : `${held} CKB held`;

  return (
    <>
      <div className={`obs-hud ${new URLSearchParams(location.search).get('pos') === 'bottom' ? 'obs-hud--bottom' : 'obs-hud--top'}`}>
        <span>{challenge?.title ?? 'Clutch Pot'}</span>
        <span className="bar"><i style={{ width: `${frac * 100}%` }} /></span>
        <span className="t">{score}{goal ? `/${goal}` : ''}</span>
        {remaining != null && <span className="t">{Math.max(0, remaining).toFixed(1)}s</span>}
        <span className="pot">{potText}</span>
      </div>
      {toast && (
        <div className="obs-toast">
          <span className="chip chip--held">Held</span>
          <span><b>{toast.handle}</b> · {toast.amountCkb} CKB{toast.dare ? ` · “${toast.dare}”` : ''}</span>
        </div>
      )}
      {outcome && (
        <div className={`obs-banner ${res.bannerKind === 'win' ? 'obs-banner--win' : res.bannerKind === 'fail' ? 'obs-banner--fail' : 'obs-banner--pending'}`}>
          {outcome}
        </div>
      )}
    </>
  );
}
