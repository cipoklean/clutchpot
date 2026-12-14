import { useEffect, useState } from 'react';
import { api, type PledgeReceipt } from '../lib/api';
import { StatusChip } from './StatusChip';

function hexToBytes(hex: string): Uint8Array {
  const h = hex.replace(/^0x/, '');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function bytesToHex(b: Uint8Array): string {
  return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
}

function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn btn--sm btn--ghost"
      onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }).catch(() => {}); }}
    >{done ? 'Copied' : 'Copy'}</button>
  );
}

export default function ReceiptModal({ pledgeId, token, onClose, refreshKey }: { pledgeId: string; token: string; onClose: () => void; refreshKey?: string }) {
  const [r, setR] = useState<PledgeReceipt | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);

  useEffect(() => {
    api.receipt(pledgeId, token).then(setR).catch(e => setErr(String(e?.message ?? e)));
  }, [pledgeId, token, refreshKey]);

  // Browser WebCrypto proof: SHA-256(preimage) === payment_hash
  useEffect(() => {
    setVerified(null);
    if (!r || r.status !== 'paid' || !r.paymentPreimage || !r.paymentHash) return;
    let dead = false;
    crypto.subtle.digest('SHA-256', hexToBytes(r.paymentPreimage) as BufferSource)
      .then(digest => {
        if (dead) return;
        const hex = bytesToHex(new Uint8Array(digest));
        setVerified(hex === r.paymentHash!.replace(/^0x/, '').toLowerCase());
      })
      .catch(() => { if (!dead) setVerified(null); });
    return () => { dead = true; };
  }, [r]);

  return (
    <div className="receipt-back" onClick={onClose} role="dialog" aria-modal="true" aria-label="Pledge receipt">
      <div className="receipt" onClick={e => e.stopPropagation()}>
        <h2>Pledge receipt</h2>
        {err && <p className="err-line">{err}</p>}
        {!r && !err && <p className="muted">Loading receipt…</p>}
        {r && (
          <>
            <dl className="receipt__grid">
              <dt>Amount</dt><dd>{r.amountCkb} CKB</dd>
              <dt>Network fee</dt><dd>{r.feeCkb != null ? `${r.feeCkb} CKB` : '—'}</dd>
              <dt>Status</dt><dd><StatusChip status={r.status} /></dd>
              <dt>Invoice</dt><dd>{r.invoiceStatus ?? '—'}</dd>
              <dt>Payment</dt><dd>{r.paymentStatus ?? '—'}</dd>
              <dt>Challenge</dt><dd>{r.challengeId}</dd>
              {r.paymentHash && <><dt>payment_hash</dt><dd className="receipt__copyrow"><span className="receipt__val">{r.paymentHash}</span><CopyBtn text={r.paymentHash} /></dd></>}
              {r.invoice && <><dt>Invoice string</dt><dd className="receipt__copyrow"><span className="receipt__val">{r.invoice}</span><CopyBtn text={r.invoice} /></dd></>}
              {r.tlvHex && <><dt>custom_records</dt><dd>{r.tlvHex}</dd></>}
              {r.settlementMs != null && <><dt>{
                r.status === 'paid' ? 'Settled in'
                : r.status === 'released' ? 'Released in'
                : 'Hold confirmed in'
              }</dt><dd>{r.settlementMs} ms</dd></>}
            </dl>
            {r.status === 'paid' && r.paymentPreimage ? (
              <div className="preimage-note preimage-note--ok">
                Cryptographic proof — the payment_preimage revealed on settlement:
                <div className="preimage">{r.paymentPreimage}</div>
                {verified !== null && (
                  <div className={`preimage-verify ${verified ? 'preimage-verify--ok' : 'preimage-verify--fail'}`}>
                    {verified
                      ? 'Browser WebCrypto SHA-256(preimage) === payment_hash ✓'
                      : 'SHA-256(preimage) does not match payment_hash'}
                  </div>
                )}
              </div>
            ) : (
              <div className="preimage-note">
                The payment_preimage stays withheld while this invoice is {r.status}. It is only revealed when the invoice is paid.
              </div>
            )}
          </>
        )}
        <div style={{ marginTop: 18, display: 'flex', justifyContent: 'flex-end' }}>
          <button className="btn btn--ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
