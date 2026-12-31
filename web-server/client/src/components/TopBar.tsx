import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Video, VideoOff, Settings, X, Crosshair, Server, ChevronLeft, ChevronDown, PanelTopClose, PanelTopOpen,
  Maximize, Minimize, Ellipsis, Globe, RefreshCw, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { ServerPanel } from './ServerPicker';
import { SiteMenuLinks } from './SiteLinks';
import {
  HeadTracking,
  HeadTrackingSnapshot,
  HeadTrackingStatus,
  MAX_SENSITIVITY,
  MIN_SENSITIVITY,
} from '../hooks/useHeadTracking';
/*
  `screenGeometry` imports NOTHING — no three, no React. That is what makes it
  safe here: this component is in the entry bundle, and App.tsx code-splits the
  viewers precisely so that three, Spark and MediaPipe are not. The value it
  stores is read by `SplatViewer` from its render loop, and the two talk through
  that module's own tiny store rather than through App, which owns neither piece
  of state and should not have to.
*/
import {
  computeScreenMetrics,
  getDisplayDiagonalInches,
  isValidDiagonalInches,
  MAX_DIAGONAL_INCHES,
  MIN_DIAGONAL_INCHES,
  readScreenSize,
  setDisplayDiagonalInches,
  subscribeDisplayCalibration,
} from '../utils/screenGeometry';

interface TopBarProps {
  isXREnabled: boolean;
  setIsXREnabled: (enabled: boolean) => void;
  showControls: boolean;
  showHeadTracking?: boolean;
  showWorkspaceControls?: boolean;
  setShowControls: (show: boolean) => void;
  /**
   * The live head-tracking handle. Both names accept the same object;
   * `headPosition` is the name `App.tsx` passes today. It is a stable handle,
   * not a per-frame pose — see `useHeadTracking`.
   */
  headPosition?: HeadTracking | null;
  headTracking?: HeadTracking | null;
  videoRef: React.RefObject<HTMLVideoElement>;
  /**
   * The configured processing server, or null before one is chosen. Passed down rather
   * than read here so there is a single subscriber to the store (App), and so this stays
   * a presentational component the tests can drive directly.
   */
  serverTarget?: string | null;
  onOpenPanorama?: () => void;
  onClosePanorama?: () => void;
  sceneControlsHidden?: boolean;
  onHideSceneControls?: (hidden: boolean) => void;
}

/**
 * One row per state, so there is exactly one place to look when the feature
 * misbehaves. The old UI had a single signal for all six — a green border
 * around the preview — which meant "camera denied", "model still downloading"
 * and "you have walked out of frame" were indistinguishable from each other and
 * from "working perfectly".
 */
const STATUS_UI: Record<HeadTrackingStatus, { label: string; dot: string }> = {
  off: { label: 'Off', dot: 'bg-gray-500' },
  starting: { label: 'Starting camera…', dot: 'bg-primary-400 animate-pulse' },
  searching: { label: 'Looking for your face', dot: 'bg-[var(--sun)]' },
  tracking: { label: 'Tracking', dot: 'bg-emerald-400' },
  denied: { label: 'Camera blocked', dot: 'bg-red-400' },
  unavailable: { label: 'Camera unavailable', dot: 'bg-red-400' },
};

const DOCK_BUTTON = 'relative flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-400';
const PANEL_ACTION = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-md border border-gray-600 px-2.5 py-1.5 text-gray-100 hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-400';

type Panel = 'tracking' | 'menu' | 'server';

const IDLE_SNAPSHOT: HeadTrackingSnapshot = {
  status: 'off',
  message: null,
  sensitivity: 1,
  selfHosted: false,
};
const idleSubscribe = () => () => undefined;
const idleGetSnapshot = () => IDLE_SNAPSHOT;

const TopBar: React.FC<TopBarProps> = ({
  isXREnabled,
  setIsXREnabled,
  showControls,
  showHeadTracking = true,
  showWorkspaceControls = true,
  setShowControls,
  headPosition,
  headTracking,
  videoRef,
  serverTarget = null,
  onOpenPanorama,
  onClosePanorama,
  sceneControlsHidden,
  onHideSceneControls,
}) => {
  const toolbarRef = useRef<HTMLElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const [toolbarCollapsed, setToolbarCollapsed] = useState(false);
  const collapsed = sceneControlsHidden ?? toolbarCollapsed;
  const setCollapsed = onHideSceneControls ?? setToolbarCollapsed;
  const collapseLabel = onHideSceneControls
    ? (collapsed ? 'Show scene controls' : 'Hide scene controls')
    : (collapsed ? 'Expand viewer toolbar' : 'Collapse viewer toolbar');
  const [panel, setPanel] = useState<Panel | null>('tracking');
  const [fullscreen, setFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const [fullscreenError, setFullscreenError] = useState(false);
  const [adjustmentsOpen, setAdjustmentsOpen] = useState(false);
  const [centered, setCentered] = useState(false);
  const centerRequested = useRef<number | null>(null);
  const fullscreenAvailable = document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === 'function';
  const panelId = useId();
  const trackingButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const tracker = headTracking ?? headPosition ?? null;

  /*
    The status is the only part of head tracking that belongs in React, and it
    changes a handful of times per session. `useSyncExternalStore` pulls it off
    the same handle the render loop reads at 60 Hz, without the pose itself ever
    becoming a state update — which is what made the previous version re-render
    this bar, the control panel and the gallery on every webcam frame.
  */
  const snapshot = useSyncExternalStore(
    tracker ? tracker.subscribe : idleSubscribe,
    tracker ? tracker.getSnapshot : idleGetSnapshot,
  );
  /*
    `snapshot.status` is still 'off' on the render that turns XR on — the hook's
    effect has not run yet — so the panel would appear reading "Off" for one
    frame, which is the least reassuring possible first impression of a button
    the user just pressed. Treat the interval before the hook reports anything
    as 'starting', because that is exactly what it is.
  */
  const status: HeadTrackingStatus = !isXREnabled
    ? 'off'
    : snapshot.status === 'off'
      ? 'starting'
      : snapshot.status;
  const statusUi = STATUS_UI[status];
  const collapsedStatus = collapsed && isXREnabled ? `Magic Window camera · ${statusUi.label}` : '';
  const cameraError = status === 'denied' || status === 'unavailable';
  const activePanel = collapsed || (panel === 'tracking' && !isXREnabled) ||
    (panel === 'server' && serverTarget === null) ? null : panel;
  const showPreview = activePanel === 'tracking' && (status === 'searching' || status === 'tracking');
  const compactLabel = status === 'searching' ? 'Find face' : status === 'starting' ? 'Starting' :
    cameraError ? 'Camera off' : statusUi.label;

  useEffect(() => {
    if (status !== 'tracking' || !showPreview) {
      centerRequested.current = null;
      setCentered(false);
    }
  }, [status, showPreview]);
  useEffect(() => {
    if (!centered) return;
    const timer = window.setTimeout(() => setCentered(false), 1600);
    return () => window.clearTimeout(timer);
  }, [centered]);

  useEffect(() => {
    const onChange = () => {
      setFullscreen(Boolean(document.fullscreenElement));
      if (!document.fullscreenElement) setCollapsed(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [setCollapsed]);

  useEffect(() => {
    if (!collapsed) return;
    const reveal = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCollapsed(false);
    };
    document.addEventListener('keydown', reveal);
    return () => document.removeEventListener('keydown', reveal);
  }, [collapsed, setCollapsed]);

  useEffect(() => {
    if (!activePanel) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbarRef.current?.contains(event.target)) {
        setPanel(null);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [activePanel]);

  const toggleFullscreen = async () => {
    setFullscreenError(false);
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
        setShowControls(false);
        setPanel(null);
        setCollapsed(true);
        collapseButton.current?.focus();
      }
    } catch {
      setFullscreenError(true);
    }
  };

  const togglePanel = (next: Panel) => {
    setFullscreenError(false);
    setPanel(activePanel === next ? null : next);
  };

  const toggleTracking = () => {
    if (!isXREnabled) {
      setIsXREnabled(true);
      setFullscreenError(false);
      setShowControls(false);
      setPanel('tracking');
    } else {
      togglePanel('tracking');
    }
  };

  const closePanel = () => {
    const trigger = activePanel === 'tracking' ? trackingButton : menuButton;
    setPanel(null);
    trigger.current?.focus();
  };

  const pose = tracker?.pose;

  /*
    Draw the mirrored webcam preview.

    Started when the preview can show a camera feed, and every source it needs is
    re-checked inside the loop. The previous version bailed out at
    `if (!videoRef.current) return` — and at the instant XR is switched on the
    video element does not exist yet, because the hook is still awaiting camera
    permission. It only ever recovered because the effect also re-ran on every
    `headPosition` change, i.e. it was rescued by the same per-frame re-render
    storm this rewrite removes.
  */
  useEffect(() => {
    if (!showPreview) return;
    const canvas = previewCanvasRef.current;
    // Accelerated WebView previews can retain tiles from the old orientation.
    // Keep this small canvas opaque and software-backed, separate from WebGL.
    const ctx = canvas?.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!canvas || !ctx) return;

    let animationId = 0;
    let lastFrame = -1;
    let lastPose = -1;
    const draw = () => {
      animationId = requestAnimationFrame(draw);
      const video = videoRef.current;

      const ready = video && video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth && video.videoHeight;
      const frame = ready ? video.currentTime : -1;
      const timestamp = pose?.tracking ? pose.updatedAt : -1;
      if (frame === lastFrame && timestamp === lastPose) return;
      lastFrame = frame;
      lastPose = timestamp;
      ctx.fillStyle = '#14120f';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (!video || !ready) return;

      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const width = video.videoWidth * scale;
      const height = video.videoHeight * scale;
      const left = (canvas.width - width) / 2;
      const top = (canvas.height - height) / 2;
      ctx.save();
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, left, top, width, height);
      ctx.restore();

      // The reticle marks the point the maths actually uses — the midpoint of
      // the two outer eye corners — rather than the nose the old dot tracked.
      // Drawn from the raw image coordinates the hook publishes, so if it sits
      // on your eyes the geometry is right; the previous dot was reconstructed
      // from the already-derived x/y and could look correct while the pose was
      // not. `1 - imageX` undoes the mirror above.
      if (pose && pose.tracking) {
        // Confirm only once the controller has sampled the new centre.
        if (centerRequested.current !== null && pose.updatedAt > centerRequested.current) {
          centerRequested.current = null;
          setCentered(true);
        }
        const x = left + (1 - pose.imageX) * width;
        const y = top + pose.imageY * height;
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, 2 * Math.PI);
        ctx.moveTo(x - 12, y);
        ctx.lineTo(x - 9, y);
        ctx.moveTo(x + 9, y);
        ctx.lineTo(x + 12, y);
        ctx.stroke();
      }
    };

    draw();
    return () => cancelAnimationFrame(animationId);
  }, [showPreview, videoRef, pose]);

  const sensitivityLabel = useMemo(() => `${snapshot.sensitivity.toFixed(2)}x`, [snapshot.sensitivity]);

  /*
    Physical display calibration.

    Held in `screenGeometry`'s module store and read here through
    `useSyncExternalStore`, not in component state. The value has two consumers
    that never meet — this control writes it, `SplatViewer`'s render loop reads
    it — and their only common ancestor is `App.tsx`, which owns neither piece
    of state. A local copy would drift the moment anything else set the value.
  */
  const storedDiagonal = useSyncExternalStore(
    subscribeDisplayCalibration,
    getDisplayDiagonalInches,
    getDisplayDiagonalInches,
  );
  const [diagonalDraft, setDiagonalDraft] = useState(() => {
    const stored = getDisplayDiagonalInches();
    return stored === null ? '' : String(stored);
  });

  const [distanceDraft, setDistanceDraft] = useState('');
  const measuredCm = snapshot.measuredDistanceM && Number((snapshot.measuredDistanceM * 100).toFixed(1));
  const distanceCm = Number(distanceDraft);
  const validDistance = distanceCm >= 15 && distanceCm <= 400;

  const draftIsBlank = diagonalDraft.trim() === '';
  const draftInvalid = !draftIsBlank && !isValidDiagonalInches(Number.parseFloat(diagonalDraft));

  /*
    Is a metric window actually LIVE, or is that just a number in a box?

    A stored diagonal is necessary but not sufficient — `computeScreenMetrics`
    returns null when the browser reports a zero-sized screen, and the viewer
    then falls back to the relative projection without saying so. Running the
    same first link of the viewer's own chain here is what keeps this badge from
    claiming a calibration the projection is not using. (The one thing it cannot
    check is the canvas size, which is positive whenever the viewer is on
    screen.)
  */
  const calibrated = useMemo(() => {
    if (storedDiagonal === null) return false;
    const size = readScreenSize();
    return size !== null && computeScreenMetrics({ diagonalInches: storedDiagonal, screen: size }) !== null;
  }, [storedDiagonal]);

  // A measured display and unit gain alone cannot guarantee optical accuracy.
  const calibrationBadge = !calibrated
    ? { text: 'relative', tone: 'text-gray-400', title: 'Uses estimated screen size' }
    : {
        text: `calibrated, ${sensitivityLabel}`,
        tone: snapshot.sensitivity === 1 ? 'text-emerald-300' : 'text-amber-300',
        title: 'Uses your screen measurement. Set parallax to 1.00x for no extra gain.',
      };

  const commitDiagonal = (raw: string) => {
    setDiagonalDraft(raw);
    if (raw.trim() === '') {
      setDisplayDiagonalInches(null);
      return;
    }
    /*
      An out-of-range entry stores null rather than nothing.

      `setDisplayDiagonalInches` already refuses anything outside 4-150 inches,
      so an absurd value can never reach the frustum — but skipping the call
      would leave the PREVIOUS calibration live while the field showed a number
      the app is not using, which is the one state in which the badge lies. This
      way "the field is wrong" and "the window is relative" are the same fact,
      and the message below says so.
    */
    setDisplayDiagonalInches(Number.parseFloat(raw));
  };

  const fullscreenLabel = fullscreen ? 'Exit fullscreen' : 'Go fullscreen';
  const fullscreenAction = (
    <button type="button" onClick={toggleFullscreen} className={PANEL_ACTION}>
      {fullscreen ? <Minimize size={14} aria-hidden="true" /> : <Maximize size={14} aria-hidden="true" />}
      {fullscreenLabel}
    </button>
  );

  return (
    <header
      ref={toolbarRef}
      className="viewer-dock pointer-events-none relative z-20 w-fit max-w-full shrink-0"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && activePanel) {
          event.stopPropagation();
          closePanel();
        }
      }}
    >
      <div className="viewer-dock-strip pointer-events-auto flex w-fit max-w-full items-center rounded-xl border border-gray-600 bg-ground">
        <button
          ref={collapseButton}
          type="button"
          onClick={() => {
            if (!collapsed) setShowControls(false);
            setPanel(null);
            setCollapsed(!collapsed);
          }}
          aria-label={collapseLabel}
          aria-expanded={!collapsed}
          title={collapsedStatus ? `${collapseLabel} · ${collapsedStatus}` : collapseLabel}
          aria-describedby={collapsedStatus ? `${panelId}-compact-status` : undefined}
          className={DOCK_BUTTON}
        >
          {collapsed ? <PanelTopOpen size={19} aria-hidden="true" /> : <PanelTopClose size={19} aria-hidden="true" />}
          {collapsedStatus && <span className="sr-only" role="status" id={`${panelId}-compact-status`}>{collapsedStatus}</span>}
        </button>
        {collapsedStatus && (
          <button type="button" className="viewer-camera-stop" aria-label="Turn off Magic Window"
            title="Turn off Magic Window" aria-describedby={`${panelId}-compact-status`}
            onClick={() => { setIsXREnabled(false); collapseButton.current?.focus(); }}>
            <span className={`viewer-status-dot ${statusUi.dot}`} aria-hidden="true" />
            {compactLabel}
            <VideoOff size={17} aria-hidden="true" />
          </button>
        )}
        {!collapsed && (
          <div className="ml-1 flex shrink-0 items-center border-l border-gray-700 pl-1">
            {showHeadTracking && (
              <button
                ref={trackingButton}
                type="button"
                onClick={toggleTracking}
                aria-label="Magic Window head tracking"
                aria-pressed={isXREnabled}
                aria-expanded={activePanel === 'tracking'}
                aria-describedby={isXREnabled ? `${panelId}-camera-state` : `${panelId}-camera-intro`}
                aria-controls={activePanel === 'tracking' ? panelId : undefined}
                className={`viewer-tracking ${DOCK_BUTTON} ${isXREnabled && !cameraError ? 'text-primary-300' : ''}`}
                title={isXREnabled ? 'Head tracking settings' : 'Use the front camera for head tracking'}
              >
                <Video size={18} aria-hidden="true" />
                <span className="viewer-tracking-label">Magic Window</span>
                {!isXREnabled && <span className="sr-only" id={`${panelId}-camera-intro`}>
                  Use your front camera to move the view as you lean. Video stays on this device.
                </span>}
                {isXREnabled && <span className={`viewer-status-dot ${statusUi.dot}`} aria-hidden="true" />}
                {isXREnabled && activePanel !== 'tracking' && (
                  <span className="sr-only" role="status" id={`${panelId}-camera-state`}>{statusUi.label}</span>
                )}
              </button>
            )}
            {showWorkspaceControls && (
              <button
                type="button"
                onClick={() => { setPanel(null); setShowControls(!showControls); }}
                aria-label="Controls"
                aria-expanded={showControls}
                className={DOCK_BUTTON}
                title="Toggle Controls"
              >
                {showControls ? <X size={18} aria-hidden="true" /> : <Settings size={18} aria-hidden="true" />}
              </button>
            )}
            <button
              ref={menuButton}
              type="button"
              onClick={() => { if (activePanel === 'server') closePanel(); else togglePanel('menu'); }}
              aria-label="More"
              aria-expanded={activePanel === 'menu' || activePanel === 'server'}
              aria-controls={activePanel === 'menu' || activePanel === 'server' ? panelId : undefined}
              title="More"
              className={DOCK_BUTTON}
            >
              <Ellipsis size={20} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {activePanel && (
        <div id={panelId} data-panel={activePanel} className="viewer-popover pointer-events-auto absolute left-0 top-full mt-2 overflow-y-auto rounded-xl border border-gray-700 bg-ground p-3 text-xs shadow-xl">
          {activePanel === 'server' && serverTarget !== null && (
            <section aria-labelledby={`${panelId}-server`}>
              <div className="mb-3 flex items-center gap-2">
                <button type="button" onClick={() => togglePanel('menu')} aria-label="Back to More" className={PANEL_ACTION}>
                  <ChevronLeft size={15} aria-hidden="true" />
                </button>
                <h2 id={`${panelId}-server`} className="text-sm font-semibold">Processing server</h2>
              </div>
              <ServerPanel target={serverTarget} onClose={closePanel} />
            </section>
          )}
          {activePanel === 'menu' && (
            <section aria-label="More options">
              <h2 className="mb-2 text-sm font-semibold">More</h2>
              {(onOpenPanorama || fullscreenAvailable || serverTarget !== null) && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {onOpenPanorama && (
                    <button type="button" onClick={() => { closePanel(); onOpenPanorama(); }} className={PANEL_ACTION}>
                      <Globe size={14} aria-hidden="true" />
                      Open 360° photo
                    </button>
                  )}
                  {onClosePanorama && (
                    <button type="button" onClick={() => { closePanel(); onClosePanorama(); }} className={PANEL_ACTION}>
                      <X size={14} aria-hidden="true" />
                      Close 360° photo
                    </button>
                  )}
                  {fullscreenAvailable && fullscreenAction}
                  {serverTarget !== null && (
                    <button type="button" onClick={() => togglePanel('server')} className={PANEL_ACTION}>
                      <Server size={14} aria-hidden="true" />
                      Processing server
                    </button>
                  )}
                </div>
              )}
              <SiteMenuLinks />
            </section>
          )}
          {activePanel === 'tracking' && (
            <section aria-label="Magic Window settings" className="viewer-camera-panel">
              <div className="viewer-camera-header">
                {showPreview && (
                  <canvas ref={previewCanvasRef} data-testid="camera-preview" width={160} height={120} aria-hidden="true" />
                )}
                <div>
                  <h2 id={`${panelId}-camera-state`} role="status">
                    <span className={`viewer-status-dot ${statusUi.dot}`} aria-hidden="true" />
                    {statusUi.label}
                  </h2>
                  {!cameraError && <p>{snapshot.message || (status === 'tracking'
                    ? onClosePanorama ? 'Lean or drag to look around.' : 'Lean gently to shift the view.'
                    : 'Face the camera in even light.')}</p>}
                </div>
                <button type="button" aria-label="Close camera settings" onClick={closePanel}
                  className="viewer-camera-close" title="Close settings">
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
              {cameraError && <p role="alert">{snapshot.message}</p>}
              <div className="viewer-camera-actions">
                {cameraError && tracker?.retry && window.isSecureContext !== false && (
                  <button type="button" className="postcard-primary" onClick={() => {
                    trackingButton.current?.focus();
                    tracker.retry?.();
                  }}>
                    <RefreshCw size={16} aria-hidden="true" />Retry camera
                  </button>
                )}
                {!cameraError && (
                  <button type="button" className="postcard-primary" aria-label="Recentre"
                    disabled={!tracker || status !== 'tracking'}
                    onClick={() => {
                      if (!tracker) return;
                      setCentered(false);
                      centerRequested.current = tracker.pose.updatedAt;
                      tracker.recenter();
                    }}
                    title="Set the centre at your current head position">
                    <Crosshair size={17} aria-hidden="true" />
                    <span aria-live="polite">{centered ? 'Centred' : 'Recentre'}</span>
                  </button>
                )}
                <button type="button" className="postcard-secondary" onClick={() => { setIsXREnabled(false); closePanel(); }}>
                  <VideoOff size={16} aria-hidden="true" />Turn off
                </button>
                {fullscreenAvailable && !cameraError &&
                  <button type="button" onClick={toggleFullscreen} className="postcard-icon"
                    aria-label={fullscreenLabel} title={fullscreenLabel}>
                    {fullscreen ? <Minimize size={17} aria-hidden="true" /> : <Maximize size={17} aria-hidden="true" />}
                  </button>}
              </div>
              {cameraError ? <p className="viewer-camera-note">You can still drag the photo to explore.</p> : (
                <details open={adjustmentsOpen} onToggle={(event) => setAdjustmentsOpen(event.currentTarget.open)}>
                  <summary>
                    <SlidersHorizontal size={16} aria-hidden="true" />
                    {onClosePanorama ? 'Look sensitivity' : 'Parallax and screen size'}
                    <ChevronDown size={16} aria-hidden="true" />
                  </summary>
                  <label className="block">
                    <span className="flex items-baseline justify-between text-gray-400">
                      {/*
                        Named, and the neutral value called out, because 1.00x is
                        not an arbitrary midpoint — it is the physically faithful
                        projection. Anything above it is a deliberate exaggeration.
                      */}
                      <span>{onClosePanorama ? 'Look sensitivity' : 'Parallax'}</span>
                      <span className="tabular-nums text-gray-300" title={onClosePanorama ? undefined : '1.00x adds no extra gain'}>
                        {sensitivityLabel}
                      </span>
                    </span>
                    <input
                      type="range"
                      min={MIN_SENSITIVITY}
                      max={MAX_SENSITIVITY}
                      step={0.05}
                      value={snapshot.sensitivity}
                      onChange={(e) => tracker?.setSensitivity(parseFloat(e.target.value))}
                      disabled={!tracker}
                      className="w-full" aria-valuetext={sensitivityLabel}
                      aria-label={onClosePanorama ? 'Head tracking look sensitivity' : 'Head tracking parallax sensitivity'}
                    />
                  </label>

                  {/*
                    Display calibration.

                    Without it the window is self-consistent but not physical: the
                    parallax assumes the screen subtends exactly the virtual
                    camera's field of view, so a 13" laptop and a 27" monitor move
                    the scene by the same amount for the same head movement — wrong
                    by a factor of two between those two. There is no browser API
                    for physical display size (the CSS `mm` unit is defined as
                    96/25.4 px, i.e. a fiction), so the one number nobody has to
                    look up is the one we ask for: the diagonal printed on the box.
                  */}
                  {!onClosePanorama && <div className="viewer-diagonal">
                    <label className="block">
                      <span className="flex items-baseline justify-between text-gray-400">
                        <span>Screen size</span>
                        <span
                          className={calibrationBadge.tone}
                          title={calibrationBadge.title}
                        >
                          {calibrationBadge.text}
                        </span>
                      </span>
                      <span className="mt-1 flex items-center gap-2">
                        <input
                          type="number"
                          inputMode="decimal"
                          min={MIN_DIAGONAL_INCHES}
                          max={MAX_DIAGONAL_INCHES}
                          step="any"
                          value={diagonalDraft}
                          onChange={(e) => commitDiagonal(e.target.value)}
                          placeholder="27"
                          aria-label="Display diagonal in inches"
                          aria-invalid={draftInvalid || undefined}
                          aria-describedby={`${panelId}-diagonal-help`}
                          className={`w-20 rounded border bg-gray-800 px-2 py-1 tabular-nums text-gray-100 ${
                            draftInvalid ? 'border-red-500' : 'border-gray-700'
                          }`}
                        />
                        <span className="text-gray-400">inch diagonal</span>
                      </span>
                    </label>

                    {draftInvalid ? (
                      <p role="alert" id={`${panelId}-diagonal-help`} className="viewer-camera-note">
                        Enter a diagonal between {MIN_DIAGONAL_INCHES} and {MAX_DIAGONAL_INCHES} inches.
                        Until then the window uses relative parallax.
                      </p>
                    ) : (
                      <p id={`${panelId}-diagonal-help`} className="viewer-camera-note">
                        {calibrated
                          ? 'Face the centre of the photo and choose Recentre.'
                          : 'Optional. Enter your display size for calibrated depth.'}
                      </p>
                    )}
                    {calibrated && tracker?.calibrateDistance && (
                      <div className="viewer-distance">
                        <label htmlFor={`${panelId}-distance`}>Eye to screen</label>
                        <span className="flex flex-wrap items-center gap-2 mt-1">
                          <input id={`${panelId}-distance`} type="number" inputMode="decimal"
                            min={15} max={400} step="any" placeholder={measuredCm ? String(measuredCm) : "—"} value={distanceDraft}
                            aria-label="Eye to screen distance in centimetres"
                            aria-describedby={`${panelId}-distance-help`}
                            aria-invalid={(!!distanceDraft && !validDistance) || undefined}
                            className="w-20 rounded border px-2 py-1 tabular-nums"
                            onChange={event => setDistanceDraft(event.target.value)} />
                          <span>cm</span>
                          <button type="button" className="postcard-secondary"
                            disabled={status !== 'tracking' || !validDistance}
                            onClick={() => {
                              tracker.calibrateDistance?.(distanceCm / 100);
                              setDistanceDraft('');
                            }}>Set at 1×</button>
                        </span>
                        <p id={`${panelId}-distance-help`} className="viewer-camera-note" aria-live="polite">
                          {distanceDraft && !validDistance ? 'Enter 15 to 400 cm.'
                            : snapshot.measuredDistanceM
                              ? `Set at ${measuredCm} cm for this camera session.`
                              : 'Estimated. For a closer match, measure straight to the screen and hold still as you set it.'}
                        </p>
                        {snapshot.measuredDistanceM && (
                          <button type="button" className="postcard-secondary" disabled={status !== 'tracking'}
                            onClick={() => tracker.calibrateDistance?.(null)}>Use estimate at 1×</button>
                        )}
                      </div>
                    )}
                  </div>}
                </details>
              )}
              {!cameraError && <p className="viewer-camera-note">
                <ShieldCheck size={15} aria-hidden="true" />
                <span>Video stays on this device.{!snapshot.selfHosted && ' The tracker downloads on first use.'}</span>
              </p>}
            </section>
          )}
          {fullscreenError && (
            <p role="alert" className="mt-2 text-amber-300">Fullscreen is unavailable here. You can keep using this window.</p>
          )}
        </div>
      )}
    </header>
  );
};

export default TopBar;
