import type { PledgeStatus } from '../lib/api';

const LABEL: Record<string, string> = {
  // pledge + shared
  checking: 'Checking', inflight: 'Inflight', held: 'Held', settling: 'Settling',
  paid: 'Paid', releasing: 'Releasing', released: 'Released', failed: 'Failed',
  reconciling: 'Reconciling',
  // challenge statuses
  draft: 'Draft', open: 'Open', countdown: 'Countdown', live: 'Live',
  verifying: 'Verifying', won: 'Settled', cancelled: 'Released',
};

const CLASS: Record<string, string> = {
  won: 'chip--paid', cancelled: 'chip--released',
};

export function StatusChip({ status }: { status: PledgeStatus | string }) {
  const s = String(status || 'open').toLowerCase();
  return <span className={`chip ${CLASS[s] ?? `chip--${s}`}`}>{LABEL[s] ?? s}</span>;
}
