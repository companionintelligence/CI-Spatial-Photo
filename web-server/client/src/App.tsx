import React, { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft, ArrowRight, Bookmark, Box, CircleCheck, Clock3, Compass, Download, GalleryHorizontalEnd, Glasses,
  Globe, Image, Info, Plus, RotateCcw, Server, Share2, Smartphone, X,
} from 'lucide-react';
import TopBar from './components/TopBar';
import CreatePanel from './components/CreatePanel';
import MemoryPicker from './components/MemoryPicker';
import PostcardActivity from './components/PostcardActivity';
import PostcardExplore from './components/PostcardExplore';
import PostcardDialog from './components/PostcardDialog';
import { EditPostcard, SharePostcard } from './components/PostcardActions';
import { ServerPanel, ServerSetup } from './components/ServerPicker';
import { useHeadTracking } from './hooks/useHeadTracking';
import { Asset, Intent, Job, Postcard, PostcardAccess, api, fetchAssetAsFile, sceneViewerAsset } from './api';
import { getApiTarget, getConnectionRevision, probeServer, SAME_ORIGIN, setApiTarget, subscribeApiTarget } from './utils/apiTarget';
import { detectXrCapabilities, isIOSLike, XrSessionHandle } from './utils/webxrSession';
import {
  DEFAULT_VIEW, DEMOS, DemoScene, SceneControls, humanTitle, incomingPhoto, isFrontFacingPhoto, postcardFor, readDestination, savedMemoryLink, sceneFormat, sceneLabel,
} from './postcards';

const SplatViewer = lazy(() => import('./components/SplatViewer'));
const MeshViewer = lazy(() => import('./components/MeshViewer'));
const PanoramaViewer = lazy(() => import('./components/PanoramaViewer'));

type Section = 'explore' | 'create' | 'memory' | 'activity';
type Scene =
  | { type: 'demo'; demo: DemoScene }
  | { type: 'local'; file: File }
  | { type: 'asset'; id: string; grant?: PostcardAccess; ar?: boolean };

function currentRoute(): Scene | null {
  const route = readDestination();
  if (route.assetId) return { type: 'asset', id: route.assetId, grant: route.grant, ar: route.ar };
  return route.demo ? { type: 'demo', demo: route.demo } : null;
}

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

const sections = [
  { id: 'explore', label: 'Explore', icon: Compass },
  { id: 'create', label: 'Create', icon: Plus },
  { id: 'memory', label: 'From Memory', icon: GalleryHorizontalEnd },
  { id: 'activity', label: 'Activity', icon: Clock3 },
] as const;

function App() {
  const [eventId, setEventId] = useState(incomingPhoto);
  const [section, setSection] = useState<Section>(eventId ? 'memory' : 'explore');
  const [scene, setScene] = useState<Scene | null>(currentRoute);
  const [item, setItem] = useState<Asset | null>(null);
  const [fileEntry, setFileEntry] = useState<{ key: string; file: File; url?: string } | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [galleryError, setGalleryError] = useState('');
  const [sceneError, setSceneError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [reopen, setReopen] = useState(0);
  const [draftJob, setDraftJob] = useState<{ connection: number; job: Job }>();
  const [intent, setIntent] = useState<Intent>('scene');
  const [dialog, setDialog] = useState<'connect' | 'save' | 'share' | 'ar' | 'details' | null>(null);
  const [controlsHidden, setControlsHidden] = useState(false);
  const [pendingAction, setPendingAction] = useState<'create' | 'memory' | 'activity' | 'save' | null>(null);
  const [focusCreate, setFocusCreate] = useState(false);
  const createForm = useRef<HTMLDivElement>(null);
  const [tracking, setTracking] = useState(false);
  const [panoramaReady, setPanoramaReady] = useState(false);
  const [depthHeadsetAvailable, setDepthHeadsetAvailable] = useState(false);
  const [depthReady, setDepthReady] = useState(false);
  const [inRoom, setInRoom] = useState(false);
  const roomChanged = useCallback((active: boolean) => {
    setInRoom(active);
    if (active) setTracking(false);
  }, []);
  const [headsetSupported, setHeadsetSupported] = useState(false);
  const [startingHeadset, setStartingHeadset] = useState(false);
  const [headset, setHeadset] = useState<XrSessionHandle | null>(null);
  const [headsetError, setHeadsetError] = useState('');
  const [meshMode, setMeshMode] = useState(false);
  const [notice, setNotice] = useState('');
  const initialPageTitle = useRef(document.title);
  const panoramaInput = useRef<HTMLInputElement>(null);
  const controls = useRef<SceneControls | null>(null);
  const headsetLaunchHandled = useRef(false);
  const homeTrigger = useRef<HTMLElement | null>(null);
  const homeScroll = useRef(0);
  const homeHeading = useRef<HTMLHeadingElement>(null);
  const sceneHeading = useRef<HTMLHeadingElement>(null);
  const browserInScene = useRef(false);

  const server = useSyncExternalStore(subscribeApiTarget, getApiTarget, getApiTarget);
  const connection = useSyncExternalStore(subscribeApiTarget, getConnectionRevision, getConnectionRevision);
  // A link was addressed to this install. A previous session may point to another Hub.
  const fromMemory = Boolean(eventId) || window.location.hash === '#from-memory';
  const wrongHub = fromMemory && server !== null && server !== SAME_ORIGIN && server !== window.location.origin;
  const connected = server !== null && !wrongHub;
  const initialConnection = useRef(connection);
  const asset = scene?.type === 'asset' && item?.asset_id === scene.id ? item : null;
  const grant = scene?.type === 'asset' ? scene.grant : undefined;
  const assetId = scene?.type === 'asset' ? scene.id : undefined;
  const returnUrl = !grant && connected && savedMemoryLink(asset?.memory_url);
  const requestedAr = scene?.type === 'asset' && scene.ar;
  const isPanorama = scene?.type === 'demo' || scene?.type === 'local' || asset?.kind === 'panorama';
  const canMesh = Boolean(asset?.formats.glb);
  const isMesh = Boolean(asset && (asset.kind === 'mesh' || (canMesh && (meshMode || (requestedAr && !isPanorama)))));
  const format = asset ? isMesh ? (asset.formats.glb ? 'glb' : 'gltf') : sceneFormat(asset) : undefined;
  const demo = scene?.type === 'demo' ? scene.demo : undefined;
  const fileKey = demo ? demo.id : assetId && format ? `${assetId}:${format}:${grant?.hub || ''}:${grant?.key || ''}` : '';
  const activeFile = scene?.type === 'local' ? scene.file : fileEntry?.key === fileKey ? fileEntry.file : null;
  const activeUrl = fileEntry?.key === fileKey ? fileEntry.url : undefined;
  const allowTracking = Boolean(!sceneError && !inRoom && !startingHeadset && !headset &&
    (isPanorama ? panoramaReady : activeFile && depthReady && !isMesh));
  const canEnterHeadset = isPanorama ? panoramaReady && headsetSupported : !isMesh && depthHeadsetAvailable;
  const head = useHeadTracking(tracking && allowTracking);
  const camera = useSyncExternalStore(head.headTracking.subscribe, head.headTracking.getSnapshot);
  const viewerKey = scene?.type === 'local' ? scene.file.name : fileKey;
  const needsHub = scene?.type === 'asset' && !grant && !connected;
  const pendingTitle = needsHub ? 'Hub connection needed' : sceneError ? 'Scene unavailable' : 'Opening scene';
  const title = asset ? postcardFor(asset).title : demo?.title ||
    (scene?.type === 'local' ? humanTitle(scene.file.name) : pendingTitle);
  const story = asset?.postcard?.story || demo?.story || '';
  const cover = demo?.cover;
  const sameWebOrigin = /^https?:$/.test(window.location.protocol);

  // Dialog cleanup restores its trigger. Move focus after that cleanup and the
  // form mount, even if a browser frame ran before React committed the change.
  useEffect(() => {
    if (!focusCreate) return;
    setFocusCreate(false);
    createForm.current?.focus({ preventScroll: true });
    createForm.current?.scrollIntoView({ block: 'nearest' });
  }, [focusCreate]);

  useEffect(() => {
    if (!isPanorama) return;
    let cancelled = false;
    void detectXrCapabilities().then(({ vr }) => {
      if (!cancelled) setHeadsetSupported(vr.supported);
    });
    return () => { cancelled = true; };
  }, [isPanorama]);

  useEffect(() => {
    // A sign-out or expiry must not silently switch a private scene to a different Hub.
    if ((!assetId && !eventId) || grant || server !== null || connection !== initialConnection.current ||
      !/^https?:$/.test(window.location.protocol)) return;
    const attempt = new AbortController();
    void probeServer(SAME_ORIGIN, { signal: attempt.signal }).then((result) => {
      // Health is public even when a fresh tab still needs device approval.
      // Preserve the incoming scene or Memory link until this browser has access.
      if (!attempt.signal.aborted && result.ok && result.engineCount !== undefined && getApiTarget() === null &&
        getConnectionRevision() === connection) setApiTarget(SAME_ORIGIN);
    });
    return () => attempt.abort();
  }, [assetId, eventId, server, connection, grant]);

  useEffect(() => {
    if (!connected || grant) {
      setAssets([]);
      setGalleryError('');
      return;
    }
    const attempt = new AbortController();
    setAssets([]);
    setGalleryError('');
    api.listAssets(attempt.signal).then(({ assets: result }) => {
      if (!attempt.signal.aborted) setAssets(result);
    }).catch((reason) => {
      if (!attempt.signal.aborted) setGalleryError(errorText(reason, 'Could not load your Hub library.'));
    });
    return () => attempt.abort();
  }, [connected, grant, server, connection, refresh]);

  useEffect(() => {
    if (!connected) {
      setDraftJob(undefined);
      if (assetId && !grant) setTracking(false);
      setDialog((open) => open === 'save' || open === 'ar' || (open === 'share' && assetId) ? null : open);
    }
  }, [connected, assetId, grant]);

  useEffect(() => {
    setItem(null);
    setSceneError('');
    if (!assetId || (!grant && !connected)) return;
    const attempt = new AbortController();
    api.getAsset(assetId, grant, attempt.signal).then((result) => {
      if (!attempt.signal.aborted) {
        setItem(result);
        if (!grant && !requestedAr && result.formats.glb && isIOSLike()) setMeshMode(true);
      }
    }).catch((reason) => {
      if (!attempt.signal.aborted) {
        setSceneError(grant && reason instanceof TypeError
          ? 'Could not reach the Hub that hosts this postcard. Ask the sender to check its share address.'
          : errorText(reason, 'Could not open the scene.'));
      }
    });
    return () => attempt.abort();
  }, [assetId, connected, grant, requestedAr, server, connection, reopen]);

  // Hub retries refresh the asset above. Only bundled demos need to restart
  // the file request directly, or we'd download once with stale metadata too.
  const demoRetry = demo ? reopen : 0;
  useEffect(() => {
    setFileEntry(null);
    setPanoramaReady(false);
    if (!fileKey || (!demo && (!asset || !format))) return;
    const attempt = new AbortController();
    let url: string | undefined;
    const pending = demo
      ? fetch(demo.source, { signal: attempt.signal }).then(async (response) => {
        if (!response.ok) throw new Error('Could not open the bundled scene.');
        return new File([await response.blob()], `${demo.id}.jpg`, { type: 'image/jpeg' });
      })
      : fetchAssetAsFile(asset!, format!, attempt.signal, grant);
    pending.then((file) => {
      if (attempt.signal.aborted) return;
      if (isMesh) url = URL.createObjectURL(file);
      setFileEntry({ key: fileKey, file, url });
    }).catch((reason) => {
      if (!attempt.signal.aborted) setSceneError(errorText(reason, 'Could not load the scene.'));
    });
    return () => {
      attempt.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [asset, demo, fileKey, format, grant, isMesh, demoRetry]);

  const resetSceneControls = useCallback(() => {
    setTracking(false);
    setControlsHidden(false);
    setPanoramaReady(false);
    setDepthReady(false);
    setInRoom(false);
    setMeshMode(false);
    setStartingHeadset(false);
    setHeadset(null);
    setHeadsetError('');
    setNotice('');
    setDialog(null);
  }, []);

  const openHeadset = useCallback(async () => {
    const sceneControls = controls.current;
    if (!canEnterHeadset || !sceneControls?.enterHeadset) return;
    headsetLaunchHandled.current = true;
    setTracking(false);
    setStartingHeadset(true);
    setHeadsetError('');
    try {
      const session = await sceneControls.enterHeadset();
      if (controls.current !== sceneControls || !session.active) return;
      setHeadset(session);
      session.onEnd(() => setHeadset((active) => active === session ? null : active));
    } catch (reason) {
      if (controls.current === sceneControls) {
        setHeadsetError(errorText(reason, 'Could not start headset view.'));
      }
    } finally {
      if (controls.current === sceneControls) setStartingHeadset(false);
    }
  }, [canEnterHeadset]);

  useEffect(() => {
    if (!demo || !panoramaReady || !headsetSupported || sceneError || headsetLaunchHandled.current) return;
    const launch = new URLSearchParams(window.location.search).get('launch');
    // Horizon treats tapping the installed app icon as WebXR activation. Browser visits still use the button.
    if (launch === 'headset' && 'getDigitalGoodsService' in window && typeof window.getDigitalGoodsService === 'function') {
      void openHeadset();
    }
  }, [demo, headsetSupported, openHeadset, panoramaReady, sceneError]);

  const restoreExplore = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: homeScroll.current, behavior: 'instant' });
      (homeTrigger.current?.isConnected ? homeTrigger.current : homeHeading.current)?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    const restoreRoute = () => {
      resetSceneControls();
      const next = currentRoute();
      setScene(next);
      if (!next) {
        browserInScene.current = false;
        restoreExplore();
      }
    };
    window.addEventListener('popstate', restoreRoute);
    return () => window.removeEventListener('popstate', restoreRoute);
  }, [resetSceneControls, restoreExplore]);

  useEffect(() => {
    if (scene) document.title = `${title} — Photo Time Machine`;
    else document.title = initialPageTitle.current;
  }, [scene, title]);

  useEffect(() => {
    if (scene && (!assetId || asset)) sceneHeading.current?.focus();
  }, [asset, assetId, scene]);

  useEffect(() => {
    if (panoramaReady && document.activeElement === sceneHeading.current) {
      // Let arrow keys work immediately, without taking focus back from a menu or dialog.
      controls.current?.focus?.();
    }
  }, [panoramaReady]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [section]);

  const pickPanorama = () => panoramaInput.current?.click();

  const openScene = (next: Scene) => {
    if (!scene) {
      const trigger = document.activeElement;
      homeTrigger.current = trigger instanceof HTMLElement ? trigger : null;
      homeScroll.current = window.scrollY;
    }
    setSceneError('');
    resetSceneControls();
    setScene(next);
    // A local photo has no shareable URL. Never leave the previous scene's link in the bar.
    const path = next.type === 'local' ? '/' : next.type === 'demo' ? `/?scene=${next.demo.id}` : `/view/${next.id}`;
    const fragment = new URLSearchParams();
    if (next.type === 'asset' && next.grant) {
      fragment.set('share', next.grant.key);
      if (next.grant.hub !== undefined) fragment.set('hub', next.grant.hub);
    }
    const url = next.type === 'asset'
      ? path + (next.ar ? '?mode=ar' : '') + (next.grant ? `#${fragment}` : '') : path;
    if (!scene) {
      window.history.pushState({}, '', url);
      browserInScene.current = true;
    } else {
      window.history.replaceState({}, '', url);
    }
  };

  const closeScene = () => {
    resetSceneControls();
    setSceneError('');
    setScene(null);
    if (browserInScene.current) {
      browserInScene.current = false;
      window.history.back();
    } else {
      window.history.replaceState({}, '', '/');
      restoreExplore();
    }
  };

  const clearIncoming = () => {
    setEventId(undefined);
    window.history.replaceState({}, '', '/');
  };

  const choose = (next: Section) => {
    if (next !== 'explore' && next !== 'create' && !connected) {
      setPendingAction(next); setDialog('connect'); return;
    }
    if (eventId && next !== 'memory') clearIncoming();
    setSection(next);
  };

  const beginCreate = (mode: Intent) => {
    setIntent(mode);
    if (!connected) { setPendingAction('create'); setDialog('connect'); return; }
    setSection('create');
    setFocusCreate(true);
  };

  const onConnected = () => {
    setRefresh((value) => value + 1);
    if (assetId && !grant) setReopen((value) => value + 1);
    if (pendingAction === 'save') setDialog('save');
    else {
      setDialog(null);
      if (pendingAction) setSection(pendingAction);
      if (pendingAction === 'create') setFocusCreate(true);
    }
    setPendingAction(null);
  };

  const onQueued = (job: Job) => {
    if (connection !== getConnectionRevision()) return;
    if (eventId) clearIncoming();
    setDraftJob({ connection, job });
    setSection('activity');
  };

  const openCreated = (id: string) => {
    setRefresh((value) => value + 1);
    openScene({ type: 'asset', id });
  };

  const nextScene = () => {
    if (demo) {
      const index = DEMOS.findIndex((entry) => entry.id === demo.id);
      openScene({ type: 'demo', demo: DEMOS[(index + 1) % DEMOS.length] });
      return;
    }
    const index = assets.findIndex((entry) => entry.asset_id === assetId);
    const next = grant ? undefined : assets[index + 1];
    openScene(next ? { type: 'asset', id: next.asset_id } : { type: 'demo', demo: DEMOS[0] });
  };

  const beginSave = () => {
    setTracking(false);
    if (!connected) { setPendingAction('save'); setDialog('connect'); return; }
    setDialog('save');
  };

  const save = async (card: Postcard, withView: boolean) => {
    const checkSession = () => {
      if (connection !== getConnectionRevision()) throw new Error('Your Hub session changed. Open the scene again.');
    };
    const view = withView ? controls.current?.readView() : undefined;
    const postcard = { ...card, opening: view || card.opening };
    if (asset && !grant) {
      if (!withView && !asset.postcard) {
        // Keep the viewer's own default until a creator actually chooses a viewpoint.
        postcard.opening = controls.current?.readView() || postcard.opening;
      }
      const snapshot = withView ? await controls.current?.cover?.() : undefined;
      checkSession();
      const saved = await (snapshot ? api.savePostcardCover(asset.asset_id, postcard, snapshot)
        : api.savePostcard(asset.asset_id, postcard));
      checkSession();
      setItem(saved);
    } else {
      if (!activeFile || !controls.current?.cover) throw new Error('Let the panorama finish opening first.');
      const snapshot = await controls.current.cover();
      checkSession();
      const saved = await api.savePanorama(activeFile, snapshot, postcard);
      checkSession();
      openScene({ type: 'asset', id: saved.asset_id });
    }
    setRefresh((value) => value + 1);
    setNotice('Postcard saved to your Hub.');
  };

  const placementLabel = isIOSLike() || /Android/.test(navigator.userAgent) ? 'Place in your room' : 'Send AR to phone';
  const shareTitle = grant && requestedAr ? 'Place in your room' : title;
  const showArAction = canMesh && !isPanorama && (!isMesh || (!grant && placementLabel === 'Send AR to phone'));
  const savedCard = asset?.postcard;
  const demoUrl = demo && sameWebOrigin ? new URL(`/?scene=${demo.id}`, window.location.origin).href : undefined;
  const canUseView = !isPanorama || panoramaReady;
  const backLabel = sections.find(({ id }) => id === section)?.label ?? 'Explore';
  const sceneType = asset ? sceneLabel(asset) : isPanorama ? '360° photo' : 'Scene';
  const headActive = tracking && allowTracking && camera.status === 'tracking';
  const hint = headActive
    ? isPanorama ? 'Lean or drag to look around' : 'Lean to change the view'
    : isPanorama ? 'Drag to look around' : asset?.depth_camera && !isMesh ? 'Drag to lean' : 'Drag to rotate';

  return (
    <div className={`postcard-shell ${scene ? 'viewer-viewport postcard-immersive' : ''}`}
      data-controls-hidden={controlsHidden || undefined}>
      <input ref={panoramaInput} type="file" hidden aria-label="360° photo file"
        accept={isIOSLike() ? undefined : '.exr,.hdr,image/jpeg,image/png,image/webp'}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) openScene({ type: 'local', file });
        }} />

      <div hidden={Boolean(scene)}>
        <header className="postcard-site-header">
          <button className="postcard-brand" onClick={() => choose('explore')}>
            <span aria-hidden="true" className="postcard-brand-mark"><Compass size={21} /></span>
            Photo Time Machine
          </button>
          <nav aria-label="Main sections" className="postcard-nav">
            {sections.map(({ id, label, icon: Icon }) => (
              <button key={id} aria-current={section === id ? 'page' : undefined} onClick={() => choose(id)}>
                <Icon size={17} aria-hidden="true" /><span>{label}</span>
              </button>
            ))}
          </nav>
          <button className="postcard-hub-button" aria-haspopup="dialog" onClick={() => setDialog('connect')}>
            {connected ? <CircleCheck size={16} aria-hidden="true" /> : <Server size={16} aria-hidden="true" />}
            {connected ? 'Hub connected' : 'Connect Hub'}
          </button>
        </header>
        <main id="postcard-home">
          <h1 className="sr-only" ref={homeHeading} tabIndex={-1}>Photo Time Machine</h1>
          {section === 'explore' ? <PostcardExplore assets={assets} connected={connected} error={galleryError}
            onDemo={(entry) => openScene({ type: 'demo', demo: entry })}
            onAsset={(entry) => openScene({ type: 'asset', id: entry.asset_id })}
            onConnect={() => setDialog('connect')} onCreate={() => choose('create')} onMemory={() => choose('memory')}
            onOpenPanorama={pickPanorama}
            onRetry={() => setRefresh((value) => value + 1)} /> : (
            <section className="postcard-workspace">
              {section === 'create' && <>
                <h2>Make a scene</h2>
                <div className="postcard-create-options">
                  <button aria-pressed={connected ? intent === 'scene' : undefined} onClick={() => beginCreate('scene')}>
                    <Image aria-hidden="true" /><strong>Make a depth photo</strong>
                    <span>{connected ? 'Use your Hub to add depth to a photo or clip.'
                      : typeof navigator.clipboard?.read === 'function'
                        ? 'Connect your Hub to upload a photo or clip, or paste a frame from Scan.'
                        : 'Connect your Hub to choose a photo, clip or saved Scan frame.'}</span>
                  </button>
                  <button onClick={pickPanorama}>
                    <Globe aria-hidden="true" /><strong>Open a 360° photo</strong>
                    <span>View a 2:1 panorama on this device. No Hub needed.</span>
                  </button>
                  <button aria-pressed={connected ? intent === 'object' : undefined} onClick={() => beginCreate('object')}>
                    <Box aria-hidden="true" /><strong>Make an AR object</strong>
                    <span>Use your Hub to build an object you can place in your room.</span>
                  </button>
                </div>
                {connected && <div ref={createForm} id="postcard-create-form" role="group" aria-label="Choose media" tabIndex={-1}>
                  <CreatePanel key={`${connection}:${intent}`} initialIntent={intent} onCreated={openCreated} onJobQueued={onQueued} />
                </div>}
              </>}
              {(section === 'memory' || section === 'activity') && <>
                <h2>{section === 'memory' ? 'From Memory' : 'Activity'}</h2>
                {!connected ? <div className="postcard-form">
                  <p role="status">{wrongHub ? 'This memory belongs to a different Hub. Connect to ' + window.location.host + ' to continue.' :
                    eventId ? 'Connect to this Hub to review the selected memory.' : 'Your Hub session ended. Reconnect to continue.'}</p>
                  <button className="postcard-primary" onClick={() => choose(section)}>Reconnect Hub</button>
                </div> : section === 'memory'
                  ? <MemoryPicker key={`${connection}:${eventId || ''}`} eventId={eventId} onBrowse={clearIncoming} onCreated={openCreated} onJobQueued={onQueued} />
                  : <PostcardActivity key={connection} seed={draftJob?.connection === connection ? draftJob.job : undefined} onOpen={openCreated} />}
              </>}
            </section>
          )}
        </main>
      </div>

      {scene && <>
        <div className="postcard-scene-media">
          {cover && <img className="postcard-scene-cover" src={cover} alt="" />}
          <Suspense fallback={<p className="postcard-scene-state" role="status">Opening scene…</p>}>
            {isPanorama && activeFile && <PanoramaViewer key={viewerKey} file={activeFile} title={title} onChooseFile={pickPanorama}
              opening={savedCard?.opening} controlsRef={controls} tracking={tracking && allowTracking ? head.headPosition : null} onReady={setPanoramaReady} />}
            {isMesh && activeUrl && <MeshViewer key={viewerKey} className="h-full w-full" src={activeUrl}
              alt={`${title}. Drag to rotate, scroll or pinch to zoom.`} poster={cover}
              opening={savedCard?.opening} sceneControlsRef={controls}
              sceneViewerAsset={!grant && canMesh && assetId ? sceneViewerAsset(assetId, !asset?.private) : undefined}
              relief={asset?.kind === 'splat'} />}
            {!isPanorama && !isMesh && activeFile && <SplatViewer key={viewerKey} className="h-full w-full" file={activeFile}
              opening={savedCard?.opening} sceneControlsRef={controls} frontFacing={isFrontFacingPhoto(asset)}
              depthCamera={asset?.depth_camera}
              onHeadsetAvailable={setDepthHeadsetAvailable} onReady={setDepthReady} onRoomChange={roomChanged}
              hasArAlternative={canMesh} headPosition={tracking && allowTracking ? head.headPosition : null} />}
          </Suspense>
          {!activeFile && !sceneError && !needsHub
            && <p className="postcard-scene-state" role="status">Opening scene…</p>}
          {sceneError && !needsHub && <div className="postcard-scene-state" role="alert"><p>{sceneError}</p>
            <button className="postcard-secondary" onClick={() => { setSceneError(''); setReopen((value) => value + 1); }}>Try again</button></div>}
          {needsHub && <div className="postcard-scene-state">
            <p>{wrongHub ? 'Connect to ' + window.location.host + ' to reopen this memory.' : 'Connect to the Hub that holds this scene.'}</p><button className="postcard-secondary" onClick={() => setDialog('connect')}>Connect a Hub</button>
          </div>}
        </div>
        {!inRoom && !headset && <TopBar isXREnabled={tracking && allowTracking} setIsXREnabled={setTracking} showHeadTracking={allowTracking}
          showControls={false} showWorkspaceControls={false} setShowControls={() => {}}
          sceneControlsHidden={controlsHidden} onHideSceneControls={setControlsHidden}
          headPosition={head.headPosition} videoRef={head.videoRef} serverTarget={server}
          onOpenPanorama={pickPanorama} onClosePanorama={isPanorama ? closeScene : undefined} />}
        {!inRoom && !headset && !controlsHidden && <button className="postcard-back postcard-secondary" onClick={closeScene}>
          <ArrowLeft size={17} aria-hidden="true" /> {backLabel}
        </button>}
        {headsetError && <div className="postcard-scene-state">
          <p role="alert">{headsetError}</p>
          <button className="postcard-secondary" onClick={() => setHeadsetError('')}><X size={16} aria-hidden="true" /> Dismiss</button>
        </div>}
        <div className="postcard-scene-hud" hidden={inRoom || (controlsHidden && !headset)}>
          <div className="postcard-scene-info" hidden={Boolean(headset)}>
            <div className="postcard-scene-type">
              <span className="postcard-kicker">{sceneType}</span>
              {asset?.background_fill?.status === 'generated' && <span>AI background</span>}
              {activeFile && (isMesh || allowTracking) && <span>{hint}</span>}
            </div>
            <div className="postcard-scene-name">
              <h1 ref={sceneHeading} tabIndex={-1}>{shareTitle}</h1>
              {activeFile && <button className="postcard-icon" aria-label="Scene details" title="Scene details"
                onClick={() => setDialog('details')}><Info size={19} aria-hidden="true" /></button>}
            </div>
            {asset?.background_fill?.status === 'unavailable' && !grant &&
              <span role="status">Background fill unavailable. Showing the original depth scene.</span>}
            {asset?.background_fill?.status === 'no_gaps' && !grant &&
              <span role="status">No depth gaps detected. Kept the original background.</span>}
            {story && <p>{story}</p>}
            {asset?.source_origin === 'memory' && !grant && !asset.memory_id && !headset &&
              <span role="status">Saved on your Hub. Memory could not confirm a copy.</span>}
            {returnUrl && !headset && <a href={returnUrl} className="postcard-link postcard-return" rel="noreferrer">
              View in Memory <ArrowRight size={16} aria-hidden="true" />
            </a>}
          </div>
          <div className="postcard-scene-actions">
            {activeFile && !sceneError && <>
              {(canEnterHeadset || headset) && (
                <button className="postcard-primary postcard-headset" disabled={startingHeadset} onClick={() => {
                  if (headset) void headset.end();
                  else void openHeadset();
                }}>
                  <Glasses size={20} aria-hidden="true" />
                  {headset ? 'Exit headset view' : startingHeadset ? 'Opening headset…' : 'Enter headset view'}
                </button>
              )}
              {!headset && !startingHeadset && <>
                {canUseView && <button className="postcard-secondary" aria-label="Reset view" title="Reset view"
                  onClick={() => { setTracking(false); controls.current?.reset(); }}>
                  <RotateCcw size={18} aria-hidden="true" /><span>Reset view</span>
                </button>}
                {!grant && canUseView && <button className="postcard-secondary" onClick={beginSave}
                  aria-label={savedCard ? 'Edit postcard' : 'Save postcard'} title={savedCard ? 'Edit postcard' : 'Save postcard'}>
                  <Bookmark size={18} aria-hidden="true" /><span>{savedCard ? 'Edit postcard' : 'Save postcard'}</span>
                </button>}
                {!grant && (asset || demoUrl) && <button className="postcard-secondary" aria-label="Share" title="Share" onClick={() => setDialog('share')}>
                  <Share2 size={18} aria-hidden="true" /><span>Share</span>
                </button>}
                {isMesh && asset?.kind === 'splat' && !requestedAr &&
                  <button className="postcard-secondary" onClick={() => { setSceneError(''); setMeshMode(false); }}>Open depth view</button>}
                {showArAction && <button className="postcard-secondary" onClick={() => {
                  if (placementLabel === 'Place in your room' || grant) { setTracking(false); setSceneError(''); setMeshMode(true); }
                  else setDialog('ar');
                }}><Smartphone size={16} aria-hidden="true" /> {placementLabel}</button>}
                <button className={canEnterHeadset ? 'postcard-secondary' : 'postcard-primary'} onClick={nextScene}>
                  Next scene <ArrowRight size={17} aria-hidden="true" />
                </button>
              </>}
            </>}
          </div>
        </div>
      </>}
      {notice && <p className="postcard-toast" role="status" onAnimationEnd={() => setNotice('')}>{notice}</p>}

      {dialog === 'details' && <PostcardDialog title="Scene details" onClose={() => setDialog(null)}>
        <div className="postcard-form">
          <h3 className="postcard-share-title">{title}</h3>
          {asset?.background_fill?.status === 'generated' && <p className="postcard-muted">
            LaMa generated hidden areas{asset.background_fill.border_pixels ? ' and extended the frame' : ''}.
            {' '}These details are estimates and cannot be used for measurements.
          </p>}
          {story && <p>{story}</p>}
          <p className="postcard-muted">{isPanorama
            ? 'Drag or use the arrow keys to look around. Press Home to reset the view.'
            : headActive ? 'Lean to change the view. Turn off Magic Window to drag the photo.'
            : asset?.depth_camera && !isMesh ? 'Drag to lean. Pinch or scroll to zoom.'
            : 'Drag to rotate. Pinch or scroll to zoom.'}</p>
          {allowTracking && <p className="postcard-muted">Magic Window uses your front camera to move the view as you lean. Camera video stays on this device.</p>}
          {canEnterHeadset && <p className="postcard-muted">In headset view, select the photo to find Recenter and Exit view. Your headset tracks your movement.</p>}
          {demo && <a className="postcard-link" href={demo.creditUrl} target="_blank" rel="noreferrer">{demo.credit}</a>}
          {isMesh && canMesh && activeUrl && !grant && <a className="postcard-secondary" href={activeUrl} download={`${title}.glb`}>
            <Download size={17} aria-hidden="true" /> Download GLB
          </a>}
        </div>
      </PostcardDialog>}
      {dialog === 'connect' && <PostcardDialog title={connected ? 'Connected Hub' : 'Connect a Companion Hub'} onClose={() => { setDialog(null); setPendingAction(null); }}>
        {server ? <div className="postcard-setup"><ServerPanel target={server} onClose={() => setDialog(null)} /></div>
          : <ServerSetup onConnected={onConnected} sharedLink={Boolean(assetId && !grant)} />}
      </PostcardDialog>}
      {dialog === 'save' && <EditPostcard initial={savedCard || { title, story, opening: DEFAULT_VIEW }}
        hasView={Boolean(activeFile)} onSave={save} onClose={() => setDialog(null)} />}
      {dialog === 'share' && <SharePostcard asset={asset || undefined} title={title} cover={cover} demoUrl={demoUrl} onClose={() => setDialog(null)} />}
      {dialog === 'ar' && asset && <SharePostcard asset={asset} title={title} cover={cover} arHandoff onClose={() => setDialog(null)} />}
    </div>
  );
}

export default App;
