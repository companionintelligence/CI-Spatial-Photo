import React from 'react';
import type { HeadTracking } from '../hooks/useHeadTracking';
import type { SceneControls } from '../postcards';
import '@testing-library/jest-dom';
import { act, fireEvent, queryHelpers, render, screen, waitFor } from '@testing-library/react';

/**
 * What this file can and cannot check.
 *
 * There is no WebGL and no WebXR in jsdom, and there never will be — so nothing
 * here asserts a pixel or a pose. What it does assert is the one property of
 * the AR feature that has a hard external contract: **an AR control may only
 * ever exist after a real `isSessionSupported` has resolved exactly `true`**.
 *
 * That is not a nicety. `video/storyboard.json` drives this app with Playwright
 * in headless Chromium, which has no WebXR, and a control that flashes in
 * optimistically and hides itself a tick later would land in a shipped product
 * frame — the sort of defect that is only visible in a rendered mp4 nobody
 * diffs. `isSessionSupported` is asynchronous, so "default hidden, render on a
 * confirmed true" is the only construction that cannot flash, and the negative
 * cases below are the ones that would catch a regression to a UA sniff or to a
 * synchronous `Boolean(navigator.xr)`.
 *
 * The negatives are kept honest by the positive: every test below renders the
 * same component with the same asset, and the only thing that differs is what
 * `navigator.xr` answers. If the negative cases ever pass vacuously — because
 * the button was removed, renamed, or gated on something else — the positive
 * one fails in the same run.
 */

/*
  three's WebGLRenderer THROWS when it cannot get a context, so it has to be
  replaced rather than merely tolerated. Everything else in three stays real:
  the component builds Vector3s, a Box3, a RingGeometry and an off-axis
  projection matrix during mount, and swapping those for stubs would test the
  stubs. Only the one class that needs a GPU is faked.
*/
const mockResizeDuringXR = jest.fn();
const mockDraw = jest.fn();
const mockFence = jest.fn(() => ({}));
const mockWait = jest.fn(() => 1);
const mockDelete = jest.fn();
let mockOrbit: { enabled: boolean };
let mockFrame: () => void;
jest.mock('three', () => {
  const actual = jest.requireActual('three');

  class FakeWebGLRenderer {
    // `global.document`, not `document`: jest's hoisting guard rejects bare
    // out-of-scope identifiers in a mock factory, and `global` is on its
    // allow-list. The factory is lazy, so jsdom is long since installed.
    domElement = global.document.createElement('canvas');
    outputColorSpace = '';
    getContext() {
      return {
        fenceSync: mockFence, clientWaitSync: mockWait, deleteSync: mockDelete,
        SYNC_GPU_COMMANDS_COMPLETE: 2, TIMEOUT_EXPIRED: 0,
      };
    }

    constructor() {
      /*
        The "no GPU" case is flagged through a global rather than by swapping
        the export, because babel's ESM interop hands `import * as THREE` a
        COPY of a mock factory's return value — reassigning
        `requireMock('three').WebGLRenderer` from a test mutates an object the
        component under test is not reading, and the test then passes for the
        wrong reason (it did, once; that is why this comment exists).
      */
      if ((global as any).mockWebGLUnavailable) {
        throw new Error('Error creating WebGL context.');
      }
    }
    /**
     * Match Three's listener ordering when the viewer exits a session.
     * `setAnimationLoop` deliberately stores the callback and never calls it,
     * so no frame runs and the assertions below see a static DOM instead of
     * racing a render loop.
     */
    xr = {
      enabled: false,
      isPresenting: false,
      getCamera: () => ({ cameras: [] }),
      getReferenceSpace: () => null,
      getSession: () => null,
      setReferenceSpaceType: jest.fn(),
      setSession: jest.fn(async (session: EventTarget) => {
        this.xr.isPresenting = true;
        session.addEventListener('end', () => { this.xr.isPresenting = false; });
      }),
    };
    animationLoop: unknown = null;
    setPixelRatio() { if (this.xr.isPresenting) mockResizeDuringXR(); }
    getPixelRatio() {
      return 1;
    }
    setSize() { if (this.xr.isPresenting) mockResizeDuringXR(); }
    setClearAlpha() {}
    getClearAlpha() {
      return 1;
    }
    setAnimationLoop(cb: unknown) {
      this.animationLoop = cb;
      if (typeof cb === 'function') mockFrame = cb as () => void;
    }
    render() { mockDraw(); }
    dispose() {}
  }

  return { ...actual, WebGLRenderer: FakeWebGLRenderer };
});

/*
  Mocked rather than loaded: both of these ship as untranspiled ES modules and
  CRA's jest config does not transform `node_modules`, so importing either for
  real fails at parse time with "Cannot use import statement outside a module".
  A `jest.mock` factory short-circuits resolution entirely, so the real file is
  never read.
*/
jest.mock('three/examples/jsm/controls/OrbitControls.js', () => {
  const { Vector3 } = jest.requireActual('three');
  return {
    OrbitControls: class {
      constructor() { mockOrbit = this; }
      enabled = true;
      enableDamping = false;
      dampingFactor = 0;
      rotateSpeed = 1;
      zoomSpeed = 1;
      panSpeed = 1;
      // A real Vector3: the window anchor measures `camera.position.distanceTo`
      // against it, and a plain object would throw there rather than here.
      target = new Vector3();
      update() {}
      dispose() {}
    },
  };
});

jest.mock('@sparkjsdev/spark', () => {
  const { Object3D } = jest.requireActual('three');
  return {
    // Spark's renderer is a THREE.Mesh, and the component adds it to the scene,
    // so the stand-in has to be a real Object3D or `scene.add` rejects it.
    SparkRenderer: class extends Object3D {
      preUpdate = false;
      update() {}
      dispose() {}
    },
    SplatMesh: class {},
    SplatFileType: { PLY: 'ply' },
  };
});

/** A loaded memory: a flat 2 x 1 postcard, which is what the Preview engine emits. */
const mockMakeMesh = () => {
  const { Box3, Object3D, Vector3 } = jest.requireActual('three');
  const mesh: any = new Object3D();
  mesh.packedSplats = { numSplats: 1234 };
  mesh.dispose = jest.fn();
  mesh.getBoundingBox = () => new Box3(new Vector3(-1, -0.5, 0), new Vector3(1, 0.5, 0));
  return mesh;
};

const mockLoadMesh = jest.fn(async () => mockMakeMesh());
jest.mock('../formats/index.js', () => ({
  getFormatHandler: () => ({
    loadMetadata: async () => null,
    loadData: () => mockLoadMesh(),
  }),
}));

// Imported after the mocks so it picks them up.
// eslint-disable-next-line import/first
import SplatViewer from './SplatViewer';
// eslint-disable-next-line import/first
import { resetXrSessionState } from '../utils/webxrSession';

/** `getFormatHandler` is mocked, so only the name and the bytes matter. */
const fakeSplat = {
  name: 'memory.ply',
  arrayBuffer: async () => new ArrayBuffer(8),
} as unknown as File;

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/126.0.0.0 Mobile Safari/537.36';

const realUserAgent = navigator.userAgent;

const setUserAgent = (ua: string) =>
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua });

/** Install a fake `XRSystem`, or remove it entirely for a browser without WebXR. */
const setXrSupport = (modes: XRSessionMode[] | null) => {
  if (modes === null) {
    Object.defineProperty(navigator, 'xr', { configurable: true, value: undefined });
    return jest.fn();
  }
  const isSessionSupported = jest.fn(async (mode: XRSessionMode) => modes.indexOf(mode) !== -1);
  Object.defineProperty(navigator, 'xr', {
    configurable: true,
    value: { isSessionSupported, requestSession: jest.fn() },
  });
  return isSessionSupported;
};

beforeEach(() => {
  mockLoadMesh.mockImplementation(async () => mockMakeMesh());
  mockFence.mockImplementation(() => ({}));
  mockWait.mockReturnValue(1);
  setUserAgent(ANDROID_UA);
  setXrSupport(null);
  window.localStorage.clear();
  resetXrSessionState();
});

afterEach(() => {
  setUserAgent(realUserAgent);
  setXrSupport(null);
});

/**
 * Mount, and wait until the splat has finished loading.
 *
 * `[data-splat-status="ready"]` is the product-video capture's own signal, so
 * waiting on it here means these tests break if that attribute is ever renamed
 * — which is the point: it is the contract, not an implementation detail.
 */
const renderLoaded = async () => {
  const view = render(<SplatViewer file={fakeSplat} className="w-full h-full" />);
  await screen.findByText(/Loaded \d+ splats/, { selector: '[data-splat-status="ready"] > div' });
  // One more turn of the microtask queue, so the capability probe — which was
  // started on mount and resolves independently of the asset — has settled
  // before anything asserts that it rendered nothing.
  await act(async () => {
    await Promise.resolve();
  });
  return view;
};

const arButton = () => screen.queryByTitle('View in AR');

it('keeps at most one Android draw in flight and releases the last fence', async () => {
  const view = await renderLoaded();
  mockFrame();
  mockWait.mockReturnValueOnce(0);
  mockFrame();
  expect(mockDraw).toHaveBeenCalledTimes(1);
  expect(mockWait).toHaveBeenCalledWith(mockFence.mock.results[0].value, 0, 0);
  mockFrame();
  expect(mockDraw).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(mockDelete).toHaveBeenCalledTimes(2);
});

it('does not gate the desktop render loop', async () => {
  setUserAgent('Chrome desktop');
  await renderLoaded();
  mockFrame();
  mockFrame();
  expect(mockFence).not.toHaveBeenCalled();
  expect(mockDraw).toHaveBeenCalledTimes(2);
});

it('disposes a superseded decode without replacing the active scene', async () => {
  let finish!: (value: ReturnType<typeof mockMakeMesh>) => void;
  const old = mockMakeMesh(), active = mockMakeMesh();
  mockLoadMesh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  mockLoadMesh.mockResolvedValueOnce(active);
  const view = render(<SplatViewer file={fakeSplat} />);
  await waitFor(() => expect(mockLoadMesh).toHaveBeenCalledTimes(1));
  view.rerender(<SplatViewer file={{ ...fakeSplat, name: 'new.ply' }} />);
  await waitFor(() => expect(active.parent).not.toBeNull());
  await act(async () => { finish(old); });
  expect(old.dispose).toHaveBeenCalledTimes(1);
  expect(old.parent).toBeNull();
  expect(active.parent).not.toBeNull();
  view.unmount();
  expect(active.parent).toBeNull();
  expect(active.dispose).toHaveBeenCalledTimes(1);
});

it('returns drag control after a lost face fades, then accepts a new pose', async () => {
  let sync = () => {};
  const tracker: HeadTracking = {
    pose: { x: 0, y: 0, z: 1, distanceMeters: 0.6, tracking: true, imageX: 0.5, imageY: 0.5, updatedAt: 0 },
    sensitivity: 1, setSensitivity: jest.fn(), recenter: jest.fn(),
    subscribe: (fn) => { sync = fn; return () => {}; },
    getSnapshot: () => ({
      status: tracker.pose.tracking ? 'tracking' : 'searching', sensitivity: 1, message: null, selfHosted: true,
    }),
  };
  const now = jest.spyOn(performance, 'now');
  try {
    render(<SplatViewer file={fakeSplat} headTracking={tracker} />);
    await screen.findByText(/Loaded 1234 splats/);
    let time = performance.now();
    const frame = () => { now.mockReturnValue(time += 100); mockFrame(); };
    frame();
    frame();
    expect(mockOrbit.enabled).toBe(false);
    tracker.pose.tracking = false;
    sync();
    expect(mockOrbit.enabled).toBe(false);
    frame();
    frame();
    frame();
    expect(mockOrbit.enabled).toBe(true);
    tracker.pose.tracking = true;
    sync();
    expect(mockOrbit.enabled).toBe(false);
  } finally {
    now.mockRestore();
  }
});

describe('SplatViewer AR entry', () => {
  it('opens a generated depth photo on a VR-only device without requesting a room hit test', async () => {
    setXrSupport(['immersive-vr']);
    const context = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const session = Object.assign(new EventTarget(), {
      inputSources: [], end: jest.fn(async () => { session.dispatchEvent(new Event('end')); }),
    });
    const request = navigator.xr!.requestSession as jest.Mock;
    request.mockResolvedValue(session);
    const controls: React.MutableRefObject<SceneControls | null> = { current: null };
    const available = jest.fn();
    const view = render(<SplatViewer file={fakeSplat} frontFacing sceneControlsRef={controls}
      onHeadsetAvailable={available} />);
    await waitFor(() => expect(available).toHaveBeenCalledWith(true));
    expect(screen.queryByTitle('View in AR')).toBeNull();
    await act(async () => {
      const handle = await controls.current!.enterHeadset!();
      expect(handle.active).toBe(true);
      expect(request.mock.calls[0][0]).toBe('immersive-vr');
      expect(request.mock.calls[0][1]?.requiredFeatures || []).not.toContain('hit-test');
      await handle.end();
      expect(handle.active).toBe(false);
    });
    expect(session.end).toHaveBeenCalledTimes(1);
    expect(mockResizeDuringXR).not.toHaveBeenCalled();
    view.unmount();
    expect(available).toHaveBeenLastCalledWith(false);
    context.mockRestore();
  });

  it.each(['missing', 'rejected', 'empty'])('restores the viewer when surface detection is %s', async (failure) => {
    setXrSupport(['immersive-ar']);
    const session = Object.assign(new EventTarget(), {
      requestReferenceSpace: jest.fn(async () => ({})),
      requestHitTestSource: failure === 'missing' ? undefined : async () => {
        if (failure === 'rejected') throw new Error('Internal runtime detail');
        return null;
      },
      end: jest.fn(async () => { session.dispatchEvent(new Event('end')); }),
    });
    (navigator.xr!.requestSession as jest.Mock).mockResolvedValue(session);
    const onRoomChange = jest.fn();
    render(<SplatViewer file={fakeSplat} onRoomChange={onRoomChange} />);
    fireEvent.click(await screen.findByTitle('View in AR'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/surface detection/i);
    expect(onRoomChange.mock.calls).toEqual([[true], [false]]);
    expect(session.end).toHaveBeenCalledTimes(1);
    expect(screen.queryByTitle('Exit AR')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss AR message' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(arButton()).toHaveFocus();
  });

  it('renders no AR control at all in a browser without WebXR', async () => {
    await renderLoaded();

    expect(arButton()).toBeNull();
    // And nothing else AR-shaped either: the whole point is that a capture of
    // this frame contains no trace of a feature the device cannot do.
    expect(screen.queryByText(/AR/)).toBeNull();
  });

  it('offers AR once immersive-ar is confirmed', async () => {
    const isSessionSupported = setXrSupport(['immersive-ar']);
    await renderLoaded();

    expect(await screen.findByTitle('View in AR')).toBeInTheDocument();
    expect(isSessionSupported).toHaveBeenCalledWith('immersive-ar');
  });

  it('stays silent when WebXR exists but the device has no AR', async () => {
    // A desktop Chrome with no headset. The probe genuinely ran and genuinely
    // said no — asserted, so this is not the "nothing rendered because nothing
    // was asked" case above.
    const isSessionSupported = setXrSupport([]);
    await renderLoaded();

    expect(isSessionSupported).toHaveBeenCalledWith('immersive-ar');
    expect(arButton()).toBeNull();
    // No explanation either: a laptop user is not waiting for an AR button and
    // does not need to be told their laptop is not a phone.
    expect(screen.queryByText(/How to view this photo in 3D/i)).toBeNull();
  });

  it('explains itself on iOS instead of showing a button that cannot work', async () => {
    setUserAgent(IPHONE_UA);
    setXrSupport(null);
    await renderLoaded();

    expect(arButton()).toBeNull();
    expect(screen.getByText(/How to view this photo in 3D/i)).toBeInTheDocument();
    // The message has to point at the thing that DOES work on iOS, or it is
    // just a dead end with better wording.
    expect(screen.getByText(/head-tracked window/i)).toBeInTheDocument();
  });

  it('waits for a memory before offering to put one in the room', async () => {
    setXrSupport(['immersive-ar']);
    render(<SplatViewer className="w-full h-full" />);
    // Let the capability probe settle before asserting that the button stays hidden.
    await act(async () => {
      await Promise.resolve();
    });

    expect(arButton()).toBeNull();
  });

  it('mounts the DOM overlay root before any session needs it', async () => {
    setXrSupport(['immersive-ar']);
    const view = await renderLoaded();

    // `requestSession` reads this element at click time. A root created on
    // demand, or hidden behind the session state, is null at exactly the moment
    // it is needed — and the session then opens with no way out of it.
    const overlay = queryHelpers.queryByAttribute('data-ar-overlay', view.container, '');
    expect(overlay).toBeInTheDocument();
    // Invisible to the mouse until AR starts, or it would eat every orbit drag.
    expect(overlay).toHaveClass('pointer-events-none');
  });
});

describe('SplatViewer without a GPU', () => {
  it('reports a missing WebGL context instead of unmounting the app', async () => {
    // The real WebGLRenderer throws rather than returning null when the browser
    // cannot give it a context, and an uncaught throw inside an effect takes
    // the whole React tree with it — a blank page for the entire app.
    (global as any).mockWebGLUnavailable = true;
    try {
      render(<SplatViewer file={fakeSplat} className="w-full h-full" />);
      expect(await screen.findByRole('alert')).toHaveTextContent(/WebGL context/i);
      // The error lands before the capability probe does; flush so the probe's
      // state update happens inside `act` rather than after the test returns.
      await act(async () => {
        await Promise.resolve();
      });
    } finally {
      (global as any).mockWebGLUnavailable = false;
    }
  });
});
