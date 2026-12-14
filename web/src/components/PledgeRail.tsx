import { useMemo, useRef, useState } from 'react';
import { api, type Challenge, type DryRunResult } from '../lib/api';
import { StatusChip } from './StatusChip';
import ReceiptModal from './ReceiptModal';
import { receiptToken } from '../lib/live';
import { sfx } from '../lib/sound';

const TLV_MAX = 1800;
const AMOUNTS = [1, 5, 10, 25];

function dareBytes(dare: string): number {
  return new TextEncoder().encode(dare).length;
}

export function potLabel(c: Challenge | null): { text: string; cls: string; note: string } {
  if (!c) return { text: '0 CKB', cls: '', note: 'Waiting for the round' };
  const st = c.status;
  if (st === 'won') return { text: `${c.potCkb ?? 0} CKB`, cls: 'pot__value--paid', note: 'Settled to creator' };
  if (st === 'failed' || st === 'cancelled') return { text: `${c.potCkb ?? 0} CKB`, cls: 'pot__value--rel', note: 'Holds released' };
  return { text: `${c.potCkb ?? 0} CKB`, cls: 'pot__value--held', note: 'Held · not yet paid' };
}

export function settlementProgress(c: Challenge | null): string | null {
  if (!c || (c.status !== 'won' && c.status !== 'failed' && c.status !== 'cancelled')) return null;
  const total = c.pot?.totalPledgeCount ?? c.pledges?.length ?? 0;
  if (!total) return 'No pledges to resolve';
  if (c.status === 'won') {
    const paid = c.pot?.paidCount ?? (c.pledges ?? []).filter(p => p.status === 'paid').length;
    return `${paid} of ${total} invoices paid`;
  }
  const rel = c.pot?.releasedCount ?? (c.pledges ?? []).filter(p => p.status === 'released').length;
  return `${rel} of ${total} holds released`;
}

export default function PledgeRail({ challenge, canPledge }: { challenge: Challenge | null; canPledge: boolean }) {
  const [amount, setAmount] = useState(5);
  const [handle, setHandle] = useState('');
  const [dare, setDare] = useState('');
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const [dryErr, setDryErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [receiptFor, setReceiptFor] = useState<string | null>(null);
  const idem = useRef<string>(crypto.randomUUID());
  const bytes = dareBytes(dare);
  const overBytes = bytes > TLV_MAX;

  const pot = potLabel(challenge);
  const progress = settlementProgress(challenge);
  const pledges = useMemo(() => [...(challenge?.pledges ?? [])].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)), [challenge]);

  async function doDryRun() {
    if (!challenge || overBytes) return;
    setDryErr(null); setErr(null);
    try {
      const r = await api.pledgeDryRun(challenge.id, {
        viewerHandle: handle || 'viewer', amountCkb: amount, dareMessage: dare || undefined,
      });
      setDry(r);
    } catch (e) {
      setDry(null);
      setDryErr(String((e as Error)?.message ?? e));
    }
  }

  async function confirm() {
    if (!challenge || busy || overBytes) return;
    setBusy(true); setErr(null);
    try {
      const p = await api.pledge(challenge.id, {
        viewerHandle: handle || 'viewer', amountCkb: amount, dareMessage: dare || undefined,
        idempotencyKey: idem.current,
      });
      sfx.hold();
      setDry(null); setDare('');
      idem.current = crypto.randomUUID(); // next attempt gets a fresh key
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="panel-card pot">
        <div className="pot__label">{
          challenge?.status === 'won' ? 'Settled pot'
          : (challenge?.status === 'failed' || challenge?.status === 'cancelled') ? 'Released pot'
          : 'Held pot'
        }</div>
        <div className={`pot__value ${pot.cls}`}>{pot.text}</div>
        <div className="pot__note">{progress ?? pot.note}</div>
      </div>

      {canPledge && challenge && (
        <div className="panel-card composer">
          <h3>Pledge a dare</h3>
          <div className="pills" role="group" aria-label="Amount in CKB">
            {AMOUNTS.map(a => (
              <button key={a} className={`pill ${a === amount ? 'is-on' : ''}`} onClick={() => { setAmount(a); setDry(null); }}>
                {a}
              </button>
            ))}
            <span className="muted" style={{ alignSelf: 'center', fontSize: 13 }}>CKB</span>
          </div>
          <div className="field">
            <label htmlFor="p-handle">Viewer handle</label>
            <input id="p-handle" value={handle} maxLength={24} onChange={e => setHandle(e.target.value)} placeholder="viewer" autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="p-dare">Dare (goes into the invoice's custom_records TLV)</label>
            <textarea id="p-dare" value={dare} onChange={e => { setDare(e.target.value); setDry(null); }} placeholder="Hit 15 targets, no misses" />
            <div className={`byte-count ${overBytes ? 'is-over' : ''}`}>{bytes} / {TLV_MAX} B</div>
          </div>
          {dry && (
            <div className={`dryrun ${dry.liquidityOk ? '' : 'dryrun--err'}`}>
              <span>Estimated fee <b>{dry.feeCkb} CKB</b> · route <b>{dry.hops} hop{dry.hops === 1 ? '' : 's'}</b></span>
              <span className="muted">Viewer outbound available: <b>{dry.availableCkb} CKB</b>{dry.customRecordsBytes != null ? ` · TLV ${dry.customRecordsBytes} B` : ''}</span>
              <span>{dry.liquidityOk ? 'Outbound liquidity available' : (dry.reason ?? 'Not enough outbound liquidity')}</span>
            </div>
          )}
          {dryErr && <div className="dryrun dryrun--err">{dryErr}</div>}
          {err && <p className="err-line">{err}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            {!dry ? (
              <button className="btn btn--ghost" onClick={doDryRun} disabled={overBytes || !challenge}>
                Preview fee (dry_run)
              </button>
            ) : (
              <button className="btn" onClick={confirm} disabled={busy || overBytes || dry.liquidityOk === false}>
                {busy ? 'Sending…' : `Confirm hold of ${amount} CKB`}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="panel-card feed">
        <h3 style={{ padding: '16px 18px 6px' }}>Pledges &amp; dares</h3>
        {pledges.length === 0 && <div className="empty">No pledges yet.</div>}
        {pledges.map(p => {
          const tok = receiptToken(p.id);
          return (
            <div className="feed__row" key={p.id}>
              <span className="feed__who">{p.handle}</span>
              <span className="feed__amt">{p.amountCkb}</span>
              <span className="feed__dare">{p.dare || '—'}</span>
              <StatusChip status={p.status} />
              {tok && <button className="btn btn--sm btn--ghost" onClick={() => setReceiptFor(p.id)}>Receipt</button>}
            </div>
          );
        })}
      </div>

      {receiptFor && receiptToken(receiptFor) && (
        <ReceiptModal pledgeId={receiptFor} token={receiptToken(receiptFor)!} onClose={() => setReceiptFor(null)} />
      )}
    </>
  );
}
