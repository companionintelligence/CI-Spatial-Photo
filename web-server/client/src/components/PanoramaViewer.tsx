import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import * as THREE from 'three';
import type { SceneView } from '../api';
import { captureSceneCover, DEFAULT_VIEW, SceneControls } from '../postcards';
import type { HeadTracking } from '../hooks/useHeadTracking';
import { computeOffAxisFrustum, makeOffAxisProjection, mapHeadPoseToEye } from '../utils/magicWindow';
import { createPanoramaHeadset } from '../utils/panoramaHeadset';

interface Props {
  file: File;
  tracking: HeadTracking | null;
  onReady: (ready: boolean) => void;
  opening?: SceneView;
  controlsRef?: React.MutableRefObject<SceneControls | null>;
}

type ViewState = { status: 'loading' } | { status: 'ready' } | { status: 'error'; message: string };
type Look = { yaw: number; pitch: number };
type HdrImage = {
  width: number;
  height: number;
  data: Uint16Array | Float32Array;
  type: THREE.TextureDataType;
  format: THREE.PixelFormat;
  colorSpace: string;
  flipY: boolean;
};

const MAX_PITCH = Math.PI / 2 - 0.002;
const LOOK_STEP = Math.PI / 12;
const WINDOW_DISTANCE = 1;
const NEAR = 0.05;
const FAR = 10;

function pan(look: Look, yaw: number, pitch: number) {
  look.yaw = THREE.MathUtils.euclideanModulo(look.yaw + yaw + Math.PI, Math.PI * 2) - Math.PI;
  look.pitch = THREE.MathUtils.clamp(look.pitch + pitch, -MAX_PITCH, MAX_PITCH);
}

function decodeHdr(file: File, signal: AbortSignal): Promise<HdrImage> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../utils/panoramaDecode.worker.ts', import.meta.url));
    const stop = () => {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      stop();
      reject(new DOMException('360° photo load stopped', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<HdrImage | null>) => {
      stop();
      if (data) resolve(data);
      else reject(new Error('Could not decode the HDR panorama'));
    };
    worker.onerror = (error) => {
      stop();
      reject(error);
    };
    worker.postMessage(file);
  });
}

async function loadTexture(file: File, signal: AbortSignal) {
  if (/\.(exr|hdr)$/i.test(file.name)) {
    const image = await decodeHdr(file, signal);
    const texture = new THREE.DataTexture(
      image.data, image.width, image.height, image.format, image.type,
    );
    texture.colorSpace = image.colorSpace;
    texture.flipY = image.flipY;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return { texture, hdr: true };
  }

  const url = URL.createObjectURL(file);
  try {
    const texture = await new THREE.TextureLoader().loadAsync(url);
    texture.colorSpace = THREE.SRGBColorSpace;
    return { texture, hdr: false };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function hdrExposure(texture: THREE.Texture): number {
  const pixels = (texture.image as { data: Uint16Array | Float32Array }).data;
  const halfFloat = pixels instanceof Uint16Array;
  const step = 4 * Math.max(1, Math.floor(pixels.length / 65536));
  const luminance: number[] = [];
  for (let offset = 0; offset < pixels.length; offset += step) {
    const red = halfFloat ? THREE.DataUtils.fromHalfFloat(pixels[offset]) : pixels[offset];
    const green = halfFloat ? THREE.DataUtils.fromHalfFloat(pixels[offset + 1]) : pixels[offset + 1];
    const blue = halfFloat ? THREE.DataUtils.fromHalfFloat(pixels[offset + 2]) : pixels[offset + 2];
    const value = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    if (Number.isFinite(value) && value >= 0) luminance.push(value);
  }
  luminance.sort((a, b) => a - b);
  const reference = luminance[Math.floor(luminance.length * 0.8)] || 1;
  return THREE.MathUtils.clamp(0.85 / reference, 0.005, 64);
}

export default function PanoramaViewer({ file, tracking, onReady, opening, controlsRef }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const start = useRef(opening ?? DEFAULT_VIEW);
  const look = useRef<Look>({ ...start.current });
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const tracker = useRef(tracking);
  const redraw = useRef(() => {});
  const [view, setView] = useState<ViewState>({ status: 'loading' });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    setView({ status: 'loading' });
    onReady(false);
    look.current = { ...start.current };

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false });
    } catch {
      setView({ status: 'error', message: 'This device could not start the 360° viewer.' });
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.toneMapping = THREE.ReinhardToneMapping;
    renderer.domElement.className = 'block h-full w-full';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    element.appendChild(renderer.domElement);

    const camera = new THREE.PerspectiveCamera(60, 1, NEAR, FAR);
    camera.rotation.order = 'YXZ';
    const scene = new THREE.Scene();
    // Look from the capture origin. The panorama covers the whole sky and has no depth samples.
    const sphere = new THREE.SphereGeometry(3, 64, 40).scale(-1, 1, 1).rotateY(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial();
    const sky = new THREE.Mesh(sphere, material);
    scene.add(sky);
    const headset = createPanoramaHeadset(renderer, scene, camera, sky, () => resize());

    let ready = false;
    let disposed = false;
    let frame = 0;
    let previousTime = 0;
    let blend = 0;
    let aspect = 1;
    let halfHeight = 1;
    const projection = camera.projectionMatrix;

    const fail = (message: string) => {
      ready = false;
      onReady(false);
      setView({ status: 'error', message });
    };

    const draw = (time: number) => {
      frame = 0;
      if (!ready || disposed || headset.isPresenting()) return;
      const { yaw, pitch } = look.current;
      camera.position.set(0, 0, 0);
      camera.rotation.set(pitch, yaw, 0);
      const head = tracker.current;
      const active = Boolean(head?.pose.tracking);
      const fadeStep = previousTime ? Math.min(1, (time - previousTime) / 250) : 1;
      previousTime = time;
      blend = THREE.MathUtils.clamp(blend + (active ? fadeStep : -fadeStep), 0, 1);
      const eye = head && blend > 0
        ? mapHeadPoseToEye({ pose: head.pose, windowDistance: WINDOW_DISTANCE, sensitivity: head.sensitivity, blend })
        : { x: 0, y: 0, z: WINDOW_DISTANCE };
      makeOffAxisProjection(computeOffAxisFrustum({
        halfWidth: halfHeight * aspect, halfHeight, eye, near: NEAR, far: FAR,
      }), projection);
      camera.projectionMatrixInverse.copy(projection).invert();
      renderer.render(scene, camera);
      if (active || blend > 0) requestDraw();
    };

    const requestDraw = () => {
      if (!frame && ready && !disposed) frame = window.requestAnimationFrame(draw);
    };

    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      aspect = width / height;
      // Keep a 90° diagonal field of view in portrait and landscape.
      halfHeight = WINDOW_DISTANCE / Math.hypot(1, aspect);
      if (!headset.isPresenting()) renderer.setSize(width, height, false);
      requestDraw();
    };

    redraw.current = requestDraw;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    const onContextLost = () => fail('Graphics paused. The viewer will resume if the device restores it.');
    const onContextRestored = () => {
      if (!material.map || disposed) return;
      ready = true;
      setView({ status: 'ready' });
      onReady(true);
      requestDraw();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    if (controlsRef) controlsRef.current = {
      readView: () => ({ ...look.current, zoom: 1 }),
      reset: () => { look.current = { ...start.current }; requestDraw(); },
      enterHeadset: () => headset.start(start.current.yaw),
      cover: () => {
        if (!ready || disposed) return Promise.reject(new Error('Wait for the panorama to finish loading.'));
        if (headset.isPresenting()) return Promise.reject(new Error('Exit headset view before saving a cover.'));
        renderer.render(scene, camera);
        return captureSceneCover(renderer.domElement);
      },
    };


    const controller = new AbortController();
    void loadTexture(file, controller.signal).then(({ texture, hdr }) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      const { width, height } = texture.image;
      if (!height || Math.abs(width / height - 2) > 0.025) {
        texture.dispose();
        fail('Choose a full equirectangular panorama with a 2:1 aspect ratio.');
        return;
      }
      if (Math.max(width, height) > renderer.capabilities.maxTextureSize) {
        texture.dispose();
        fail('This panorama exceeds the texture size supported by this device.');
        return;
      }
      if (hdr) renderer.toneMappingExposure = hdrExposure(texture);
      texture.wrapS = THREE.RepeatWrapping;
      material.toneMapped = hdr;
      material.map = texture;
      material.needsUpdate = true;
      ready = true;
      draw(performance.now());
      setView({ status: 'ready' });
      onReady(true);
    }).catch(() => {
      if (!disposed) fail('Could not open this 360° photo. Choose an EXR, HDR, JPEG, PNG, or WebP panorama.');
    });

    return () => {
      disposed = true;
      controller.abort();
      onReady(false);
      window.cancelAnimationFrame(frame);
      redraw.current = () => {};
      observer.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      if (controlsRef) controlsRef.current = null;
      headset.dispose();
      material.map?.dispose();
      material.dispose();
      sphere.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [file, onReady, controlsRef]);

  useEffect(() => {
    tracker.current = tracking;
    redraw.current();
    return tracking?.subscribe(() => redraw.current());
  }, [tracking]);

  const reset = () => {
    look.current = { ...start.current };
    redraw.current();
  };

  return (
    <section className="relative h-full w-full overflow-hidden bg-ground" data-panorama-status={view.status}>
      <div
        ref={host}
        tabIndex={view.status === 'ready' ? 0 : -1}
        role="region"
        aria-label="360° panorama. Drag or use the arrow keys to look around."
        className="absolute inset-0 touch-none select-none cursor-grab focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-200 active:cursor-grabbing"
        onPointerDown={(event) => {
          if (view.status !== 'ready' || !event.isPrimary || event.button !== 0) return;
          drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const previous = drag.current;
          if (!previous || event.pointerId !== previous.pointer) return;
          const sensitivity = Math.PI / Math.max(event.currentTarget.clientWidth, 1);
          pan(look.current, (event.clientX - previous.x) * sensitivity, (event.clientY - previous.y) * sensitivity);
          drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
          redraw.current();
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={(event) => {
          const moves: Record<string, [number, number]> = {
            ArrowLeft: [LOOK_STEP, 0], ArrowRight: [-LOOK_STEP, 0],
            ArrowUp: [0, LOOK_STEP], ArrowDown: [0, -LOOK_STEP],
          };
          if (event.key === 'Home') {
            event.preventDefault();
            reset();
          } else if (moves[event.key]) {
            event.preventDefault();
            pan(look.current, ...moves[event.key]);
            redraw.current();
          }
        }}
      />
      {view.status === 'loading' && (
        <p role="status" className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-gray-200">
          Loading 360° photo…
        </p>
      )}
      {view.status === 'error' && (
        <div className="absolute inset-0 grid place-items-center p-6">
          <p role="alert" className="max-w-sm rounded-lg border border-gray-700 bg-ground p-4 text-sm text-red-200">
            {view.message}
          </p>
        </div>
      )}
      {view.status === 'ready' && !controlsRef && (
        <div className="pointer-events-none absolute inset-x-0 flex items-end justify-between gap-3 px-4 [bottom:max(1rem,env(safe-area-inset-bottom))]">
          <div className="min-w-0 rounded-lg bg-ground/90 px-3 py-2 text-xs text-gray-200">
            <p className="truncate font-semibold text-white">{file.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ')}</p>
            <p className="text-gray-300">360° · Drag to look around</p>
          </div>
          <button
            type="button"
            onClick={reset}
            className="pointer-events-auto inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-gray-500 bg-ground/90 px-3 text-xs font-medium text-white hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-200"
          >
            <RotateCcw size={15} aria-hidden="true" /> Reset view
          </button>
        </div>
      )}
    </section>
  );
}
