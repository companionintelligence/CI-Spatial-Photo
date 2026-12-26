import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Eye, Settings, X, Crosshair, Server, ChevronLeft, PanelTopClose, PanelTopOpen, Maximize, Minimize, Ellipsis, Globe } from 'lucide-react';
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
  searching: { label: 'Looking for your face', dot: 'bg-amber-400' },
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
  const [offerFullscreen, setOfferFullscreen] = useState(true);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [adjustmentsOpen, setAdjustmentsOpen] = useState(false);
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
        setOfferFullscreen(false);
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
      setOfferFullscreen(true);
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
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let animationId = 0;
    const draw = () => {
      animationId = requestAnimationFrame(draw);
      const video = videoRef.current;

      if (!video || video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
        ctx.fillStyle = '#0c1018';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        return;
      }

      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const width = video.videoWidth * scale;
      const height = video.videoHeight * scale;
      const left = (canvas.width - width) / 2;
      const top = (canvas.height - height) / 2;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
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

  /*
    Calibration is necessary for 1:1 but not sufficient, and saying otherwise
    was this badge committing the exact sin it was written to prevent.

    `mapHeadPoseToEye` multiplies the lateral terms by `sensitivity * blend`,
    and the Parallax slider ships at 1.5x by default (DEFAULT_SENSITIVITY) —
    chosen because exaggerated parallax reads better on a first encounter. So a
    user who measures their monitor, types 27, and never touches the slider was
    shown "calibrated 1:1" over a view moving half again as far as their head.

    Three states, because there are three: no measurement; measured and
    faithful; measured but deliberately exaggerated. The third is a legitimate
    place to be — it just is not 1:1, and the badge is the only thing on screen
    that claims otherwise. Tolerance is 0.005 because the slider's own readout
    is 2dp, so anything that displays as "1.00x" must not contradict the badge.
  */
  const trueToLife = Math.abs(snapshot.sensitivity - 1) < 0.005;
  const calibrationBadge = !calibrated
    ? { text: 'relative', tone: 'text-gray-400', title: 'Uses estimated screen size' }
    : trueToLife
      ? { text: 'calibrated 1:1', tone: 'text-emerald-300', title: 'Uses your screen measurement and the camera distance estimate' }
      : {
          text: `calibrated, ${snapshot.sensitivity.toFixed(2)}x`,
          tone: 'text-amber-300',
          title: `Measured against your display, then exaggerated ${snapshot.sensitivity.toFixed(2)}x by the Parallax slider. Set it to 1.00x for true to life.`,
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

  const fullscreenAction = (
    <button type="button" onClick={toggleFullscreen} className={PANEL_ACTION}>
      {fullscreen ? <Minimize size={14} aria-hidden="true" /> : <Maximize size={14} aria-hidden="true" />}
      {fullscreen ? 'Exit fullscreen' : 'Go fullscreen'}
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
          {collapsedStatus && <>
            <span className={`absolute right-1 top-1 h-2 w-2 rounded-full ${statusUi.dot}`} aria-hidden="true" />
            <span className="sr-only" role="status" id={`${panelId}-compact-status`}>{collapsedStatus}</span>
          </>}
        </button>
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
                aria-describedby={activePanel === 'tracking' ? `${panelId}-camera-state` : undefined}
                aria-controls={activePanel === 'tracking' ? panelId : undefined}
                className={`viewer-tracking ${DOCK_BUTTON} ${isXREnabled && !cameraError ? 'text-primary-300' : ''}`}
                title={isXREnabled ? 'Head tracking settings' : 'Use the front camera for head tracking'}
              >
                <Eye size={19} aria-hidden="true" />
                <span className="viewer-tracking-label">Magic Window</span>
                {isXREnabled && (
                  <span className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${statusUi.dot}`} aria-hidden="true" />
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
        <div id={panelId} className="viewer-popover pointer-events-auto absolute left-0 top-full mt-2 overflow-y-auto rounded-xl border border-gray-700 bg-ground p-3 text-xs shadow-xl">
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
            <section aria-label="Magic Window settings" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Magic Window</h2>
                <button type="button" onClick={() => { setIsXREnabled(false); closePanel(); }} className={PANEL_ACTION}>
                  Turn off
                </button>
              </div>
              <div className="flex items-center gap-3 rounded-lg border border-gray-700 px-2.5 py-2">
                {showPreview && (
                  <canvas ref={previewCanvasRef} data-testid="camera-preview" width={160} height={120} className="h-auto w-24 shrink-0 rounded-md bg-gray-800" aria-hidden="true" />
                )}
                <div className="min-w-0 space-y-1">
                  <p id={`${panelId}-camera-state`} className="flex items-center gap-2 font-semibold text-gray-100" role="status">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${statusUi.dot}`} aria-hidden="true" />
                    {statusUi.label}
                  </p>
                  {snapshot.message ? (
                    <p className={cameraError ? 'text-red-300' : 'text-gray-300'} role={cameraError ? 'alert' : undefined}>
                      {snapshot.message}
                    </p>
                  ) : (
                    <p className="text-gray-400">
                      {status === 'tracking' ? 'Lean gently to look around.' : 'Face the front camera in even light.'}
                    </p>
                  )}
                </div>
              </div>

              {fullscreenAvailable && !fullscreen && offerFullscreen && !cameraError && (
                <div className="space-y-2 rounded-md border border-gray-700 p-2">
                  <p className="text-gray-300">Use the full display for the clearest window effect.</p>
                  <div className="flex flex-wrap gap-2">
                    {fullscreenAction}
                    <button type="button" onClick={() => setOfferFullscreen(false)} className={PANEL_ACTION}>
                      Keep windowed
                    </button>
                  </div>
                </div>
              )}
              {fullscreen && fullscreenAvailable && <div>{fullscreenAction}</div>}
              {!fullscreenAvailable && !cameraError && (
                <p className="text-gray-300">This browser uses the available display area.</p>
              )}
              <div className="flex flex-wrap gap-2">
                {cameraError && tracker?.retry && window.isSecureContext !== false && (
                  <button type="button" onClick={tracker.retry} className={PANEL_ACTION}>Retry camera</button>
                )}
              <button
                type="button"
                onClick={() => tracker?.recenter()}
                disabled={!tracker || status !== 'tracking'}
                className={`${PANEL_ACTION} disabled:cursor-not-allowed disabled:opacity-50`}
                title="Treat your current head position as the centre of the window"
              >
                <Crosshair size={14} aria-hidden="true" />
                Recentre
              </button>

              </div>

              {!cameraError && (
                <details open={adjustmentsOpen} onToggle={(event) => setAdjustmentsOpen(event.currentTarget.open)} className="space-y-2 border-t border-gray-700 pt-2">
                  <summary className="cursor-pointer font-semibold text-gray-200">
                    {onClosePanorama ? 'Adjust look sensitivity' : 'Adjust parallax and screen size'}
                  </summary>
                  <label className="block">
                    <span className="flex items-baseline justify-between text-gray-400">
                      {/*
                        Named, and the neutral value called out, because 1.00x is
                        not an arbitrary midpoint — it is the physically faithful
                        projection. Anything above it is a deliberate exaggeration.
                      */}
                      <span>{onClosePanorama ? 'Look sensitivity' : 'Parallax'}</span>
                      <span className="tabular-nums text-gray-300" title={onClosePanorama ? undefined : '1.00x is true to life'}>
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
                      className="mt-1 w-full accent-primary-500"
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
                  {!onClosePanorama && <div className="border-t border-gray-800 pt-2">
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
                          step={0.5}
                          value={diagonalDraft}
                          onChange={(e) => commitDiagonal(e.target.value)}
                          placeholder="27"
                          aria-label="Display diagonal in inches"
                          aria-invalid={draftInvalid || undefined}
                          className={`w-20 rounded border bg-gray-800 px-2 py-1 tabular-nums text-gray-100 ${
                            draftInvalid ? 'border-red-500' : 'border-gray-700'
                          }`}
                        />
                        <span className="text-gray-400">inch diagonal</span>
                      </span>
                    </label>

                    {draftInvalid ? (
                      <p role="alert" className="mt-1.5 text-[11px] leading-snug text-red-300">
                        Enter a diagonal between {MIN_DIAGONAL_INCHES} and {MAX_DIAGONAL_INCHES} inches.
                        Until then the window uses relative parallax.
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[11px] leading-snug text-gray-400">
                        {calibrated
                          ? 'Measured for this display. Recentre while looking at the middle of the canvas.'
                          : 'Optional. Without it the parallax is proportional rather than life-sized.'}
                      </p>
                    )}
                  </div>}
                </details>
              )}
              <p className="text-[11px] leading-snug text-gray-400">
                {snapshot.selfHosted
                  ? 'Tracking runs on this device. Model served from this host.'
                  : 'Tracking runs on this device; no video is uploaded. The model is fetched from a CDN on first use.'}
              </p>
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
