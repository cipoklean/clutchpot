import { useChallengeStream, useNow, challengeClockSec } from '../lib/live';
import { isFinishedStatus, challengeResolutionDisplay } from '../lib/api';
import AimRushCanvas from '../components/AimRushCanvas';
import PledgeRail from '../components/PledgeRail';
import FiberInspector from '../components/FiberInspector';
import { StatusChip } from '../components/StatusChip';
import { useInspector } from '../lib/live';

export default function ViewerPage({ id }: { id: string }) {
  const { challenge, reconnecting } = useChallengeStream(id);
  const { inspector, reload: reloadInspector } = useInspector(15000);
  const running = challenge?.status === 'live';
  const finished = isFinishedStatus(challenge?.status);
  const res = challengeResolutionDisplay(challenge);
  // tick during the live round AND during the open pledge window so the
  // pledge-deadline countdown stays accurate
  const ticking = !!running || challenge?.status === 'countdown'
    || (challenge?.status === 'open' && challenge?.pledgeDeadlineAt != null);
  const now = useNow(ticking);
  const clockSec = challengeClockSec(challenge, now);

  const pledgeWindowSec =
    challenge?.status === 'open' && challenge?.pledgeDeadlineAt != null
      ? Math.max(0, (challenge.pledgeDeadlineAt - now) / 1000)
      : null;

  function scrollToComposer() {
    document.getElementById('pledge-composer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <>
      {reconnecting && <div className="reconnect">Reconnecting to the live feed…</div>}
      <div className="viewer">
        <div className="broadcast__stage">
          <div className="stage-head">
            <h1>{challenge?.title ?? 'Live round'}</h1>
            {challenge && <StatusChip status={challenge.status} />}
            <span className="sub">
              {challenge
                ? `${modeName(challenge.mode)} · by ${challenge.creatorHandle ?? '@creator'}`
                : 'Loading the round'}
            </span>
          </div>

          {challenge && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              {rulesLine(challenge)}
              {pledgeWindowSec != null && (
                <> · Pledge window: <span className="mono">{fmtLeft(pledgeWindowSec)}</span> left</>
              )}
              {clockSec != null && challenge.status !== 'open' && (
                <> · <span className="mono">{clockSec.toFixed(1)}s left</span></>
              )}
              {finished && <> · {res.potNote}</>}
            </p>
          )}

          <div className="arena-wrap is-spectator">
            <AimRushCanvas
              targets={challenge?.activeTargets ?? []}
              running={!!running}
              interactive={false}
              finished={!!finished}
              combo={challenge?.combo}
            />
            {finished && res.bannerText && (
              <div className={`arena-banner ${res.bannerKind === 'win' ? 'arena-banner--win' : res.bannerKind === 'fail' ? 'arena-banner--fail' : 'arena-banner--pending'}`}>
                {res.bannerText}
              </div>
            )}
          </div>
          {challenge && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Score <span className="mono">{challenge.score ?? 0}{challenge.goal ? `/${challenge.goal}` : ''}</span>
              {challenge.combo ? <> · combo <span className="mono">×{challenge.combo}</span></> : null}
            </p>
          )}
          {challenge?.mode === 'stream-quorum' && challenge.quorum && (
            <div className="panel-card" style={{ padding: 14 }}>
              <b style={{ fontSize: 13 }}>Moderator quorum ({challenge.quorum.requiredAgreement} of 3, manual)</b>
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                {challenge.quorum.votes.length === 0 && <span className="chip chip--open">watching — no votes yet</span>}
                {challenge.quorum.votes.map(v => (
                  <span key={v.modName} className={`chip ${v.verdict === 'won' ? 'chip--paid' : 'chip--failed'}`}>
                    {v.modName}: {v.verdict === 'won' ? 'approve' : 'reject'}
                  </span>
                ))}
              </div>
            </div>
          )}
          <FiberInspector inspector={inspector} challenge={challenge ?? null} onRefresh={reloadInspector} />
        </div>
        <div className="broadcast__rail">
          <PledgeRail challenge={challenge ?? null} canPledge={!!challenge && challenge.status === 'open'} />
        </div>
      </div>

      {challenge?.status === 'open' && (
        <div className="pledge-bar">
          <span className="pledge-bar__pot">{challenge.potCkb} CKB held</span>
          {pledgeWindowSec != null && (
            <span className="pledge-bar__window mono">{fmtLeft(pledgeWindowSec)} left</span>
          )}
          <button className="btn btn--sm" onClick={scrollToComposer}>Pledge CKB</button>
        </div>
      )}
    </>
  );
}

function modeName(m?: string) {
  return m === 'aim-rush' ? 'Aim Rush' : m === 'code-sprint' ? 'Code Sprint' : m === 'stream-quorum' ? 'Stream Quorum' : 'Challenge';
}

function rulesLine(c: { mode: string; goal?: number; durationSec?: number }) {
  if (c.mode === 'aim-rush') return `Hit ${c.goal ?? '—'} targets in ${c.durationSec ?? '—'}s`;
  if (c.mode === 'code-sprint') return `Pass all ${c.goal ?? '—'} server JS tests`;
  if (c.mode === 'stream-quorum') return '2-of-3 moderator quorum';
  return 'Challenge rules';
}

function fmtLeft(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}
