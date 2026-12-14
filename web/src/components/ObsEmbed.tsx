import { useState } from 'react';
import { overlayUrl } from '../lib/api';

export default function ObsEmbed({ challengeId }: { challengeId: string }) {
  const [copied, setCopied] = useState(false);
  const url = overlayUrl(challengeId);
  const previewUrl = `${url}${url.includes('?') ? '&' : '?'}preview=1`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt('Copy the OBS browser source URL', url);
    }
  }

  return (
    <div className="panel-card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h3 style={{ margin: 0, font: '500 16px/1.2 var(--font-text)' }}>OBS overlay</h3>
      <div className="obs-preview">
        <iframe src={previewUrl} title="Broadcast overlay preview" />
      </div>
      <div className="url-row">
        <input readOnly value={url} onFocus={e => e.target.select()} aria-label="OBS browser source URL" />
        <button className="btn btn--sm" onClick={copy}>{copied ? 'Copied' : 'Copy OBS URL'}</button>
        <a className="btn btn--sm btn--ghost" href={previewUrl} target="_blank" rel="noreferrer">Open standalone</a>
      </div>
    </div>
  );
}
