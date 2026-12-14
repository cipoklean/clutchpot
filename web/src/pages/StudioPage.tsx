import { useEffect, useState } from 'react';
import { api, isFinishedStatus, challengeResolutionDisplay, viewerRoomUrl, overlayUrl, type ChallengeMode, type CodeEvaluation } from '../lib/api';
import { useChallengeStream, useInspector } from '../lib/live';
import AimRushCanvas from '../components/AimRushCanvas';
import ObsEmbed from '../components/ObsEmbed';
import FiberInspector from '../components/FiberInspector';
import { StatusChip } from '../components/StatusChip';

const DEFAULT_CODE = `// Code Sprint: make every test pass.
// The verifier calls solve(input) for each case.
function solve(input) {
  return input;
}
`;

const MODS = ['kestrel_m', 'anik_9', 'ollie.q'];

const MODE_DEFAULTS: Record<ChallengeMode, { title: string; goal: number; durationSec: number }> = {
  'aim-rush': { title: 'Aim Rush — 12 targets in 15s', goal: 12, durationSec: 15 },
  'code-sprint': { title: 'Code Sprint — timed JS challenge', goal: 6, durationSec: 90 },
  'stream-quorum': { title: 'Stream Quorum — live stream bounty', goal: 2, durationSec: 120 },
};

export default function StudioPage() {
  const [mode, setMode] = useState<ChallengeMode>('aim-rush');
  const [creatorHandle, setCreatorHandle] = useState('@nova_plays');
  const [title, setTitle] = useState(MODE_DEFAULTS['aim-rush'].title);
  const [goal, setGoal] = useState(MODE_DEFAULTS['aim-rush'].goal);
  const [durationSec, setDurationSec] = useState(MODE_DEFAULTS['aim-rush'].durationSec);
  const [code, setCode] = useState(DEFAULT_CODE);
  const [codeOut, setCodeOut] = useState<CodeEvaluation | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const { challenge, reconnecting } = useChallengeStream(challengeId ?? undefined);
  const { inspector, reload: reloadInspector } = useInspector(15000);

  useEffect(() => {
    api.listChallenges().then(list => {
      const live = (list ?? []).find(c => c.status === 'live' || c.status === 'open' || c.status === 'countdown');
      if (live && !challengeId) setChallengeId(live.id);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // pre-fill the code editor with the loaded puzzle's starter code
  useEffect(() => {
    if (challenge?.puzzle?.starterCode) setCode(challenge.puzzle.starterCode);
  }, [challenge?.puzzle?.id]);

  function selectMode(next: ChallengeMode) {
    setMode(next);
    const defaultTitles = Object.values(MODE_DEFAULTS).map(d => d.title);
    if (!title.trim() || defaultTitles.includes(title)) {
      setTitle(MODE_DEFAULTS[next].title);
    }
    setGoal(MODE_DEFAULTS[next].goal);
    setDurationSec(MODE_DEFAULTS[next].durationSec);
  }

  async function create() {
    setBusy(true); setErr(null); setCodeOut(null);
    try {
      const c = await api.createChallenge({
        creatorHandle: creatorHandle || '@studio_host',
        title, mode,
        targetGoal: mode === 'aim-rush' ? goal : undefined,
        durationSec: mode !== 'code-sprint' ? durationSec : undefined,
        openImmediately: true,
      });
      setChallengeId(c.id);
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    } finally { setBusy(false); }
  }

  async function runCode() {
    if (!challengeId) return;
    setBusy(true);
    try {
      const r = await api.submitCode(challengeId, code);
      setCodeOut(r.evaluation);
    } catch (e) {
      setCodeOut({ passed: false, passedCount: 0, totalCount: 0, runtimeMs: 0, error: String((e as Error)?.message ?? e), caseResults: [] });
    }
    finally { setBusy(false); }
  }

  async function vote(mod: string, approve: boolean) {
    if (!challengeId) return;
    try { await api.quorumVote(challengeId, mod, approve); } catch { /* SSE carries the verdict */ }
  }

  async function copy(text: string, key: string) {
    try { await navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(null), 1600); }
    catch { window.prompt('Copy', text); }
  }

  const running = challenge?.status === 'live';
  const finished = isFinishedStatus(challenge?.status);
  const res = challengeResolutionDisplay(challenge);
  const paid = (challenge?.pledges ?? []).filter(p => p.status === 'paid').length;

  return (
    <>
      {reconnecting && <div className="reconnect">Reconnecting to the live feed…</div>}
      <div className="studio">
        <div className="panel-card studio__form">
          <h2>Creator studio</h2>
          <div className="mode-tabs" role="group" aria-label="Challenge mode">
            <button className={`mode-tab ${mode === 'aim-rush' ? 'is-on' : ''}`} onClick={() => selectMode('aim-rush')}>
              <b>Aim Rush</b><span>Server-verified 60 fps arena</span>
            </button>
            <button className={`mode-tab ${mode === 'code-sprint' ? 'is-on' : ''}`} onClick={() => selectMode('code-sprint')}>
              <b>Code Sprint</b><span>Live JS test verifier</span>
            </button>
            <button className={`mode-tab ${mode === 'stream-quorum' ? 'is-on' : ''}`} onClick={() => selectMode('stream-quorum')}>
              <b>Stream Quorum</b><span>Any Twitch/YouTube game</span>
            </button>
          </div>
          <div className="field">
            <label htmlFor="s-handle">Creator handle</label>
            <input id="s-handle" value={creatorHandle} maxLength={24} onChange={e => setCreatorHandle(e.target.value)} autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="s-title">Title</label>
            <input id="s-title" value={title} onChange={e => setTitle(e.target.value)} />
          </div>
          {mode === 'aim-rush' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field"><label htmlFor="s-goal">Target goal</label>
                <input id="s-goal" type="number" min={1} value={goal} onChange={e => setGoal(+e.target.value)} /></div>
              <div className="field"><label htmlFor="s-dur">Timer (seconds)</label>
                <input id="s-dur" type="number" min={5} value={durationSec} onChange={e => setDurationSec(+e.target.value)} /></div>
            </div>
          )}
          {mode === 'stream-quorum' && (
            <>
              <div className="field"><label htmlFor="s-dur2">Timer (seconds)</label>
                <input id="s-dur2" type="number" min={5} value={durationSec} onChange={e => setDurationSec(+e.target.value)} /></div>
              <p className="disclosure">2-of-3 Moderator Quorum (manual): three named moderators vote; the majority verdict settles the invoices.</p>
            </>
          )}
          {mode === 'code-sprint' && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>The streamer submits JavaScript; the server runs the tests and returns the verdict.</p>
          )}
          <button className="btn" onClick={create} disabled={busy}>{busy ? 'Creating…' : 'Create challenge'}</button>
          {err && <p className="err-line">{err}</p>}
          {challenge && (
            <>
              <div className="url-row">
                <input readOnly value={viewerRoomUrl(challenge.id)} onFocus={e => e.target.select()} aria-label="Viewer room URL" />
                <button className="btn btn--sm" onClick={() => copy(viewerRoomUrl(challenge.id), 'room')}>{copied === 'room' ? 'Copied' : 'Copy room URL'}</button>
              </div>
              <div className="url-row">
                <input readOnly value={overlayUrl(challenge.id)} onFocus={e => e.target.select()} aria-label="OBS browser source URL" />
                <button className="btn btn--sm" onClick={() => copy(overlayUrl(challenge.id), 'obs')}>{copied === 'obs' ? 'Copied' : 'Copy OBS source URL'}</button>
              </div>
            </>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          {!challenge && <div className="panel-card empty">Create a challenge to open the broadcast room.</div>}
          {challenge && (
            <>
              <div className="panel-card" style={{ padding: 18 }}>
                <div className="stage-head">
                  <h2 style={{ margin: 0 }}>{challenge.title}</h2>
                  <StatusChip status={challenge.status} />
                  <span className="sub">{paid > 0 ? `${paid} paid` : `${challenge.pledges?.length ?? 0} pledges`} · pot <span className="mono">{challenge.potCkb} CKB</span></span>
                </div>
                <div className="controls" style={{ marginTop: 12 }}>
                  <button className="btn" onClick={() => void api.start(challenge.id).catch(() => {})} disabled={running || !!finished}>Start attempt</button>
                  <button className="btn btn--danger" onClick={() => void api.forfeit(challenge.id).catch(() => {})} disabled={!!finished}>Forfeit / test release</button>
                </div>
              </div>

              {challenge.mode === 'aim-rush' && (
                <div className={`arena-wrap`}>
                  <AimRushCanvas targets={challenge.activeTargets ?? []} running={!!running} interactive={!!running} finished={!!finished} combo={challenge.combo}
                    onHit={(tid, hx, hy) => void api.hit(challenge.id, tid, hx, hy).catch(() => {})} />
                  {finished && res.bannerText && <div className={`arena-banner ${res.bannerKind === 'win' ? 'arena-banner--win' : res.bannerKind === 'fail' ? 'arena-banner--fail' : 'arena-banner--pending'}`}>{res.bannerText}</div>}
                </div>
              )}

              {challenge.mode === 'code-sprint' && (
                <div className="panel-card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {challenge.puzzle && (
                    <div>
                      <b style={{ fontSize: 14 }}>{challenge.puzzle.title}</b>
                      <p className="muted" style={{ fontSize: 13, margin: '4px 0 8px' }}>{
                        challenge.puzzle.prompt.split(/`([^`]+)`/).map((seg, i) =>
                          i % 2 === 1 ? <code key={i}>{seg}</code> : seg
                        )
                      }</p>
                      {(challenge.puzzle.sampleCases ?? []).length > 0 && (
                        <div className="code-out" style={{ marginBottom: 8 }}>
                          {challenge.puzzle.sampleCases.map(c =>
                            `solve(${c.args.map(a => JSON.stringify(a)).join(', ')}) -> ${JSON.stringify(c.expected)}`
                          ).join('\n')}
                        </div>
                      )}
                    </div>
                  )}
                  <label htmlFor="s-code" style={{ fontSize: 13, color: 'var(--p-muted)' }}>Solution code (runs on the server)</label>
                  <textarea id="s-code" className="code-editor" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} />
                  <div><button className="btn" onClick={runCode} disabled={busy || !!finished}>{busy ? 'Running…' : 'Run & verify on server'}</button></div>
                  {codeOut && (
                    <div className={`code-out ${codeOut.passed ? 'code-out--pass' : 'code-out--fail'}`}>
                      {`${codeOut.passed ? 'PASSED' : 'FAILED'} · ${codeOut.passedCount}/${codeOut.totalCount} tests · ${codeOut.runtimeMs} ms` +
                        (codeOut.error ? `\nerror: ${codeOut.error}` : '') +
                        codeOut.caseResults.map(c =>
                          `\n${c.passed ? '✓' : '✗'} ${c.hidden ? '(hidden) ' : ''}${c.label}${c.error ? ` — ${c.error}` : ''}`
                        ).join('')}
                    </div>
                  )}
                </div>
              )}

              {challenge.mode === 'stream-quorum' && (
                <div className="panel-card" style={{ padding: 18 }}>
                  <b style={{ fontSize: 14 }}>Moderator vote console</b>
                  {challenge.quorum && (
                    <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                      {challenge.quorum.requiredAgreement}-of-3 agreement required
                      {challenge.quorum.decidedVerdict ? ` · decided: ${challenge.quorum.decidedVerdict}` : ` · ${challenge.quorum.wonVotes} won / ${challenge.quorum.failedVotes} failed votes`}
                    </p>
                  )}
                  <div className="quorum-console" style={{ marginTop: 10 }}>
                    {MODS.map(mod => {
                      const v = challenge.quorum?.votes?.find(x => x.modName === mod);
                      return (
                        <div className="voter" key={mod}>
                          <b>{mod}</b>
                          <StatusChip status={v?.verdict === 'won' ? 'won' : v?.verdict === 'failed' ? 'failed' : 'open'} />
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button className="btn btn--sm" onClick={() => vote(mod, true)} disabled={!!finished}>Approve</button>
                            <button className="btn btn--sm btn--danger" onClick={() => vote(mod, false)} disabled={!!finished}>Reject</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <ObsEmbed challengeId={challenge.id} />
              <div className="panel-card" style={{ padding: 18 }}>
                <h3 style={{ margin: '0 0 8px', font: '500 16px/1.2 var(--font-text)' }}>Settlement tracker</h3>
                {(challenge.pledges ?? []).length === 0 && <p className="muted" style={{ margin: 0, fontSize: 13 }}>No pledges yet.</p>}
                <table className="insp__table">
                  <thead><tr><th>Viewer</th><th>Amount</th><th>Status</th><th>Latency</th></tr></thead>
                  <tbody>
                    {(challenge.pledges ?? []).map(p => (
                      <tr key={p.id}><td>{p.handle}</td><td>{p.amountCkb} CKB</td><td><StatusChip status={p.status} /></td><td>{p.settlementMs != null ? `${p.settlementMs} ms` : '—'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <FiberInspector inspector={inspector} challenge={challenge} onRefresh={reloadInspector} />
            </>
          )}
        </div>
      </div>
    </>
  );
}
