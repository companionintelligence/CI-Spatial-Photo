import * as THREE from 'three';
import { createPanoramaHeadset } from './panoramaHeadset';
import { requestXrSession, XrSessionHandle } from './webxrSession';

jest.mock('./webxrSession', () => ({ requestXrSession: jest.fn() }));

function setup() {
  const renderer = {
    xr: {
      enabled: false, getReferenceSpace: () => ({}),
      setReferenceSpaceType: jest.fn(), setSession: jest.fn().mockResolvedValue(undefined),
    },
    render: jest.fn(),
    setAnimationLoop: jest.fn(),
  };
  const scene = new THREE.Scene();
  const sky = new THREE.Mesh();
  scene.add(sky);
  const redraw = jest.fn();
  const viewer = createPanoramaHeadset(
    renderer as unknown as THREE.WebGLRenderer, scene, new THREE.PerspectiveCamera(), sky, redraw,
  );
  const session = Object.assign(new EventTarget(), { inputSources: [{ targetRaySpace: {} }] });
  const end = jest.fn(async () => { session.dispatchEvent(new Event('end')); });
  const handle = {
    active: true,
    session,
    end,
    onEnd: (listener: () => void) => session.addEventListener('end', listener, { once: true }),
  } as unknown as XrSessionHandle;
  return { renderer, sky, scene, session, redraw, viewer, handle, end };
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

it('recalls the controls without moving the photo, recenters on request, and exits by ray', async () => {
  const fillText = jest.fn();
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: jest.fn(), strokeRect: jest.fn(), fillText,
  } as unknown as ReturnType<HTMLCanvasElement['getContext']>);
  const { renderer, sky, viewer, handle, scene, session, end } = setup();
  jest.mocked(requestXrSession).mockResolvedValueOnce(handle);
  await viewer.start(0.4);
  const draw = renderer.setAnimationLoop.mock.calls[0][0];
  const eye = new THREE.Vector3(0.1, 1.2, 0.2);
  const orientation = new THREE.Quaternion();
  const forward = new THREE.Vector3(0, 0, -1);
  const aim = new THREE.Quaternion();
  const frame = {
    getViewerPose: jest.fn(() => ({ transform: { position: eye, orientation } })),
    getPose: () => ({ transform: { position: eye, orientation: aim } }),
  };
  const select = () => session.dispatchEvent(Object.assign(new Event('select'), {
    frame, inputSource: session.inputSources[0],
  }));
  const pointAt = (label: string) => {
    const position = scene.getObjectByName(label)!.getWorldPosition(new THREE.Vector3());
    aim.setFromUnitVectors(forward, position.sub(eye).normalize());
  };

  draw(0, frame);
  const menu = scene.getObjectByName('Recenter')!.parent!;
  const initial = menu.position.clone();
  expect(sky.rotation.y).toBeCloseTo(-0.4);
  orientation.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  aim.copy(orientation);
  draw(1, frame);
  expect(menu.position).toEqual(initial);
  select();
  expect(frame.getViewerPose).toHaveBeenCalledTimes(1);
  draw(2, frame);
  expect(menu.position.x).toBeLessThan(eye.x - 1);
  expect(sky.rotation.y).toBeCloseTo(-0.4);

  pointAt('Recenter');
  draw(3, frame);
  expect(fillText).toHaveBeenLastCalledWith('Recenter', 256, 76, 456);
  select();
  draw(4, frame);
  expect(sky.rotation.y).toBeCloseTo(Math.PI / 2 - 0.4);
  expect(sky.rotation.x).toBe(0);
  expect(end).not.toHaveBeenCalled();
  pointAt('Exit headset view');
  select();
  expect(end).toHaveBeenCalledTimes(1);
  expect(scene.children).toEqual([sky]);
  expect(renderer.xr.enabled).toBe(false);
  select();
  expect(end).toHaveBeenCalledTimes(1);
});

it('restores the flat renderer if the headset fails during setup', async () => {
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const { renderer, sky, scene, viewer, handle, end } = setup();
  jest.mocked(requestXrSession).mockResolvedValueOnce(handle);
  renderer.xr.setSession.mockRejectedValueOnce(new Error('Headset disconnected'));
  await expect(viewer.start(1)).rejects.toThrow('Headset disconnected');
  expect(end).toHaveBeenCalledTimes(1);
  expect(scene.children).toEqual([sky]);
  expect(renderer.xr.enabled).toBe(false);
  expect(viewer.isPresenting()).toBe(false);
});
