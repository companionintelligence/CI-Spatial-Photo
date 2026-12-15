/// <reference lib="webworker" />
import { LinearSRGBColorSpace, RGBAFormat } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';

const worker = globalThis as unknown as DedicatedWorkerGlobalScope;

worker.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    const exr = file.name.toLowerCase().endsWith('.exr');
    const bytes = await file.arrayBuffer();
    const image = exr ? new EXRLoader().parse(bytes) : new HDRLoader().parse(bytes);
    const { width, height, data, type } = image;
    const format = 'format' in image ? image.format ?? RGBAFormat : RGBAFormat;
    const colorSpace = 'colorSpace' in image ? image.colorSpace ?? LinearSRGBColorSpace : LinearSRGBColorSpace;
    worker.postMessage({ width, height, data, type, format, colorSpace, flipY: !exr }, [data.buffer]);
  } catch {
    worker.postMessage(null);
  }
};
