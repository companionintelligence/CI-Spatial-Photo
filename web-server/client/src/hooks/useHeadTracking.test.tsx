import { act, renderHook, waitFor } from '@testing-library/react';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { useHeadTracking } from './useHeadTracking';

const mockClose = jest.fn();

jest.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: jest.fn() },
  FaceLandmarker: { createFromOptions: jest.fn() },
}));

const createStream = () => {
  const track = Object.assign(new EventTarget(), { stop: jest.fn() });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: jest.fn().mockResolvedValue({
        getTracks: () => [track],
        getVideoTracks: () => [track],
      }),
    },
  });
  return track;
};

beforeEach(() => {
  (FilesetResolver.forVisionTasks as jest.Mock).mockResolvedValue({});
  (FaceLandmarker.createFromOptions as jest.Mock).mockResolvedValue({ close: mockClose });
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('releases the camera and exposes a retry when the video cannot play', async () => {
  const track = createStream();
  let source!: HTMLMediaElement;
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    source = this;
    return Promise.reject(new DOMException('blocked'));
  });
  const { result } = renderHook(() => useHeadTracking(true));

  await waitFor(() => {
    expect(result.current.headTracking.getSnapshot()).toMatchObject({
      status: 'unavailable',
      message: expect.stringContaining('playback did not start'),
    });
  });
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(result.current.videoRef.current).toBeNull();
  expect(source.isConnected).toBe(false);
  expect(source.srcObject).toBeNull();
  expect(result.current.headTracking.retry).toBeInstanceOf(Function);
});

it('releases a backgrounded camera and only reacquires it while Magic Window is enabled', async () => {
  const track = createStream();
  const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const visibility = (value: boolean) => {
    hidden.mockReturnValue(value);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  };
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const { result, rerender } = renderHook((enabled) => useHeadTracking(enabled), { initialProps: true });
  await waitFor(() => expect(result.current.videoRef.current).not.toBeNull());
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({
    audio: false, video: expect.objectContaining({ facingMode: { ideal: 'user' } }),
  }));
  visibility(true);
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(result.current.videoRef.current).toBeNull();
  visibility(false);
  await waitFor(() => expect(result.current.videoRef.current).not.toBeNull());
  visibility(true);
  rerender(false);
  visibility(false);
  expect(track.stop).toHaveBeenCalledTimes(2);
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
});

it('does not repeat a denied camera request after a tab switch', async () => {
  createStream();
  const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  (navigator.mediaDevices.getUserMedia as jest.Mock).mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
  const { result } = renderHook(() => useHeadTracking(true));
  await waitFor(() => expect(result.current.headTracking.getSnapshot().status).toBe('denied'));
  for (const value of [true, false]) {
    hidden.mockReturnValue(value);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  }
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
  expect(result.current.headTracking.getSnapshot().status).toBe('denied');
});

it('clears the preview and disposes the tracker when the camera disconnects', async () => {
  const track = createStream();
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const { result } = renderHook(() => useHeadTracking(true));

  await waitFor(() => {
    expect(result.current.headTracking.getSnapshot().message).toBe('Waiting for camera video…');
  });
  expect(result.current.videoRef.current?.isConnected).toBe(true);
  act(() => track.dispatchEvent(new Event('ended')));

  expect(result.current.headTracking.getSnapshot().message).toContain('camera disconnected');
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(result.current.videoRef.current).toBeNull();
});

it('releases on pagehide and restores one camera on pageshow without visibility events', async () => {
  const track = createStream();
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const { result } = renderHook(() => useHeadTracking(true));
  await waitFor(() => expect(result.current.videoRef.current).not.toBeNull());
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(result.current.videoRef.current).toBeNull();
  act(() => { window.dispatchEvent(new Event('pageshow')); });
  await waitFor(() => expect(result.current.videoRef.current).not.toBeNull());
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
});

it('stops synchronously before a WebView can freeze, even on a rapid return', async () => {
  const track = createStream();
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const { result } = renderHook(() => useHeadTracking(true));
  await waitFor(() => expect(result.current.videoRef.current).not.toBeNull());
  act(() => {
    window.dispatchEvent(new Event('pagehide'));
    // A WebView can suspend JS before React runs another effect.
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.videoRef.current).toBeNull();
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitFor(() => expect(result.current.videoRef.current).not.toBeNull());
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
});

it('rejects a stream with no live video before loading the face model', async () => {
  const track = createStream();
  Object.assign(track, { readyState: 'ended' });
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const { result } = renderHook(() => useHeadTracking(true));
  await waitFor(() => expect(result.current.headTracking.getSnapshot().status).toBe('unavailable'));
  expect(track.stop).toHaveBeenCalled();
  expect(FaceLandmarker.createFromOptions).not.toHaveBeenCalled();
  expect(result.current.videoRef.current).toBeNull();
});

it('tries CPU once on a live stream when GPU detection silently returns empty results', async () => {
  const track = createStream();
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const close = jest.fn();
  const detector = { detectForVideo: jest.fn(() => ({ faceLandmarks: [] })), close };
  (FaceLandmarker.createFromOptions as jest.Mock).mockResolvedValue(detector);
  let frame: FrameRequestCallback;
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frame = callback; return 1; });
  const { result, unmount } = renderHook(() => useHeadTracking(true));
  await waitFor(() => expect(result.current.headTracking.getSnapshot().message).toBe('Waiting for camera video…'));
  const video = result.current.videoRef.current!;
  Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 480 }, videoHeight: { value: 640 } });
  const clock = jest.spyOn(performance, 'now');
  const tick = async (n: number) => {
    clock.mockReturnValue(n * 200);
    video.currentTime = n / 5;
    await act(async () => { frame(n * 200); });
  };
  for (let i = 1; i <= 8; i++) await tick(i);
  expect(FaceLandmarker.createFromOptions).toHaveBeenCalledTimes(1);
  for (let i = 9; i <= 55; i++) await tick(i);
  expect((FaceLandmarker.createFromOptions as jest.Mock).mock.calls.map(([, options]) =>
    options.baseOptions.delegate)).toEqual(['GPU', 'CPU']);
  expect(result.current.videoRef.current).toBe(video);
  expect(result.current.headTracking.getSnapshot().status).toBe('searching');
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(track.stop).not.toHaveBeenCalled();
  unmount();
  expect(close).toHaveBeenCalledTimes(2);
});

it('releases an explicitly rear-facing fallback before starting detection', async () => {
  const track = Object.assign(createStream(), { getSettings: () => ({ facingMode: 'environment' }) });
  const { result } = renderHook(() => useHeadTracking(true));
  await waitFor(() => expect(result.current.headTracking.getSnapshot().status).toBe('unavailable'));
  expect(result.current.videoRef.current).toBeNull();
  expect(track.stop).toHaveBeenCalledTimes(1);
});

const cameraWithFace = async (initialSpan: number) => {
  createStream();
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const face = (midpoint: number, span = 0.1) => ({
    33: { x: midpoint - span / 2, y: 0.41, z: 0 },
    263: { x: midpoint + span / 2, y: 0.41, z: 0 },
  });
  let points = face(0.43, initialSpan);
  (FaceLandmarker.createFromOptions as jest.Mock).mockResolvedValue({
    detectForVideo: () => ({ faceLandmarks: [points] }), close: mockClose,
  });
  let frame: FrameRequestCallback;
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frame = callback; return 1; });
  const { result } = renderHook(() => useHeadTracking(true));
  const tracker = result.current.headTracking;
  await waitFor(() => expect(tracker.getSnapshot().message).toBe('Waiting for camera video…'));
  const video = result.current.videoRef.current!;
  const tick = (width: number, height: number) => {
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 4 },
      videoWidth: { configurable: true, value: width }, videoHeight: { configurable: true, value: height },
    });
    video.currentTime += 1;
    act(() => { frame(video.currentTime * 1000); });
  };
  return { tracker, tick, setFace: (midpoint: number, span?: number) => { points = face(midpoint, span); } };
};

it('corrects a wide lens at unit gain, then forgets the measurement on rotation', async () => {
  const { tracker, tick, setFace } = await cameraWithFace(0.1);
  tick(640, 480);
  expect(tracker.pose.distanceMeters).toBeCloseTo(0.7794, 3);
  act(() => tracker.calibrateDistance?.(0.45));
  tick(640, 480);
  expect(tracker.pose.distanceMeters).toBeCloseTo(0.45);
  expect(tracker.pose).toMatchObject({ x: 0, y: 0, z: 1 });
  expect(tracker.getSnapshot()).toMatchObject({ sensitivity: 1, measuredDistanceM: 0.45 });
  setFace(0.62);
  tick(480, 640);
  expect(tracker.pose).toMatchObject({ x: 0, y: 0, z: 1 });
  expect(tracker.pose.distanceMeters).toBeCloseTo(1.0392, 3);
  expect(tracker.getSnapshot().measuredDistanceM).toBeNull();
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
});

it('recovers depth motion beyond the automatic camera estimate cap', async () => {
  const { tracker, tick, setFace } = await cameraWithFace(0.0162);
  tick(640, 480);
  expect(tracker.pose.distanceMeters).toBe(4);
  act(() => tracker.calibrateDistance?.(2.4));
  tick(640, 480);
  expect(tracker.pose.distanceMeters).toBeCloseTo(2.4);
  // Both spans saturate the automatic 4 m cap. A calibrated camera sees
  // the lean from 2.4 to 2.16 m, even on the first sample after face loss.
  const clock = jest.spyOn(performance, 'now');
  clock.mockReturnValue(tracker.pose.updatedAt + 400);
  setFace(0.5, 0);
  tick(640, 480);
  expect(tracker.pose.tracking).toBe(false);
  setFace(0.5, 0.018);
  tick(640, 480);
  expect(tracker.pose.distanceMeters).toBeCloseTo(2.16);
  expect(tracker.pose.z).toBeCloseTo(0.90);
  act(() => tracker.calibrateDistance?.(null));
  tick(640, 480);
  expect(tracker.pose.distanceMeters).toBe(4);
  expect(tracker.pose.z).toBe(1);
});
