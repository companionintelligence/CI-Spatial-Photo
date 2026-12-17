import React, { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeft, ArrowRight, Bookmark, Clock3, Compass, GalleryHorizontalEnd, Glasses, Plus, RotateCcw, Share2, Smartphone } from 'lucide-react';
import TopBar from './components/TopBar';
import CreatePanel from './components/CreatePanel';
import MemoryPicker from './components/MemoryPicker';
import PostcardActivity from './components/PostcardActivity';
import PostcardExplore from './components/PostcardExplore';
import PostcardDialog from './components/PostcardDialog';
import { EditPostcard, SharePostcard } from './components/PostcardActions';
import { ServerSetup } from './components/ServerPicker';
import { useHeadTracking } from './hooks/useHeadTracking';
import { Asset, Intent, Job, Postcard, PostcardAccess, api, fetchAssetAsFile, sceneViewerAsset } from './api';
import { getApiTarget, probeServer, SAME_ORIGIN, setApiTarget, subscribeApiTarget } from './utils/apiTarget';
import { detectXrCapabilities, isIOSLike, XrSessionHandle } from './utils/webxrSession';
import {
  DEFAULT_VIEW, DEMOS, DemoScene, SceneControls, humanTitle, postcardFor, readDestination, sceneFormat, sceneLabel,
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
  const [section, setSection] = useState<Section>('explore');
  const [scene, setScene] = useState<Scene | null>(currentRoute);
  const [item, setItem] = useState<Asset | null>(null);
  const [fileEntry, setFileEntry] = useState<{ key: string; file: File; url?: string } | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [galleryError, setGalleryError] = useState('');
  const [sceneError, setSceneError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [reopen, setReopen] = useState(0);
  const [draftJob, setDraftJob] = useState<Job>();
  const [intent, setIntent] = useState<Intent>('scene');
  const [dialog, setDialog] = useState<'connect' | 'save' | 'share' | 'ar' | null>(null);
  const [pendingAction, setPendingAction] = useState<'create' | 'memory' | 'activity' | 'save' | null>(null);
  const [tracking, setTracking] = useState(false);
  const [panoramaReady, setPanoramaReady] = useState(false);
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
  const arToggleRef = useRef<HTMLButtonElement>(null);
  const browserInScene = useRef(false);

  const server = useSyncExternalStore(subscribeApiTarget, getApiTarget, getApiTarget);
  const connected = server !== null;
  const asset = scene?.type === 'asset' && item?.asset_id === scene.id ? item : null;
  const grant = scene?.type === 'asset' ? scene.grant : undefined;
  const assetId = scene?.type === 'asset' ? scene.id : undefined;
  const requestedAr = scene?.type === 'asset' && scene.ar;
  const isPanorama = scene?.type === 'demo' || scene?.type === 'local' || asset?.kind === 'panorama';
  const canMesh = Boolean(asset?.formats.glb);
  const isMesh = Boolean(asset && (asset.kind === 'mesh' || (canMesh && (meshMode || (requestedAr && !isPanorama)))));
  const format = asset ? isMesh ? (asset.formats.glb ? 'glb' : 'gltf') : sceneFormat(asset) : undefined;
  const demo = scene?.type === 'demo' ? scene.demo : undefined;
  const fileKey = demo ? demo.id : assetId && format ? `${assetId}:${format}:${grant?.hub || ''}:${grant?.key || ''}` : '';
  const activeFile = scene?.type === 'local' ? scene.file : fileEntry?.key === fileKey ? fileEntry.file : null;
  const activeUrl = fileEntry?.key === fileKey ? fileEntry.url : undefined;
  const allowTracking = Boolean(!sceneError && (isPanorama ? panoramaReady : activeFile && !isMesh));
  const head = useHeadTracking(tracking && allowTracking);
  const viewerKey = scene?.type === 'local' ? scene.file.name : fileKey;
  const title = asset ? postcardFor(asset).title : demo?.title || (scene?.type === 'local' ? humanTitle(scene.file.name) : 'Opening scene');
  const story = asset?.postcard?.story || demo?.story || '';
  const cover = demo?.cover;
  const sameWebOrigin = /^https?:$/.test(window.location.protocol);

  useEffect(() => {
    if (!isPanorama) return;
    let cancelled = false;
    void detectXrCapabilities().then(({ vr }) => {
      if (!cancelled) setHeadsetSupported(vr.supported);
    });
    return () => { cancelled = true; };
  }, [isPanorama]);

  useEffect(() => {
    if (!assetId || grant || connected || !/^https?:$/.test(window.location.protocol)) return;
    const attempt = new AbortController();
    void probeServer(SAME_ORIGIN, { signal: attempt.signal }).then((result) => {
      if (!attempt.signal.aborted && result.ok && getApiTarget() === null) setApiTarget(SAME_ORIGIN);
    });
    return () => attempt.abort();
  }, [assetId, connected, grant]);

  useEffect(() => {
    if (!connected || grant) {
      setAssets([]);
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
  }, [connected, grant, server, refresh]);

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
  }, [assetId, connected, grant, requestedAr, server, reopen]);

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
  }, [asset, demo, fileKey, format, grant, isMesh, reopen]);

  const resetSceneControls = useCallback(() => {
    setTracking(false);
    setPanoramaReady(false);
    setMeshMode(false);
    setStartingHeadset(false);
    setHeadset(null);
    setHeadsetError('');
    setNotice('');
    setDialog(null);
  }, []);

  const openHeadset = useCallback(async () => {
    const sceneControls = controls.current;
    if (!panoramaReady || !sceneControls?.enterHeadset) return;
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
  }, [panoramaReady]);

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

  const openScene = (next: Scene) => {
    if (!scene) {
      const trigger = document.activeElement;
      homeTrigger.current = trigger instanceof HTMLElement ? trigger : null;
      homeScroll.current = window.scrollY;
    }
    setSceneError('');
    resetSceneControls();
    setScene(next);
    if (next.type === 'local') return;
    const path = next.type === 'demo' ? `/?scene=${next.demo.id}` : `/view/${next.id}`;
    const fragment = new URLSearchParams();
    if (next.type === 'asset' && next.grant) {
      fragment.set('share', next.grant.key);
      if (next.grant.hub !== undefined) fragment.set('hub', next.grant.hub);
    }
    const url = next.type === 'asset'
      ? path + (next.ar ? '?mode=ar' : '') + (next.grant ? `#${fragment}` : '') : path;
    if (!scene || scene.type === 'local') {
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

  const choose = (next: Section) => {
    if (next !== 'explore' && next !== 'create' && !connected) {
      setPendingAction(next); setDialog('connect'); return;
    }
    setSection(next);
  };

  const beginCreate = (mode: Intent) => {
    setIntent(mode);
    if (!connected) { setPendingAction('create'); setDialog('connect'); return; }
    setSection('create');
    window.requestAnimationFrame(() => document.getElementById('postcard-create-form')?.scrollIntoView({ block: 'nearest' }));
  };

  const onConnected = () => {
    setRefresh((value) => value + 1);
    if (assetId && !grant) setReopen((value) => value + 1);
    if (pendingAction === 'save') setDialog('save');
    else {
      setDialog(null);
      if (pendingAction) setSection(pendingAction);
    }
    setPendingAction(null);
  };

  const onQueued = (job: Job) => {
    setDraftJob(job);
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
    const view = withView ? controls.current?.readView() : undefined;
    const postcard = { ...card, opening: view || card.opening };
    if (asset && !grant) {
      if (!withView && !asset.postcard) {
        // Keep the viewer's own default until a creator actually chooses a viewpoint.
        postcard.opening = controls.current?.readView() || postcard.opening;
      }
      const snapshot = withView ? await controls.current?.cover?.() : undefined;
      setItem(await (snapshot ? api.savePostcardCover(asset.asset_id, postcard, snapshot)
        : api.savePostcard(asset.asset_id, postcard)));
    } else {
      if (!activeFile || !controls.current?.cover) throw new Error('Let the panorama finish opening first.');
      const saved = await api.savePanorama(activeFile, await controls.current.cover(), postcard);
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

  return (
    <div className={`postcard-shell ${scene ? 'viewer-viewport postcard-immersive' : ''}`}>
      <input ref={panoramaInput} type="file" hidden accept={isIOSLike() ? undefined : '.exr,.hdr,image/jpeg,image/png,image/webp'}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) openScene({ type: 'local', file });
        }} />

      <div hidden={Boolean(scene)}>
        <header className="postcard-site-header">
          <button className="postcard-brand" onClick={() => setSection('explore')}>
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
          <button className="postcard-hub-button" onClick={() => setDialog('connect')}>
            <span className={connected ? 'is-connected' : ''} aria-hidden="true" />
            {connected ? 'Hub connected' : 'Connect Hub'}
          </button>
        </header>
        <main id="postcard-home">
          <h1 className="sr-only" ref={homeHeading} tabIndex={-1}>Photo Time Machine</h1>
          {section === 'explore' ? <PostcardExplore assets={assets} connected={connected} error={galleryError}
            onDemo={(entry) => openScene({ type: 'demo', demo: entry })}
            onAsset={(entry) => openScene({ type: 'asset', id: entry.asset_id })}
            onConnect={() => setDialog('connect')} onCreate={() => choose('create')} onMemory={() => choose('memory')}
            onRetry={() => setRefresh((value) => value + 1)} /> : (
            <section className="postcard-workspace">
              {section === 'create' && <>
                <h2>Make a scene</h2>
                <div className="postcard-create-options">
                  <button aria-pressed={intent === 'scene'} onClick={() => beginCreate('scene')}><strong>Make a depth photo</strong><span>Give a picture or clip a sense of depth.</span></button>
                  <button onClick={() => panoramaInput.current?.click()}><strong>Open a 360° photo</strong><span>Look around the whole room or landscape.</span></button>
                  <button aria-pressed={intent === 'object'} onClick={() => beginCreate('object')}><strong>Make an AR object</strong><span>Reconstruct an object to place in your room.</span></button>
                </div>
                {connected && <div id="postcard-create-form"><CreatePanel key={`${server}:${intent}`} initialIntent={intent} onCreated={openCreated} onJobQueued={onQueued} /></div>}
              </>}
              {section === 'memory' && <><h2>From Memory</h2><MemoryPicker key={server} onCreated={openCreated} onJobQueued={onQueued} /></>}
              {section === 'activity' && <><h2>Activity</h2><PostcardActivity key={server} seed={draftJob} onOpen={openCreated} /></>}
            </section>
          )}
        </main>
      </div>

      {scene && <>
        <div className="postcard-scene-media">
          {cover && <img className="postcard-scene-cover" src={cover} alt="" />}
          <Suspense fallback={<p className="postcard-scene-state" role="status">Opening scene…</p>}>
            {isPanorama && activeFile && <PanoramaViewer key={viewerKey} file={activeFile}
              opening={savedCard?.opening} controlsRef={controls} tracking={tracking && allowTracking ? head.headPosition : null} onReady={setPanoramaReady} />}
            {isMesh && activeUrl && <MeshViewer key={viewerKey} className="h-full w-full" src={activeUrl}
              alt={`${title}. Drag to rotate, scroll or pinch to zoom.`} poster={cover}
              opening={savedCard?.opening} sceneControlsRef={controls}
              sceneViewerAsset={!grant && canMesh && assetId ? sceneViewerAsset(assetId, !asset?.private) : undefined}
              relief={asset?.kind === 'splat'} />}
            {!isPanorama && !isMesh && activeFile && <SplatViewer key={viewerKey} className="h-full w-full" file={activeFile}
              opening={savedCard?.opening} sceneControlsRef={controls} frontFacing={canMesh}
              hasArAlternative={canMesh} headPosition={tracking && allowTracking ? head.headPosition : null} />}
          </Suspense>
          {!activeFile && !sceneError && (grant || connected || scene.type !== 'asset')
            && <p className="postcard-scene-state" role="status">Opening scene…</p>}
          {sceneError && <div className="postcard-scene-state" role="alert"><p>{sceneError}</p>
            <button className="postcard-secondary" onClick={() => { setSceneError(''); setReopen((value) => value + 1); }}>Try again</button></div>}
          {!connected && !grant && scene.type === 'asset' && <div className="postcard-scene-state">
            <p>Connect to the Hub that holds this scene.</p><button className="postcard-secondary" onClick={() => setDialog('connect')}>Connect a Hub</button>
          </div>}
        </div>
        <TopBar isXREnabled={tracking && allowTracking} setIsXREnabled={setTracking} showHeadTracking={allowTracking}
          showControls={false} showWorkspaceControls={false} setShowControls={() => {}}
          headPosition={head.headPosition} videoRef={head.videoRef} serverTarget={server}
          onOpenPanorama={() => panoramaInput.current?.click()} onClosePanorama={isPanorama ? closeScene : undefined} />
        <button className="postcard-back postcard-secondary" onClick={closeScene}><ArrowLeft size={16} aria-hidden="true" /> Explore</button>
        <div className="postcard-scene-hud">
          <div className="postcard-scene-info">
            <span className="postcard-kicker">{asset ? sceneLabel(asset) : '360° photo'}</span>
            <h1 ref={sceneHeading} tabIndex={-1}>{shareTitle}</h1>
            {story && <p>{story}</p>}
            {demo && <a className="postcard-credit" href={demo.creditUrl} target="_blank" rel="noreferrer">{demo.credit}</a>}
          </div>
          <div className="postcard-scene-actions">
            {activeFile && !sceneError && (asset || demo || isPanorama) && <>
              {isPanorama && panoramaReady && headsetSupported && (
                <button className="postcard-secondary" disabled={startingHeadset} onClick={() => {
                  if (headset) void headset.end();
                  else void openHeadset();
                }}>
                  <Glasses size={17} aria-hidden="true" />
                  {headset ? 'Exit headset view' : startingHeadset ? 'Opening headset…' : 'Enter headset view'}
                </button>
              )}
              {headsetError && <p className="postcard-headset-error" role="alert">{headsetError}</p>}
              <button className="postcard-secondary" onClick={() => { setTracking(false); controls.current?.reset(); }}><RotateCcw size={16} aria-hidden="true" /> Reset view</button>
              {!grant && <button className="postcard-secondary" onClick={beginSave}><Bookmark size={16} aria-hidden="true" /> {savedCard ? 'Edit postcard' : 'Save postcard'}</button>}
              {!grant && (asset || demoUrl) && <button className="postcard-secondary" onClick={() => setDialog('share')}><Share2 size={16} aria-hidden="true" /> Share</button>}
              {isMesh && asset?.kind === 'splat' && !requestedAr &&
                <button className="postcard-secondary" onClick={() => { setSceneError(''); setMeshMode(false); }}>Open depth view</button>}
              {showArAction && <button ref={arToggleRef} className="postcard-secondary" onClick={() => {
                if (placementLabel === 'Place in your room' || grant) { setTracking(false); setSceneError(''); setMeshMode(true); }
                else setDialog('ar');
              }}><Smartphone size={16} aria-hidden="true" /> {placementLabel}</button>}
              <button className="postcard-primary" onClick={nextScene}>Next scene <ArrowRight size={17} aria-hidden="true" /></button>
            </>}
          </div>
        </div>
      {isMesh && canMesh && activeUrl && !grant && <a className="postcard-download" href={activeUrl} download={`${title}.glb`}>Download GLB</a>}
      </>}
      {notice && <p className="postcard-toast" role="status" onAnimationEnd={() => setNotice('')}>{notice}</p>}

      {dialog === 'connect' && <PostcardDialog title="Connect a Companion Hub" onClose={() => { setDialog(null); setPendingAction(null); }}>
        <ServerSetup onConnected={onConnected} sharedLink={Boolean(assetId && !grant)} />
      </PostcardDialog>}
      {dialog === 'save' && <EditPostcard initial={savedCard || { title, story, opening: DEFAULT_VIEW }}
        hasView={Boolean(activeFile)} onSave={save} onClose={() => setDialog(null)} />}
      {dialog === 'share' && <SharePostcard asset={asset || undefined} title={title} cover={cover} demoUrl={demoUrl} onClose={() => setDialog(null)} />}
      {dialog === 'ar' && asset && <SharePostcard asset={asset} title={title} cover={cover} arHandoff onClose={() => setDialog(null)} />}
    </div>
  );
}

export default App;
