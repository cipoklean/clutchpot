import { useState } from 'react';
import { api, type Challenge, type FiberInspector } from '../lib/api';

const RESERVE = 100;
const UDT_RESERVE = 185;

export function ModeBadge({ inspector }: { inspector: FiberInspector | null }) {
  if (!inspector) return <span className="mode-badge mode-badge--off"><span className="dot" />Checking node…</span>;
  if (inspector.mode === 'live') {
    return (
      <span className="mode-badge mode-badge--live" title={`fnn ${inspector.fnnVersion ?? ''} · ${inspector.network ?? 'Testnet'}`}>
        <span className="dot" />Live Fiber
        <span className="mode-badge__ext">{inspector.fnnVersion ?? ''} {inspector.network ?? 'Testnet'}</span>
      </span>
    );
  }
  return (
    <span className="mode-badge mode-badge--sim" title={inspector.reason ?? 'fnn node unreachable'}>
      <span className="dot" />Simulated Fiber
      <span className="mode-badge__ext">protocol · disclosed</span>
    </span>
  );
}

export default function FiberInspector({ inspector, challenge, onRefresh }: {
  inspector: FiberInspector | null;
  challenge: Challenge | null;
  onRefresh?: () => void;
}) {
  const [modeBusy, setModeBusy] = useState(false);
  async function switchMode(mode: 'live-fiber-testnet' | 'simulated-fiber-protocol' | 'auto') {
    setModeBusy(true);
    try { await api.setFiberMode(mode); onRefresh?.(); } catch { /* leave badge as-is */ }
    finally { setModeBusy(false); }
  }
  const ch = inspector?.channel;
  const total = Math.max(1, (ch?.viewerOutboundCkb ?? 0) + (ch?.creatorInboundCkb ?? 0) + (ch?.heldTlcCkb ?? 0) + 2 * (ch?.reserveCkbPerSide ?? RESERVE));
  const segs = ch ? [
    { label: `Viewer spendable ${ch.viewerOutboundCkb} CKB`, v: ch.viewerOutboundCkb, c: '#1a4be0' },
    { label: `Held TLCs ${ch.heldTlcCkb} CKB`, v: ch.heldTlcCkb, c: '#f5b942' },
    { label: `Creator inbound ${ch.creatorInboundCkb} CKB`, v: ch.creatorInboundCkb, c: '#34d399' },
    { label: `V2 reserve ${2 * ch.reserveCkbPerSide} CKB`, v: 2 * ch.reserveCkbPerSide, c: '#9aa0ab' },
  ] : [];

  return (
    <details className="inspector-drawer">
      <summary>Fiber protocol inspector {inspector && <ModeBadge inspector={inspector} />}</summary>
      <div className="insp">
        {!inspector && <p className="muted">Loading node info…</p>}
        {inspector && (
          <>
            <div className="mode-toggle" role="group" aria-label="Fiber backend mode">
              <span className="muted" style={{ fontSize: 12 }}>Backend mode:</span>
              {(['live-fiber-testnet', 'simulated-fiber-protocol', 'auto'] as const).map(m => (
                <button
                  key={m}
                  className="btn btn--sm btn--ghost"
                  disabled={modeBusy}
                  onClick={() => void switchMode(m)}
                >{m === 'live-fiber-testnet' ? 'Live testnet' : m === 'simulated-fiber-protocol' ? 'Simulator' : 'Auto'}</button>
              ))}
              {inspector.requestedMode && <span className="muted" style={{ fontSize: 12 }}>requested: {inspector.requestedMode}</span>}
            </div>
            {inspector.reason && <p className="muted" style={{ fontSize: 12, margin: 0 }}>{inspector.reason}</p>}
            <div className="insp__nodes">
              {(['creator', 'viewer'] as const).map(k => (
                <div className="insp__node" key={k}>
                  <b>{k === 'creator' ? 'Creator node' : 'Viewer node'} · {inspector.nodes[k].alias}</b>
                  <code>{inspector.nodes[k].pubkey}</code>
                  <div className="muted" style={{ marginTop: 4 }}>RPC {inspector.nodes[k].rpc}</div>
                </div>
              ))}
            </div>
            {ch && (
              <div className="liq">
                <b style={{ fontSize: 13 }}>Channel liquidity</b>
                <div className="liq__bar">
                  {segs.map((s, i) => <i key={i} style={{ width: `${(s.v / total) * 100}%`, background: s.c }} />)}
                </div>
                <div className="liq__legend">
                  {segs.map((s, i) => <span key={i}><i style={{ background: s.c }} />{s.label}</span>)}
                </div>
                <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
                  V2 channels keep a {ch.reserveCkbPerSide} CKB reserve per side ({UDT_RESERVE} CKB on cWBTC UDT channels).
                </div>
              </div>
            )}
            {challenge && challenge.pledges?.length > 0 && (
              <table className="insp__table">
                <thead><tr><th>payment_hash</th><th>invoice</th><th>payment</th><th>settled</th></tr></thead>
                <tbody>
                  {challenge.pledges.map(p => (
                    <tr key={p.id}>
                      <td>{p.paymentHash ? p.paymentHash.slice(0, 14) + '…' : '—'}</td>
                      <td>{p.invoiceStatus ?? '—'}</td>
                      <td>{p.paymentStatus ?? p.status}</td>
                      <td>{p.settlementMs != null ? `${p.settlementMs} ms` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="rpc-log" aria-label="JSON-RPC trace">
              {(inspector.rpcLog ?? []).length === 0 && <div className="muted">No RPC calls yet.</div>}
              {(inspector.rpcLog ?? []).slice(-30).map((t, i) => (
                <div key={i}>
                  <span className="muted">{new Date(t.ts).toLocaleTimeString()} </span>
                  <span className={t.error ? 'e' : 'm'}>{t.method}</span>
                  {t.durationMs != null ? <span className="muted"> {t.durationMs}ms</span> : null}
                  {t.error ? <span className="e"> · {t.error}</span> : t.result ? <span className="muted"> · {t.result}</span> : null}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
