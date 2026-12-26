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
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('blocked'));
  const { result } = renderHook(() => useHeadTracking(true));

  await waitFor(() => {
    expect(result.current.headTracking.getSnapshot()).toMatchObject({
      status: 'unavailable',
      message: expect.stringContaining('playback did not start'),
    });
  });
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(result.current.videoRef.current).toBeNull();
  expect(document.querySelector('.viewer-camera-source')).toBeNull();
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
