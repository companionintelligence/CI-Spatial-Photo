import * as THREE from 'three';
import { createPanoramaHeadset } from './panoramaHeadset';
import { requestXrSession, XrSessionHandle } from './webxrSession';

jest.mock('./webxrSession', () => ({ requestXrSession: jest.fn() }));

function setup() {
  const renderer = {
    xr: { setReferenceSpaceType: jest.fn(), setSession: jest.fn().mockResolvedValue(undefined) },
    setAnimationLoop: jest.fn(),
  };
  const scene = new THREE.Scene();
  const sky = new THREE.Mesh();
  scene.add(sky);
  const redraw = jest.fn();
  const viewer = createPanoramaHeadset(
    renderer as unknown as THREE.WebGLRenderer, scene, new THREE.PerspectiveCamera(), sky, redraw,
  );
  const session = new EventTarget();
  const end = jest.fn(async () => { session.dispatchEvent(new Event('end')); });
  const handle = {
    active: true,
    session,
    end,
    onEnd: (listener: () => void) => session.addEventListener('end', listener, { once: true }),
  } as unknown as XrSessionHandle;
  return { renderer, sky, redraw, viewer, handle, end };
}

afterEach(() => jest.restoreAllMocks());

it('restores the desktop view after an immersive panorama ends', async () => {
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const { renderer, sky, redraw, viewer, handle } = setup();
  jest.mocked(requestXrSession).mockResolvedValueOnce(handle);

  await viewer.start(0.75);
  expect(requestXrSession).toHaveBeenLastCalledWith({ mode: 'immersive-vr' });
  expect(renderer.xr.setSession).toHaveBeenCalledWith(handle.session);
  expect(viewer.isPresenting()).toBe(true);
  expect(sky.rotation.y).toBe(-0.75);

  await handle.end();
  expect(viewer.isPresenting()).toBe(false);
  expect(sky.rotation.y).toBe(0);
  expect(renderer.setAnimationLoop).toHaveBeenLastCalledWith(null);
  expect(redraw).toHaveBeenCalledTimes(1);
});

it('ends a granted headset session when the photo was closed during the request', async () => {
  const { renderer, viewer, handle, end } = setup();
  jest.mocked(requestXrSession).mockResolvedValueOnce(handle);
  const opening = viewer.start(0);
  viewer.dispose();

  await opening;
  expect(end).toHaveBeenCalledTimes(1);
  expect(renderer.xr.setSession).not.toHaveBeenCalled();
});
