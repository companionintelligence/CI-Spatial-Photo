import * as THREE from 'three';

type HdrImage = {
  width: number;
  height: number;
  data: Uint16Array | Float32Array;
  type: THREE.TextureDataType;
  format: THREE.PixelFormat;
  colorSpace: string;
  flipY: boolean;
};

function decodeHdr(file: File, signal: AbortSignal): Promise<HdrImage> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./panoramaDecode.worker.ts', import.meta.url));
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

export async function loadTexture(file: File, signal: AbortSignal) {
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
