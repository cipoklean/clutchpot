import { useChallengeStream, useNow, challengeClockSec } from '../lib/live';
import { isFinishedStatus, isWonStatus } from '../lib/api';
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
  const now = useNow(!!running || challenge?.status === 'countdown');
  const clockSec = challengeClockSec(challenge, now);

  return (
    <>
      {reconnecting && <div className="reconnect">Reconnecting to the live feed…</div>}
      <div className="viewer">
        <div className="broadcast__stage">
          <div className="stage-head">
            <h1>{challenge?.title ?? 'Live round'}</h1>
            {challenge && <StatusChip status={challenge.status} />}
            <span className="sub">
              {challenge ? `${modeName(challenge.mode)} · ${challenge.goal ?? '—'} goal` : 'Loading the round'}
            </span>
          </div>
          <div className="arena-wrap is-spectator">
            <AimRushCanvas
              targets={challenge?.activeTargets ?? []}
              running={!!running}
              interactive={false}
              finished={!!finished}
              combo={challenge?.combo}
            />
            {finished && (
              <div className={`arena-banner ${isWonStatus(challenge?.status) ? 'arena-banner--win' : 'arena-banner--fail'}`}>
                {isWonStatus(challenge?.status) ? 'Verified — pot paid' : 'Failed — holds released'}
              </div>
            )}
          </div>
          {challenge && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Score <span className="mono">{challenge.score ?? 0}{challenge.goal ? `/${challenge.goal}` : ''}</span>
              {challenge.combo ? <> · combo <span className="mono">×{challenge.combo}</span></> : null}
              {clockSec != null ? <> · <span className="mono">{clockSec.toFixed(1)}s left</span></> : null}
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
          <PledgeRail challenge={challenge ?? null} canPledge={!!challenge && challenge.status !== 'live' && !finished} />
        </div>
      </div>
    </>
  );
}

function modeName(m?: string) {
  return m === 'aim-rush' ? 'Aim Rush' : m === 'code-sprint' ? 'Code Sprint' : m === 'stream-quorum' ? 'Stream Quorum' : 'Challenge';
}

