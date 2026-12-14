import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isFinishedStatus, isWonStatus, challengeResolutionDisplay, type DemoSession } from '../lib/api';
import { useChallengeStream, useInspector, useNow, challengeClockSec } from '../lib/live';
import AimRushCanvas from '../components/AimRushCanvas';
import PledgeRail from '../components/PledgeRail';
import FiberInspector from '../components/FiberInspector';
import ObsEmbed from '../components/ObsEmbed';
import { StatusChip } from '../components/StatusChip';
import { sfx, setMuted, isMuted } from '../lib/sound';

type Role = 'dual' | 'viewer' | 'creator';

export default function DemoPage() {
  const [session, setSession] = useState<DemoSession | null>(null);
  const [initErr, setInitErr] = useState<string | null>(null);
  const [role, setRole] = useState<Role>('dual');
  const [muted, setM] = useState(isMuted());
  const [oppositeGuide, setOppositeGuide] = useState<'release' | 'win' | null>(null);
  const id = session?.challenge?.id;
  const { challenge, reconnecting } = useChallengeStream(id);
  const { inspector, reload: reloadInspector } = useInspector();
  const triedOpposite = useRef<Set<string>>(new Set());
  const now = useNow(challenge?.status === 'live' || challenge?.status === 'countdown');
  const clockSec = challengeClockSec(challenge, now);
  // server-synced 3-2-1 countdown
  const countdown = challenge?.status === 'countdown' && clockSec != null && clockSec > 0
    ? Math.ceil(clockSec) : null;

  const init = useCallback(() => {
    setInitErr(null);
    setOppositeGuide(null);
    api.demoSession()
      .then(s => { setSession(s); triedOpposite.current.clear(); })
      .catch(e => setInitErr(String(e?.message ?? e)));
  }, []);

  useEffect(() => { init(); }, [init]);

  const running = challenge?.status === 'live';
  const finished = isFinishedStatus(challenge?.status);
  const res = challengeResolutionDisplay(challenge);

  useEffect(() => {
    if (id && challenge?.id === id && finished) setOppositeGuide(null);
  }, [id, challenge?.id, finished]);

  // refresh the inspector whenever the pot state changes so judges watch
  // the real Testnet channel balance shift
  const potSig = `${challenge?.pot?.heldCount ?? 0}/${challenge?.pot?.paidCount ?? 0}/${challenge?.pot?.releasedCount ?? 0}/${challenge?.status}`;
  useEffect(() => { reloadInspector(); }, [potSig, reloadInspector]);

  // sound on outcome
  const prevStatus = useRef(challenge?.status);
  useEffect(() => {
    const s = challenge?.status;
    if (prevStatus.current !== s) {
      if (isWonStatus(s)) sfx.win();
      if (s === 'failed' || s === 'cancelled') sfx.release();
      prevStatus.current = s;
    }
  }, [challenge?.status]);

  async function startAttempt() {
    if (!id) return;
    sfx.tick();
    try { await api.start(id); } catch { /* status arrives over SSE anyway */ }
  }

  async function forfeit() {
    if (!id) return;
    try { await api.forfeit(id); } catch { /* SSE will carry it */ }
  }

  async function opposite() {
    if (!challenge) return;
    triedOpposite.current.add(challenge.status);
    try {
      const s = await api.demoSession();
      setSession(s);
      setOppositeGuide(isWonStatus(challenge.status) ? 'release' : 'win');
    } catch { /* ignore */ }
  }

  const creatorView = role === 'creator' || role === 'dual';
  const viewerView = role === 'viewer' || role === 'dual';

  return (
    <>
      {reconnecting && <div className="reconnect">Reconnecting to the live feed…</div>}
      <div className="broadcast">
        <div className="broadcast__stage">
          <div className="stage-head">
            <h1>{challenge?.title ?? 'Judge demo'}</h1>
            {challenge && <StatusChip status={challenge.status} />}
            <span className="sub">
              {challenge ? `Aim Rush · ${challenge.goal ?? '—'} targets · ${challenge.durationSec ?? '—'} s` : 'Preparing a fresh round'}
            </span>
          </div>

          <div className={`arena-wrap ${creatorView ? '' : 'is-spectator'}`}>
            <AimRushCanvas
              targets={challenge?.activeTargets ?? []}
              running={!!running}
              interactive={creatorView && !!running}
              finished={!!finished}
              combo={challenge?.combo}
              onHit={(tid, hx, hy) => { if (id) void api.hit(id, tid, hx, hy).catch(() => {}); }}
            />
            {countdown != null && (
              <div className="arena-overlay"><span className="countdown">{countdown}</span></div>
            )}
            {finished && res.bannerText && (
              <div className={`arena-banner ${res.bannerKind === 'win' ? 'arena-banner--win' : res.bannerKind === 'fail' ? 'arena-banner--fail' : 'arena-banner--pending'}`}>
                {res.bannerText}
              </div>
            )}
          </div>

          {oppositeGuide && !finished && (
            <div className="callout callout--guide">
              {oppositeGuide === 'release'
                ? 'Opposite outcome ready (Release path): place your own pledge or inspect a withheld receipt on the right, then click Start attempt → Forfeit / test release to see Fiber cancel_invoice restore the viewer balance.'
                : 'Opposite outcome ready (Win path): place your own pledge (optional), then click Start attempt and clear the targets to verify settle_invoice and WebCrypto SHA-256 preimage proof.'}
            </div>
          )}

          <div className="controls">
            {creatorView && (
              <>
                <button className="btn" onClick={startAttempt} disabled={!id || challenge?.status !== 'open'}>Start attempt</button>
                <button className="btn btn--danger" onClick={forfeit} disabled={!id || !!finished}>Forfeit / test release</button>
                {finished && !triedOpposite.current.has(challenge!.status) && (
                  <button className="btn btn--ghost" onClick={opposite}>
                    Try opposite outcome
                  </button>
                )}
              </>
            )}
            <button className="btn btn--ghost" onClick={init}>Reset / new demo round</button>
            <button className="btn btn--ghost" onClick={() => { const m = !muted; setM(m); setMuted(m); if (!m) sfx.click(); }}>
              {muted ? 'Unmute' : 'Mute'}
            </button>
            <div className="role-seg" role="group" aria-label="Role view">
              {([['dual', 'Dual judge view'], ['viewer', 'Viewer only'], ['creator', 'Creator only']] as const).map(([v, l]) => (
                <button key={v} className={role === v ? 'is-on' : ''} onClick={() => setRole(v)}>{l}</button>
              ))}
            </div>
          </div>

          {initErr && <p className="err-line">Demo session failed: {initErr}. Is the backend on :8787 up?</p>}
          {challenge?.mode === 'aim-rush' && challenge && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Score <span className="mono">{challenge.score ?? 0}/{challenge.goal ?? '—'}</span>
              {challenge.combo ? <> · combo <span className="mono">×{challenge.combo}</span></> : null}
              {clockSec != null ? <> · <span className="mono">{clockSec.toFixed(1)}s</span></> : null}
              {!creatorView && ' · spectator view'}
            </p>
          )}

          {id && <ObsEmbed challengeId={id} />}
          <FiberInspector inspector={inspector} challenge={challenge ?? null} onRefresh={reloadInspector} />
        </div>

        <div className="broadcast__rail">
          <PledgeRail challenge={challenge ?? null} canPledge={viewerView && !!challenge && challenge.status === 'open'} />
        </div>
      </div>
    </>
  );
}
