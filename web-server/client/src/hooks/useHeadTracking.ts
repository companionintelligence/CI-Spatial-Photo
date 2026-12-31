import { useCallback, useEffect, useRef, useState } from 'react';
// Keep MediaPipe off the startup path. Only enable it after a camera request.
import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import { OneEuroFilter } from '../utils/oneEuroFilter';
import { estimateHeadPose, measuredHFovDeg } from '../utils/headPose';
import { MEDIAPIPE_TASKS_VISION_VERSION, resolveHeadTrackingAssets, HeadTrackingAssets } from '../utils/headTrackingConfig';

/**
 * Webcam head tracking for the magic-window viewer.
 *
 * The single most important thing about this file is what it does NOT do: it
 * does not put the head pose in React state. The previous version called
 * `setHeadPosition` once per webcam frame, which re-rendered App, TopBar and
 * SplatViewer 30-60 times a second — reconciling the entire control panel,
 * the gallery and the tab strip — purely so that a `useEffect` downstream could
 * write three floats onto a THREE camera. Everything that consumes the pose
 * already runs its own rAF loop (the renderer, the preview canvas), so the pose
 * is published by MUTATING one long-lived object, `HeadTracking.pose`, whose
 * identity never changes.
 *
 * React is still involved, but only for things that actually change at human
 * speed: the status ("starting", "tracking", "camera blocked") and the
 * sensitivity value. Those go through `subscribe`/`getSnapshot` so a consumer
 * can pick them up with `useSyncExternalStore` and re-render at most a handful
 * of times per session.
 *
 * A consequence worth stating plainly, because it is what keeps `App.tsx`
 * unchanged: the value this hook returns as `headPosition` is that stable
 * handle, not a per-frame snapshot. Passing it down as a prop is free.
 */

/** Coarse state machine, driven to the UI. One string covers every user-visible case. */
export type HeadTrackingStatus =
  /** XR is off. Nothing has been loaded and no camera has been requested. */
  | 'off'
  /** Camera permission and/or the landmark model are being acquired. */
  | 'starting'
  /** Running, but no face in frame. */
  | 'searching'
  /** Running and locked on. */
  | 'tracking'
  /** The user (or a policy) refused the camera. Recoverable only by the user. */
  | 'denied'
  /** No camera, no secure context, or the model failed to load. */
  | 'unavailable';

/**
 * The live head pose. This object is MUTATED IN PLACE every frame; never store
 * a reference to it expecting a snapshot, and never use it as a React
 * dependency (its identity is deliberately constant).
 *
 * `x`, `y` and `z` are display-independent on purpose — this hook has no idea
 * how large the monitor is or how large the scene is. See `mapHeadPoseToEye`.
 */
export interface HeadPose {
  /** Offset to the viewer's right of the calibration point, in units of the calibrated distance. */
  x: number;
  /** Offset above the calibration point, same units. */
  y: number;
  /** Current distance / calibrated distance. 1 at the calibration pose, <1 leaning in. */
  z: number;
  /** False when no face was detected recently. Consumers should fade out, not freeze. */
  tracking: boolean;
  /** Eye midpoint in the raw (unmirrored) camera image, 0..1. For the preview overlay only. */
  imageX: number;
  imageY: number;
  /** Absolute estimated distance from the webcam, in metres. Diagnostic. */
  distanceMeters: number;
  /** `performance.now()` of the last successful detection. */
  updatedAt: number;
}

/** The slice of state that belongs in React. Immutable; replaced, never mutated. */
export interface HeadTrackingSnapshot {
  status: HeadTrackingStatus;
  /** Human-readable detail for error states. Null when there is nothing to say. */
  message: string | null;
  sensitivity: number;
  /** Last measured neutral distance for this camera session only. */
  measuredDistanceM?: number | null;
  /** Whether the model and WASM came from this origin rather than a public CDN. */
  selfHosted: boolean;
}

export interface HeadTracking {
  /** Mutated in place at camera framerate. */
  readonly pose: HeadPose;
  /** Physically faithful at 1. Read every frame by the viewer. */
  readonly sensitivity: number;
  /** Stable references, safe to hand straight to `useSyncExternalStore`. */
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => HeadTrackingSnapshot;
  /** Try the camera again after a recoverable failure. */
  retry?: () => void;
  /** Treat wherever the head is now as dead centre, at the reference distance. */
  recenter: () => void;
  /** Apply a measured distance at the current pose, or return to automatic estimation. */
  calibrateDistance?: (metres: number | null) => void;
  setSensitivity: (value: number) => void;
}

export interface HeadTrackingOptions {
  /** Starting parallax gain. 1 is physically correct; see `mapHeadPoseToEye`. */
  initialSensitivity?: number;
  /** Override the assumed webcam horizontal FOV (degrees) used for the distance estimate. */
  cameraHFovDeg?: number;
}

export const MIN_SENSITIVITY = 0.25;
export const MAX_SENSITIVITY = 3;

/**
 * Slightly above physically faithful. At 1.0 the parallax is correct but small:
 * people barely move their head in front of a laptop (a 10 cm sweep at a 55 cm
 * viewing distance is about 10 degrees), and the illusion needs to be legible
 * before it can be believed. 1.5 keeps the geometry honest at the centre — the
 * neutral pose is still exactly the orbit view — and exaggerates the excursion.
 */
const DEFAULT_SENSITIVITY = 1.5;

/**
 * How long a face may be missing before the UI says so. A single dropped
 * detection is routine (blink, motion blur, a hand across the frame); flipping
 * the badge on every one of them turns a status line into a strobe.
 */
const LOST_FACE_MS = 350;

/**
 * 1€ filter tuning. Lateral and depth are in metres, so `beta` is in Hz per
 * (metre/second).
 *
 * These are not guesses: `oneEuroFilter.test.ts` runs this exact pair against a
 * synthetic 0.5 m/s head sweep carrying +/-1.5 mm of landmark noise. At
 * minCutoff 1.2 / beta 16 the filter removes ~82% of the jitter of a still head
 * and trails a moving one by ~11 mm — where a fixed-alpha smoother tuned to the
 * SAME jitter rejection trails by ~53 mm. Raising beta further keeps buying lag
 * back for almost no jitter, but past this point the residual is smaller than
 * the landmark noise floor, so it is buying nothing real.
 *
 * Depth is filtered a little harder: the distance estimate comes from a ~40
 * pixel eye span and inherits that quantization directly, and depth error shows
 * up as the whole scene breathing rather than as a lateral wobble.
 */
const LATERAL_FILTER = { minCutoff: 1.2, beta: 16, dCutoff: 1.0 };
const DEPTH_FILTER = { minCutoff: 0.8, beta: 12, dCutoff: 1.0 };
/** The preview reticle. Image units, so the speeds — and therefore beta — are much smaller. */
const IMAGE_FILTER = { minCutoff: 2.0, beta: 4, dCutoff: 1.0 };

const NEUTRAL_POSE: HeadPose = {
  x: 0,
  y: 0,
  z: 1,
  tracking: false,
  imageX: 0.5,
  imageY: 0.5,
  distanceMeters: 0,
  updatedAt: 0,
};

class HeadTrackingController implements HeadTracking {
  readonly pose: HeadPose = { ...NEUTRAL_POSE };

  private snapshot: HeadTrackingSnapshot;
  private listeners = new Set<() => void>();

  private readonly filterX = new OneEuroFilter(LATERAL_FILTER);
  private readonly filterY = new OneEuroFilter(LATERAL_FILTER);
  private readonly filterD = new OneEuroFilter(DEPTH_FILTER);
  private readonly filterImageX = new OneEuroFilter(IMAGE_FILTER);
  private readonly filterImageY = new OneEuroFilter(IMAGE_FILTER);

  /** Null until the first good detection after enabling or after `recenter()`. */
  private calibration: { x: number; y: number; distance: number } | null = null;
  private lastSeenAt = 0;
  private readonly filterSpan = new OneEuroFilter(DEPTH_FILTER);
  private lastSpan = 0;
  measuredHFov?: number;

  constructor(sensitivity: number, selfHosted: boolean) {
    this.snapshot = {
      status: 'off',
      message: null,
      sensitivity: clampSensitivity(sensitivity),
      selfHosted,
    };
    // Bound once: `useSyncExternalStore` resubscribes whenever the identity of
    // `subscribe` changes, and an unstable getSnapshot is an infinite loop.
    this.subscribe = this.subscribe.bind(this);
    this.getSnapshot = this.getSnapshot.bind(this);
    this.recenter = this.recenter.bind(this);
    this.setSensitivity = this.setSensitivity.bind(this);
  }

  get sensitivity(): number {
    return this.snapshot.sensitivity;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): HeadTrackingSnapshot {
    return this.snapshot;
  }

  retry?: () => void;

  private patch(next: Partial<HeadTrackingSnapshot>): void {
    let changed = false;
    for (const key of Object.keys(next) as (keyof HeadTrackingSnapshot)[]) {
      if (next[key] !== undefined && this.snapshot[key] !== next[key]) changed = true;
    }
    if (!changed) return;
    this.snapshot = { ...this.snapshot, ...next };
    this.listeners.forEach((l) => l());
  }

  setStatus(status: HeadTrackingStatus, message: string | null = null): void {
    this.patch({ status, message });
  }

  setSensitivity(value: number): void {
    this.patch({ sensitivity: clampSensitivity(value) });
  }

  /**
   * Re-zero the tracker. Deliberately does NOT reset the smoothing filters: the
   * user is sitting still when they press this, so the filtered estimate is the
   * best available reading of where "centre" is, and reusing it means the view
   * settles instantly instead of drifting into place over the next second.
   */
  recenter(): void {
    this.calibration = null;
  }

  calibrateDistance = (metres: number | null): void => {
    if (!this.pose.tracking || !this.lastSpan) return;
    if (metres !== null && !(metres >= 0.15 && metres <= 4)) return;
    this.measuredHFov = metres === null ? undefined : measuredHFovDeg(this.lastSpan, metres);
    // Any of the old filtered coordinates may have hit the previous depth cap.
    this.resetPositionFilters();
    this.recenter();
    this.patch({ measuredDistanceM: metres, sensitivity: 1 });
  };

  /** Called on every detection that produced a usable pose. */
  publish(raw: {
    span: number;
    xMeters: number;
    yMeters: number;
    distanceMeters: number;
    imageX: number;
    imageY: number;
  }, nowMs: number): void {
    const t = nowMs / 1000;
    const x = this.filterX.filter(raw.xMeters, t);
    const y = this.filterY.filter(raw.yMeters, t);
    this.lastSpan = this.filterSpan.filter(raw.span, t);
    const d = this.filterD.filter(raw.distanceMeters, t);

    if (!this.calibration) {
      this.calibration = { x, y, distance: Math.max(d, 0.1) };
    }
    const cal = this.calibration;

    this.pose.x = (x - cal.x) / cal.distance;
    this.pose.y = (y - cal.y) / cal.distance;
    this.pose.z = d / cal.distance;
    this.pose.imageX = this.filterImageX.filter(raw.imageX, t);
    this.pose.imageY = this.filterImageY.filter(raw.imageY, t);
    this.pose.distanceMeters = d;
    this.pose.tracking = true;
    this.pose.updatedAt = nowMs;

    this.lastSeenAt = nowMs;
    if (this.snapshot.status === 'searching' || this.snapshot.status === 'starting') {
      this.setStatus('tracking');
    }
  }

  /** Called on every detection that found nothing. */
  missed(nowMs: number): void {
    if (this.lastSeenAt === 0) this.lastSeenAt = nowMs;
    if (nowMs - this.lastSeenAt < LOST_FACE_MS) return;

    if (this.pose.tracking) {
      this.pose.tracking = false;
      // Drop the smoothing history with the face. Keeping it means the first
      // frame after re-acquisition is blended against a pose from before you
      // left the frame, and the window sweeps across the room to catch up.
      this.resetPositionFilters();
      this.filterSpan.reset();
      this.filterImageX.reset();
      this.filterImageY.reset();
    }
    if (this.snapshot.status === 'tracking' || this.snapshot.status === 'starting') {
      this.setStatus('searching');
    }
  }

  private resetPositionFilters(): void {
    this.filterX.reset();
    this.filterY.reset();
    this.filterD.reset();
  }

  resetFrame(): void {
    Object.assign(this.pose, NEUTRAL_POSE);
    this.resetPositionFilters();
    this.filterSpan.reset();
    this.filterImageX.reset();
    this.filterImageY.reset();
    this.calibration = null;
    this.lastSeenAt = 0;
    this.measuredHFov = undefined;
    this.lastSpan = 0;
    this.patch({ measuredDistanceM: null });
  }

  reset(): void {
    this.resetFrame();
    this.setStatus('off', null);
  }
}

const clampSensitivity = (v: number) =>
  Number.isFinite(v) ? Math.min(Math.max(v, MIN_SENSITIVITY), MAX_SENSITIVITY) : DEFAULT_SENSITIVITY;

/** Turn whatever `getUserMedia`/MediaPipe threw into something a person can act on. */
const describeFailure = (err: unknown): { status: 'denied' | 'unavailable'; message: string } => {
  const name = (err as { name?: string })?.name || '';
  const detail = (err as { message?: string })?.message || String(err);

  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return {
      status: 'denied',
      message: 'Camera access was blocked. Allow camera access in your browser or device settings, then try again.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return { status: 'unavailable', message: 'No camera was found on this device.' };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return { status: 'unavailable', message: 'The camera is already in use by another application.' };
  }
  return { status: 'unavailable', message: detail };
};

const NO_FRAME_TIMEOUT_MS = 6000;
const MODEL_START_TIMEOUT_MS = 30000;
const INFERENCE_ERROR_LIMIT = 3;
// Some WebViews return empty GPU results indefinitely without throwing.
// Count fresh frames only, and never change delegate on ordinary face loss.
const INITIAL_SEARCH_MS = 2500;
const INITIAL_SEARCH_FRAMES = 12;

const createLandmarker = async (assets: HeadTrackingAssets, delegate = assets.delegate) => {
  // MediaPipe resolves its worker scripts at runtime. Serve its ES module beside
  // the matching WASM so webpack never turns those URLs into a module search.
  const { FaceLandmarker, FilesetResolver }: typeof import('@mediapipe/tasks-vision') =
    process.env.NODE_ENV === 'production'
      ? await import(/* webpackIgnore: true */ `/static/mediapipe/${MEDIAPIPE_TASKS_VISION_VERSION}/vision.js`)
      : await import('@mediapipe/tasks-vision');
  const vision = await FilesetResolver.forVisionTasks(assets.wasmBase);
  return FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: assets.modelUrl, delegate },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
};

export const useHeadTracking = (enabled: boolean, options: HeadTrackingOptions = {}) => {
  const { initialSensitivity = DEFAULT_SENSITIVITY, cameraHFovDeg } = options;

  const assetsRef = useRef<HeadTrackingAssets>();
  if (!assetsRef.current) assetsRef.current = resolveHeadTrackingAssets();

  const controllerRef = useRef<HeadTrackingController>();
  if (!controllerRef.current) {
    controllerRef.current = new HeadTrackingController(
      initialSensitivity,
      assetsRef.current.selfHosted,
    );
  }
  const controller = controllerRef.current;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  if (!controller.retry) controller.retry = () => setAttempt((previous) => previous + 1);

  const startSession = useCallback(() => {
    const assets = assetsRef.current as HeadTrackingAssets;
    let delegate = assets.delegate;
    let stopped = false;
    let stream: MediaStream | null = null;
    let track: MediaStreamTrack | undefined;
    let landmarker: FaceLandmarker | null = null;
    let video: HTMLVideoElement | null = null;
    let raf = 0;
    let modelTimer = 0;
    let lastFrameAt = 0;
    let lastVideoTime = -1;
    let lastAspect = 0;
    let lastTimestamp = 0;
    let consecutiveErrors = 0;
    let firstFrame: number | undefined;
    let initialFrames = 0;
    let foundFace = false;

    const disposeLandmarker = () => {
      const previous = landmarker;
      landmarker = null;
      try { previous?.close(); } catch { /* A lost GPU context may already be disposed. */ }
    };

    const stop = () => {
      stopped = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(modelTimer);
      track?.removeEventListener('ended', onCameraEnded);
      if (video) {
        video.pause();
        video.srcObject = null;
        video.remove();
      }
      if (videoRef.current === video) videoRef.current = null;
      stream?.getTracks().forEach((item) => item.stop());
      stream = null;
      disposeLandmarker();
    };

    const fail = (status: 'denied' | 'unavailable', message: string) => {
      if (stopped) return;
      stop();
      controller.reset();
      controller.setStatus(status, message);
    };
    const onCameraEnded = () => fail('unavailable', 'The camera disconnected. Check it and try again.');

    async function playVideo() {
      try {
        await video?.play();
      } catch {
        fail('unavailable', 'The camera opened but video playback did not start. Try the camera again.');
      }
    }

    const loadModel = async () => {
      controller.setStatus('starting', 'Loading the face tracker…');
      modelTimer = window.setTimeout(() => {
        fail('unavailable', 'The face tracker took too long to load. Check your connection and try again.');
      }, MODEL_START_TIMEOUT_MS);
      try {
        let next: FaceLandmarker;
        try {
          next = await createLandmarker(assets, delegate);
        } catch (error) {
          if (stopped || delegate === 'CPU') throw error;
          delegate = 'CPU';
          next = await createLandmarker(assets, delegate);
        }
        if (stopped) {
          next.close();
          return;
        }
        landmarker = next;
        consecutiveErrors = 0;
        lastFrameAt = performance.now();
        controller.setStatus('starting', 'Waiting for camera video…');
        raf = requestAnimationFrame(loop);
      } catch {
        fail('unavailable', 'The face tracker could not load. Check your connection and try again.');
      } finally {
        window.clearTimeout(modelTimer);
      }
    };

    const switchToCpu = () => {
      cancelAnimationFrame(raf);
      disposeLandmarker();
      controller.reset();
      delegate = 'CPU';
      void loadModel();
    };

    function loop() {
      if (stopped || !video || !landmarker) return;
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;

      const now = performance.now();
      const hasFrame = !track?.muted && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0 &&
        video.currentTime !== lastVideoTime;
      if (!hasFrame) {
        // A muted or stalled camera can leave a good last pose on screen.
        // Use the same grace period as a face leaving a live video.
        if (controller.pose.tracking) controller.missed(now);
        if (now - lastFrameAt >= NO_FRAME_TIMEOUT_MS) {
          fail('unavailable', 'The camera stopped sending video. Close any other app using it and try again.');
        }
        return;
      }
      lastFrameAt = now;
      lastVideoTime = video.currentTime;
      // The camera and the animation loop run at different rates. Detect once per frame.
      lastTimestamp = Math.max(now, lastTimestamp + 1);

      // Rotation or a camera crop changes the coordinate system. Do not
      // smooth across it or keep a distance measured against the old lens.
      const aspect = video.videoWidth / video.videoHeight;
      if (lastAspect && lastAspect !== aspect) {
        controller.resetFrame();
        controller.setStatus('searching');
      }
      lastAspect = aspect;
      let landmarks;
      try {
        landmarks = landmarker.detectForVideo(video, lastTimestamp).faceLandmarks?.[0];
        consecutiveErrors = 0;
      } catch {
        if (++consecutiveErrors < INFERENCE_ERROR_LIMIT) return;
        if (delegate === 'GPU') switchToCpu();
        else fail('unavailable', 'Face tracking stopped while processing video. Try the camera again.');
        return;
      }

      if (controller.getSnapshot().status === 'starting') controller.setStatus('searching');
      const pose = estimateHeadPose(landmarks, {
        aspect,
        cameraHFovDeg: controller.measuredHFov ?? cameraHFovDeg,
      });
      if (pose) {
        foundFace = true;
        controller.publish(pose, now);
      } else {
        controller.missed(now);
        if (delegate === 'GPU' && !foundFace) {
          firstFrame ??= now;
          if (++initialFrames >= INITIAL_SEARCH_FRAMES && now - firstFrame >= INITIAL_SEARCH_MS) {
            switchToCpu();
          }
        }
      }
    }

    const start = async () => {
      controller.setStatus('starting', 'Waiting for camera access…');
      if (!navigator.mediaDevices?.getUserMedia) {
        fail('unavailable', window.isSecureContext === false
          ? 'Camera access needs HTTPS or localhost. Open this memory through a secure address to use Magic Window.'
          : 'This browser does not provide camera access. Try a browser with camera support.');
        return;
      }
      try {
        const incoming = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 30 },
            facingMode: { ideal: 'user' },
          },
          audio: false,
        });
        if (stopped) {
          incoming.getTracks().forEach((item) => item.stop());
          return;
        }
        stream = incoming;
        track = stream.getVideoTracks()[0];
        if (!track || track.readyState === 'ended') {
          onCameraEnded();
          return;
        }
        if (track.getSettings?.().facingMode === 'environment') {
          fail('unavailable', 'Magic Window needs a camera facing you. Select a front camera and try again.');
          return;
        }
        track.addEventListener('ended', onCameraEnded);

        // WebKit can suspend video elements that are detached or display:none.
        video = document.createElement('video');
        video.className = 'viewer-camera-source';
        video.setAttribute('aria-hidden', 'true');
        video.setAttribute('playsinline', '');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        document.body.append(video);
        videoRef.current = video;
        // The frame watchdog covers play() promises that hang without settling.
        void playVideo();
        await loadModel();
      } catch (error) {
        const { status, message } = describeFailure(error);
        fail(status, message);
      }
    };

    void start();
    return () => {
      stop();
      controller.reset();
    };
  }, [controller, cameraHFovDeg]);

  useEffect(() => {
    if (!enabled) return;
    let away = false;
    let release: (() => void) | undefined;
    const syncVisibility = () => {
      // A failed request needs explicit retry, even after a tab switch.
      const { status } = controller.getSnapshot();
      if (status === 'denied' || status === 'unavailable') return;
      if (away || document.hidden) {
        // A mobile WebView can freeze before React runs an effect cleanup.
        // Stop in the event itself, including any pending camera acquisition.
        release?.();
        release = undefined;
      } else {
        release ??= startSession();
      }
    };
    // The back/forward cache can suspend a page before document.hidden changes.
    const leave = () => { away = true; syncVisibility(); };
    const resume = () => { away = false; syncVisibility(); };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', resume);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', resume);
      release?.();
    };
  }, [enabled, attempt, controller, startSession]);

  return {
    /** The live handle. Stable for the lifetime of the component. */
    headTracking: controller as HeadTracking,
    /**
     * Legacy alias. `App.tsx` destructures `headPosition` and passes it to both
     * TopBar and SplatViewer; it is the same handle, and because its identity
     * never changes, threading it through props costs nothing. Prefer
     * `headTracking` in new code.
     */
    headPosition: controller as HeadTracking,
    videoRef,
  };
};
