import React, { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Asset, Postcard, PostcardShare, api } from '../api';
import PostcardDialog from './PostcardDialog';
import { nativeShell } from '../utils/nativeShell';
import { classifyHost } from '../utils/apiTarget';

export function EditPostcard({ initial, hasView, onSave, onClose }: {
  initial: Postcard;
  hasView: boolean;
  onSave: (postcard: Postcard, useView: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [story, setStory] = useState(initial.story);
  const [opening, setOpening] = useState(hasView);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <PostcardDialog title="Save postcard" onClose={onClose}>
      <form className="postcard-form" onSubmit={async (event) => {
        event.preventDefault();
        if (!title.trim() || busy) return;
        setBusy(true);
        setError('');
        try {
          await onSave({ ...initial, title: title.trim(), story: story.trim() }, opening);
          onClose();
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : 'Could not save the postcard.');
        } finally {
          setBusy(false);
        }
      }}>
        <label>Title<input autoFocus required maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Story <span className="postcard-muted">(optional)</span><textarea rows={3} maxLength={1200} value={story} onChange={(event) => setStory(event.target.value)} /></label>
        {hasView && <label className="postcard-check"><input type="checkbox" checked={opening} onChange={(event) => setOpening(event.target.checked)} /> Use this angle as the opening view</label>}
        <p className="postcard-muted">Saved to your Hub library. Use Share when you want to send it.</p>
        {error && <p role="alert" className="postcard-error">{error}</p>}
        <button type="submit" className="postcard-primary" disabled={busy || !title.trim()}>{busy ? 'Saving…' : 'Save postcard'}</button>
      </form>
    </PostcardDialog>
  );
}

export function SharePostcard({ asset, title, cover, demoUrl, arHandoff, onClose }: {
  asset?: Asset;
  title: string;
  cover?: string;
  demoUrl?: string;
  arHandoff?: boolean;
  onClose: () => void;
}) {
  const [days, setDays] = useState(7);
  const [links, setLinks] = useState<PostcardShare[]>([]);
  const [active, setActive] = useState<PostcardShare | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingLinks, setLoadingLinks] = useState(Boolean(asset));

  useEffect(() => {
    if (!asset) return;
    const controller = new AbortController();
    setLoadingLinks(true);
    api.listShares(asset.asset_id, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setLinks(response.shares);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Could not fetch existing links.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingLinks(false);
      });
    return () => controller.abort();
  }, [asset]);

  const sourceLink = active?.url || demoUrl;
  const sendLink = sourceLink ? new URL(sourceLink) : null;
  if (arHandoff) sendLink?.searchParams.set('mode', 'ar');
  const link = sendLink?.href || '';
  let reach = '';
  let portable = false;
  if (link) {
    const viewer = new URL(link);
    const hub = new URLSearchParams(viewer.hash.slice(1)).get('hub');
    const address = hub ? new URL(hub) : viewer;
    portable = address.protocol === 'https:' && viewer.protocol === 'https:' &&
      classifyHost(address.hostname) !== 'loopback' && classifyHost(viewer.hostname) !== 'loopback';
    if (!/^https?:$/.test(address.protocol) || classifyHost(address.hostname) === 'loopback') {
      reach = 'This address only opens on this device. Set a reachable public or Private VPN address on the Hub.';
    } else if (classifyHost(address.hostname) === 'private' || address.hostname.endsWith('.ts.net')) {
      reach = 'Recipients need access to the same network or Private VPN.';
    }
  }

  return (
    <PostcardDialog title={arHandoff ? 'Send AR to a phone' : 'Share postcard'} onClose={onClose}>
      <div className="postcard-form">
        {cover && <img className="postcard-share-cover" src={cover} alt="" />}
        <p className="postcard-share-title">{title}</p>
        {asset?.background_fill?.status === 'generated' &&
          <p className="postcard-muted">This scene includes an AI-generated background.</p>}
        {asset && (
          <>
            <p className="postcard-muted">{arHandoff && 'Open the link on a compatible phone, then tap Place in your room. '}Anyone with the link can view this postcard until it expires or you revoke it.</p>
            <label>Link expires in
              <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
                <option value={1}>1 day</option><option value={7}>7 days</option><option value={30}>30 days</option>
              </select>
            </label>
            <button className="postcard-primary" disabled={busy || loadingLinks} onClick={async () => {
              setBusy(true); setError(''); setNote('');
              try {
                const next = await api.createShare(asset.asset_id, days);
                setActive(next);
                setLinks((previous) => [next, ...previous]);
              } catch (reason) {
                setError(reason instanceof Error ? reason.message : 'Could not create a link.');
              } finally { setBusy(false); }
            }}>{busy ? 'Creating…' : 'Create share link'}</button>
          </>
        )}
        {!asset && !demoUrl && <p className="postcard-muted">{nativeShell() ? 'Save this scene to a reachable Hub to send it from the app.' : 'Save the scene to your library before sharing it.'}</p>}
        {link && <div className="postcard-share-link">
          {active && <p className="postcard-muted">Guest access ends <time dateTime={active.expires_at}>{new Date(active.expires_at).toLocaleString()}</time>. Your original Memory stays private. Guests can keep a copy of the scene.</p>}
          <label>Postcard link<input readOnly value={link} onFocus={(event) => event.target.select()} /></label>
          {reach && <p className="postcard-error">{reach}</p>}
          {portable && <details className="postcard-code">
            <summary>Show QR code</summary>
            <p className="postcard-muted">Anyone who scans this code gets the same access as the link.</p>
            <QRCodeSVG value={link} title="Scan to open this postcard" size={208} marginSize={4} />
          </details>}
          <div className="postcard-row-actions">
            {portable && <a className="postcard-secondary" href={link} target="_blank" rel="noreferrer">Preview as guest</a>}
            <button className="postcard-secondary" onClick={async () => {
              try { await navigator.clipboard.writeText(link); setNote('Link copied.'); }
              catch { setNote('Select the link to copy it manually.'); }
            }}>Copy link</button>
            {typeof navigator.share === 'function' && <button className="postcard-secondary" onClick={async () => {
              try { await navigator.share({ title, url: link }); }
              catch (reason) {
                if (!(reason instanceof DOMException && reason.name === 'AbortError')) setNote('Use Copy link to share.');
              }
            }}>{arHandoff ? 'Send to a phone' : 'Share link'}</button>}
          </div>
        </div>}
        {asset && links.length > 0 && (
          <details>
            <summary>Manage links</summary>
            <ul className="postcard-share-grants">
              {links.map((grant) => (
                <li key={grant.share_id}>
                  <span>{new Date(grant.expires_at).getTime() <= Date.now() ? 'Expired' : 'Expires'} {new Date(grant.expires_at).toLocaleDateString()}</span>
                  <button className="postcard-link" aria-label={`Revoke link expiring ${new Date(grant.expires_at).toLocaleString()}`}
                    disabled={busy} onClick={async () => {
                      setBusy(true); setError('');
                      try {
                        await api.revokeShare(asset.asset_id, grant.share_id);
                        setLinks((previous) => previous.filter((item) => item.share_id !== grant.share_id));
                        setActive((previous) => previous?.share_id === grant.share_id ? null : previous);
                        setNote('Link revoked.');
                      } catch { setError('Could not revoke the link.'); }
                      finally { setBusy(false); }
                    }}>Revoke</button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <p role="status" className="postcard-muted">{note}</p>
        {error && <p role="alert" className="postcard-error">{error}</p>}
      </div>
    </PostcardDialog>
  );
}
