import BackgroundPicker from './BackgroundPicker';
import type { FillMode } from '../api';
import React, { useEffect, useRef, useState } from 'react';
import { Image, Video } from 'lucide-react';
import { api, waitForJob, MemoryMedia, Job, EngineCapabilities } from '../api';
import { getConnectionRevision } from '../utils/apiTarget';
import { modelLine } from '../utils/engineChoice';
import { jobStatusLine } from '../jobStatus';

interface Props {
  eventId?: string;
  onBrowse?: () => void;
  onCreated: (assetId: string) => void;
  onJobQueued?: (job: Job) => void;
}

export default function MemoryPicker({ eventId, onBrowse, onCreated, onJobQueued }: Props) {
  const [media, setMedia] = useState<MemoryMedia[]>([]);
  const [selected, setSelected] = useState<MemoryMedia[]>([]);
  const [browseType, setBrowseType] = useState<'image' | 'video'>('image');
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'disconnected' | 'unavailable'>('loading');
  const [recheck, setRecheck] = useState(0);
  const [after, setAfter] = useState<string>();
  const [next, setNext] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [engine, setEngine] = useState<EngineCapabilities>();
  const [modelId, setModelId] = useState('');
  const type = eventId ? media[0]?.kind ?? 'image' : browseType;
  const singleSource = selected.length === 1;
  const model = singleSource && engine?.models.find((item) =>
    item.id === (modelId || engine.default_model) && item.available);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState('');
  const [fill, setFill] = useState<FillMode>('off');
  const [busy, setBusy] = useState(false);
  const review = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingMore(Boolean(after));
    setError('');
    if (!after) {
      setState('loading');
      setMedia([]);
      setNext(undefined);
    }
    const load = eventId ? api.selectMemoryPhoto(eventId, controller.signal)
      : api.listMemoryMedia(browseType, controller.signal, after);
    load.then((response) => {
      if (controller.signal.aborted) return;
      if (response.status === 'unavailable') throw new Error();
      if (response.status === 'disconnected') {
        setMedia([]);
        setSelected([]);
        setState('disconnected');
        setAfter(undefined);
        return;
      }
      setMedia((items) => Array.from(new Map([...(after ? items : []), ...response.media]
        .map((entry) => [entry.ref, entry])).values()));
      if (eventId) {
        if (response.media.length !== 1) throw new Error();
        setSelected(response.media);
      }
      setNext(response.next_cursor !== after ? response.next_cursor : undefined);
      setState('ready');
    }).catch(() => {
      if (controller.signal.aborted) return;
      if (after) setError('Could not load older memories. Try again.');
      else setState('unavailable');
    }).finally(() => { if (!controller.signal.aborted) setLoadingMore(false); });
    return () => controller.abort();
  }, [browseType, recheck, after, eventId]);

  useEffect(() => {
    setEngine(undefined);
    setFill('off');
    setModelId('');
    if (!singleSource || state !== 'ready') return;
    const controller = new AbortController();
    api.listEngines(controller.signal).then(({ engines }) => {
      if (!controller.signal.aborted) setEngine(engines.find((entry) => entry.name === `depth-${type}` && entry.available));
    }).catch(() => { /* Older Hubs can still auto-route a photo. */ });
    return () => controller.abort();
  }, [singleSource, state, type]);

  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const filtered = media.filter((item) => {
    const searchable = [item.title, item.place, ...(item.people || [])].join(' ').toLocaleLowerCase();
    const day = item.created_at?.slice(0, 10);
    return terms.every((term) => searchable.includes(term))
      && (!from || (!!day && day >= from)) && (!until || (!!day && day <= until));
  });

  const submit = async () => {
    if (!selected.length || busy) return;
    const connection = getConnectionRevision();
    setError(''); setBusy(true);
    try {
      const created = await api.createJob({
        ...(singleSource && engine?.supports_background_fill && fill !== 'off' ? { backgroundFill: fill } : {}),
        memoryRefs: selected.map((item) => item.ref), intent: 'scene', privateDraft: true,
        ...(singleSource && engine ? { engine: engine.name, model: model && modelId ? model.id : undefined } : {}),
        sourceType: type === 'video' ? 'video' : selected.length > 1 ? 'images' : 'image',
      });
      if (getConnectionRevision() !== connection) return;
      if (onJobQueued) { onJobQueued(created); return; }
      const done = await waitForJob(created.job_id, setJob);
      if (getConnectionRevision() !== connection) return;
      if (done.status === 'error') throw new Error(done.error || 'Could not create from Memory.');
      if (done.asset_id) onCreated(done.asset_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create from Memory.');
    } finally { setBusy(false); }
  };

  return (
    <div className="postcard-memory" data-selection={eventId ? true : undefined}>
      {eventId ? <button className="postcard-link" onClick={onBrowse}>Browse all memories</button> :
      <div className="postcard-row-actions" aria-label="Media type">
        {(['image', 'video'] as const).map((kind) => (
          <button type="button" key={kind} className="postcard-secondary" aria-pressed={type === kind}
            onClick={() => { if (kind !== type) { setBrowseType(kind); setAfter(undefined); setSelected([]); setError(''); } }}>
            {kind === 'image' ? 'Photos' : 'Videos'}
          </button>
        ))}
      </div>}
      {state === 'loading' && <p role="status" className="postcard-muted">Checking Companion Memory…</p>}
      {state === 'disconnected' && <p role="status" className="postcard-muted">Companion Memory is not connected for this library. Connect it on your Hub, then check again.</p>}
      {state === 'unavailable' && <p role="alert" className="postcard-error">{eventId ? 'This memory is unavailable. Check the Memory connection and your account on this Hub.' : 'Could not reach Companion Memory. Check its connection on your Hub and try again.'}</p>}
      {(state === 'disconnected' || state === 'unavailable') && <button className="postcard-secondary" onClick={() => setRecheck((n) => n + 1)}>Check connection</button>}
      {state === 'ready' && <>
        {!eventId && <div className="postcard-memory-filters postcard-form">
          <label>Find by title, place or person<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <label>From date<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label>To date<input type="date" value={until} onChange={(event) => setUntil(event.target.value)} /></label>
        </div>}
        {!filtered.length && <p role="status" className="postcard-muted">{next ? 'No matches in the loaded memories.' : media.length ? 'No items match these filters.' : `No ${type === 'image' ? 'photos' : 'videos'} in this Memory library.`}</p>}
        <div className="postcard-memory-grid">
          {filtered.map((item) => {
            const checked = selected.some((entry) => entry.ref === item.ref);
            return (
              <button type="button" key={item.ref} aria-pressed={checked} className="postcard-card"
                onClick={() => setSelected((previous) => checked ? previous.filter((entry) => entry.ref !== item.ref)
                  : type === 'video' ? [item] : [...previous, item])}>
                {item.thumbnail_url
                  ? <img src={item.thumbnail_url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} />
                  : <span className="postcard-card-placeholder">{type === 'image' ? <Image aria-hidden="true" /> : <Video aria-hidden="true" />}</span>}
                <span className="postcard-card-copy"><strong>{item.title || (item.kind === 'image' ? 'Untitled photo' : 'Untitled video')}</strong>
                  <small>{[item.place, item.created_at?.slice(0, 10)].filter(Boolean).join(' · ')}</small></span>
              </button>
            );
          })}
        </div>
        {next && <button type="button" className="postcard-secondary" disabled={loadingMore}
          onClick={() => { if (after === next) setRecheck((n) => n + 1); else setAfter(next); }}>
          {loadingMore ? 'Loading older memories…' : 'Load older memories'}
        </button>}
        {selected.length > 0 && (next || filtered.length > 4) &&
          <button type="button" className="postcard-primary postcard-review-jump" onClick={() => {
            review.current?.focus({ preventScroll: true });
            review.current?.scrollIntoView?.({ block: 'center' });
          }}>Review selection ({selected.length})</button>}
      </>}
      {selected.length > 0 && <section className="postcard-memory-review" ref={review} tabIndex={-1} aria-label="Review selected media">
        <h3>Review your sources</h3>
        <ul>{selected.map((item) => <li key={item.ref}>{item.title || (item.kind === 'image' ? 'Untitled photo' : 'Untitled video')}
          <button className="postcard-link" onClick={() => setSelected((previous) => previous.filter((entry) => entry.ref !== item.ref))}>Remove</button></li>)}</ul>
        <p className="postcard-muted">{type === 'video' ? 'Creates a still spatial scene from the clip.' : selected.length > 1 ? 'Overlapping photos require a configured photo-set engine on your Hub.' : engine ? 'Creates a private depth scene from this photo.' : 'Your Hub will choose an available photo engine.'}</p>
        {singleSource && engine && engine.models.some((item) => item.available) && (
          <div className="postcard-form">
            <label>Depth model
              <select value={modelId} disabled={busy} onChange={(event) => setModelId(event.target.value)}>
                <option value="">Hub default</option>
                {engine.models.filter((item) => item.available).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            {model && <>
              <p className="postcard-muted">{!modelId && <strong>{model.label} </strong>}{model.description}</p>
              <p className="postcard-muted">{modelLine(engine, model)}</p>
              {model.license_warning && <p>{model.license_warning} {model.license_url &&
                <a href={model.license_url} rel="noopener noreferrer" target="_blank">View terms</a>}</p>}
            </>}
          </div>
        )}
        {singleSource && engine?.supports_background_fill &&
          <BackgroundPicker value={fill} onChange={setFill} disabled={busy} />}
        <button className="postcard-primary" disabled={busy} onClick={submit}>{busy ? 'Submitting…' : 'Create private scene'}</button>
      </section>}
      {job && <p role="status">{jobStatusLine(job)}</p>}
      {error && <p className="postcard-error" role="alert">{error}</p>}
    </div>
  );
}
