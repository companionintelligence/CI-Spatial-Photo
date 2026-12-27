import { Asset, Postcard, PostcardAccess, SceneView } from './api';
import type { XrSessionHandle } from './utils/webxrSession';

export const DEFAULT_VIEW: SceneView = { yaw: 0, pitch: 0, zoom: 1 };

export interface SceneControls {
  readView: () => SceneView;
  focus?: () => void;
  reset: () => void;
  cover?: () => Promise<Blob>;
  enterHeadset?: () => Promise<XrSessionHandle>;
}

export function captureSceneCover(source: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / source.width, 800 / source.height);
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const context = canvas.getContext('2d');
    if (!context || !source.width || !source.height) {
      reject(new Error('Could not capture a postcard cover.'));
      return;
    }
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not capture a postcard cover.')), 'image/jpeg', 0.86);
  });
}

export const DEMOS = [
  {
    id: 'warm-restaurant', title: 'Warm Restaurant', cover: '/scenes/warm_restaurant-cover.jpg',
    source: '/scenes/warm_restaurant.jpg', credit: 'Greg Zaal and Jarod Guest · Poly Haven',
    creditUrl: 'https://polyhaven.com/a/warm_restaurant',
    story: 'Step in from the afternoon light. Turn around to find the fireplace.',
  },
  {
    id: 'warm-reception', title: 'Dinner by the fire', cover: '/scenes/warm_reception_dinner-cover.jpg',
    source: '/scenes/warm_reception_dinner.jpg', credit: 'Dimitrios Savva and Jarod Guest · Poly Haven',
    creditUrl: 'https://polyhaven.com/a/warm_reception_dinner',
    story: 'A long table, a chandelier, and a banquet hall waiting for company.',
  },
] as const;

export type DemoScene = typeof DEMOS[number];

export interface Destination {
  assetId?: string;
  demo?: DemoScene;
  grant?: PostcardAccess;
  ar: boolean;
}

/** Portal sends only a Memory event UUID. Never accept an arbitrary file or return URL. */
export function incomingPhoto(): string | undefined {
  if (window.location.pathname !== '/' || window.location.search) return;
  return /^#memory-event=([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i
    .exec(window.location.hash)?.[1];
}

export function savedMemoryLink(value?: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return;
    if (url.username || url.password || url.search || url.hash || !/^\/events\/[a-f0-9-]{36}$/.test(url.pathname)) return;
    return url.href;
  } catch { return; }
}

export function readDestination(): Destination {
  const path = window.location.pathname;
  const query = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  return {
    assetId: /^\/view\/([a-zA-Z0-9_]+)\/?$/.exec(path)?.[1],
    demo: DEMOS.find((item) => item.id === query.get('scene')),
    grant: fragment.has('share') || fragment.has('hub')
      ? { key: fragment.get('share') || '', hub: fragment.get('hub') ?? undefined }
      : undefined,
    ar: query.get('mode') === 'ar',
  };
}

export function humanTitle(name: string) {
  const text = name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : 'Untitled scene';
}

export function postcardFor(asset: Asset): Postcard {
  return asset.postcard ?? {
    title: asset.source_title || humanTitle(asset.source_filenames[0] || 'Spatial memory'),
    story: '',
    opening: DEFAULT_VIEW,
  };
}

export function sceneFormat(asset: Asset): string {
  if (asset.kind === 'panorama') return Object.keys(asset.formats)[0] || 'jpg';
  if (asset.kind === 'mesh') return asset.formats.glb ? 'glb' : 'gltf';
  return ['spz', 'sog', 'ply'].find((format) => asset.formats[format]) || Object.keys(asset.formats)[0];
}

// The original preview engine produced a flat image plane with no camera or
// companion GLB. It still has a known front and can be placed in a headset.
export function isFrontFacingPhoto(asset?: Pick<Asset, 'kind' | 'engine' | 'formats' | 'depth_camera'> | null) {
  return asset?.kind === 'splat' && Boolean(asset.engine === 'preview' || asset.formats.glb || asset.depth_camera);
}

export function sceneLabel(asset: Asset) {
  if (asset.kind === 'panorama') return '360° photo';
  if (asset.kind === 'mesh') return '3D object';
  if (asset.engine === 'preview') return 'Photo preview';
  return asset.formats.glb ? 'Depth photo' : '3D scene';
}
