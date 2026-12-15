import React, { useEffect, useState } from 'react';
import { Image, Video } from 'lucide-react';
import { api, waitForJob, MemoryMedia, Job } from '../api';
import { getApiTarget } from '../utils/apiTarget';
import { jobStatusLine } from '../jobStatus';

interface Props {
  onCreated: (assetId: string) => void;
  onJobQueued?: (job: Job) => void;
}

export default function MemoryPicker({ onCreated, onJobQueued }: Props) {
  const [media, setMedia] = useState<MemoryMedia[]>([]);
  const [selected, setSelected] = useState<MemoryMedia[]>([]);
  const [type, setType] = useState<'image' | 'video'>('image');
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'disconnected' | 'unavailable'>('loading');
  const [recheck, setRecheck] = useState(0);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setState('loading');
    setMedia([]);
    api.listMemoryMedia(type, controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      setMedia(response.media);
      setState(response.status || 'ready');
    }).catch(() => { if (!controller.signal.aborted) setState('unavailable'); });
    return () => controller.abort();
  }, [type, recheck]);

  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const filtered = media.filter((item) => {
    const searchable = [item.title, item.place, ...(item.people || [])].join(' ').toLocaleLowerCase();
    const day = item.created_at?.slice(0, 10);
    return terms.every((term) => searchable.includes(term))
      && (!from || (!!day && day >= from)) && (!until || (!!day && day <= until));
  });

  const submit = async () => {
    if (!selected.length || busy) return;
    const target = getApiTarget();
    setError(''); setBusy(true);
    try {
      const created = await api.createJob({
        memoryRefs: selected.map((item) => item.ref), intent: 'scene', privateDraft: true,
        sourceType: type === 'video' ? 'video' : selected.length > 1 ? 'images' : 'image',
      });
      if (getApiTarget() !== target) return;
      if (onJobQueued) { onJobQueued(created); return; }
      const done = await waitForJob(created.job_id, setJob);
      if (done.status === 'error') throw new Error(done.error || 'Could not create from Memory.');
      if (done.asset_id) onCreated(done.asset_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create from Memory.');
    } finally { setBusy(false); }
  };

  return (
    <div className="postcard-memory">
      <div className="postcard-row-actions" aria-label="Media type">
        {(['image', 'video'] as const).map((kind) => (
          <button type="button" key={kind} className="postcard-secondary" aria-pressed={type === kind}
            onClick={() => { setType(kind); setSelected([]); setError(''); }}>
            {kind === 'image' ? 'Photos' : 'Videos'}
          </button>
        ))}
      </div>
      {state === 'loading' && <p role="status" className="postcard-muted">Checking Companion Memory…</p>}
      {state === 'disconnected' && <p role="status" className="postcard-muted">Companion Memory is not connected for this library. Connect it on your Hub, then check again.</p>}
      {state === 'unavailable' && <p role="alert" className="postcard-error">Could not reach Companion Memory. Check its connection on your Hub and try again.</p>}
      {(state === 'disconnected' || state === 'unavailable') && <button className="postcard-secondary" onClick={() => setRecheck((n) => n + 1)}>Check connection</button>}
      {state === 'ready' && <>
        <div className="postcard-memory-filters postcard-form">
          <label>Find by title, place or person<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <label>From date<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label>To date<input type="date" value={until} onChange={(event) => setUntil(event.target.value)} /></label>
        </div>
        {(!media.length || !filtered.length) && <p role="status" className="postcard-muted">{media.length ? 'No items match these filters.' : `No ${type === 'image' ? 'photos' : 'videos'} in this Memory library.`}</p>}
        <div className="postcard-memory-grid">
          {filtered.map((item) => {
            const checked = selected.some((entry) => entry.ref === item.ref);
            return (
              <button type="button" key={item.ref} aria-pressed={checked} className="postcard-card"
                onClick={() => setSelected((previous) => checked ? previous.filter((entry) => entry.ref !== item.ref)
                  : type === 'video' ? [item] : [...previous, item])}>
                {item.thumbnail_url
                  ? <img src={item.thumbnail_url} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
                  : <span className="postcard-card-placeholder">{type === 'image' ? <Image aria-hidden="true" /> : <Video aria-hidden="true" />}</span>}
                <span className="postcard-card-copy"><strong>{item.title || (item.kind === 'image' ? 'Untitled photo' : 'Untitled video')}</strong>
                  <small>{[item.place, item.created_at?.slice(0, 10)].filter(Boolean).join(' · ')}</small></span>
              </button>
            );
          })}
        </div>
      </>}
      {selected.length > 0 && <section className="postcard-memory-review" aria-label="Review selected media">
        <h3>Review your sources</h3>
        <ul>{selected.map((item) => <li key={item.ref}>{item.title || (item.kind === 'image' ? 'Untitled photo' : 'Untitled video')}
          <button className="postcard-link" onClick={() => setSelected((previous) => previous.filter((entry) => entry.ref !== item.ref))}>Remove</button></li>)}</ul>
        <p className="postcard-muted">{type === 'video' ? 'Creates a still spatial scene from the clip.' : selected.length > 1 ? 'Overlapping photos require a configured photo-set engine on your Hub.' : 'Creates a private depth scene from this photo.'}</p>
        <button className="postcard-primary" disabled={busy} onClick={submit}>{busy ? 'Submitting…' : 'Create private scene'}</button>
      </section>}
      {job && <p role="status">{jobStatusLine(job)}</p>}
      {error && <p className="postcard-error" role="alert">{error}</p>}
    </div>
  );
}
