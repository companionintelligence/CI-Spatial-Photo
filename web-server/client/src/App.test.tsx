import React from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as THREE from 'three';
import App from './App';
import { loadTexture } from './utils/panoramaTexture';
import { resetApiTargetCache, setApiTarget } from './utils/apiTarget';
import { clearPortalSession, setPortalSession } from './utils/portalSession';

// Exercise the real router, panorama, toolbar and keyboard handlers. jsdom supplies
// neither an image decoder nor a graphics context.
jest.mock('./utils/panoramaTexture', () => ({ loadTexture: jest.fn() }));
jest.mock('three', () => ({
  ...jest.requireActual('three'),
  WebGLRenderer: class {
    domElement = global.document.createElement('canvas');
    capabilities = { maxTextureSize: 4096 };
    render = jest.fn();
    setPixelRatio = jest.fn();
    setAnimationLoop = jest.fn();
    dispose = jest.fn();
    forceContextLoss = jest.fn();
  },
}));

const button = (name: string) => screen.getByRole('button', { name });
const choose = (width: number) => {
  const texture = new THREE.Texture(new Image(width, 1024));
  jest.mocked(loadTexture).mockResolvedValueOnce({ texture, hdr: false });
  const input = screen.getByLabelText('360° photo file');
  fireEvent.change(input, { target: { files: [new File([''], 'my-panorama.jpg')] } });
  return texture;
};

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  window.localStorage.clear();
  resetApiTargetCache();
  jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(), disconnect: jest.fn(),
  }));
});

afterEach(() => {
  jest.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'xr');
  Reflect.deleteProperty(window, 'ResizeObserver');
});

it('explains disconnected options and offers a local panorama without selecting a Hub job', () => {
  render(<App />);
  expect(button('Open 360° photo')).toBeEnabled();
  fireEvent.click(button('Create'));
  expect(screen.getByRole('button', { name: /Make a depth photo/ })).not.toHaveAttribute('aria-pressed');
  expect(screen.getByRole('button', { name: /Make a depth photo/ })).toHaveTextContent(/saved Scan frame/);
  expect(screen.getByRole('button', { name: /Open a 360° photo/ })).toHaveTextContent('No Hub needed');
});

it.each(['normal', 'early'])('focuses the Scan media controls after connection with %s frame timing', async (timing) => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const read = jest.fn();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read } });
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  const scroll = jest.fn();
  const originalScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = scroll;
  const fetcher = jest.spyOn(global, 'fetch').mockImplementation(async () => ({
    ok: true, json: async () => ({ status: 'ok', assets: [], engines: [] }),
  } as Response));
  try {
    render(<App />);
    fireEvent.click(button('Create'));
    const depth = screen.getByRole('button', { name: /Make a depth photo/ });
    expect(depth).toHaveTextContent(/Connect your Hub.*paste a frame from Scan/);
    depth.focus();
    fireEvent.click(depth);
    expect(screen.queryByRole('button', { name: /Paste photo from Scan/ })).toBeNull();
    const manual = screen.queryByText('Connect another way');
    if (manual) fireEvent.click(manual);
    // A browser frame can run before React commits the dialog dismissal.
    if (timing === 'early') jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    fireEvent.click(button('Same host as this page'));
    const form = await screen.findByRole('group', { name: 'Choose media' });
    await waitFor(() => expect(form).toHaveFocus());
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    expect(within(form).getByRole('button', { name: /Paste photo from Scan/ })).toBeEnabled();
    expect(read).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(false);
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScroll;
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('waits for fresh scene metadata before downloading the file on manual retry', async () => {
  setApiTarget('same-origin');
  window.history.replaceState({}, '', '/view/a_sample');
  const reads: string[] = [];
  jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const path = String(input);
    if (path === '/api/v1/assets/a_sample') {
      reads.push('metadata');
      return { ok: true, json: async () => ({
        asset_id: 'a_sample', kind: 'splat', source_filenames: ['sample.jpg'], formats: { ply: 'sample.ply' },
      }) } as Response;
    }
    if (path.startsWith('/api/v1/assets/a_sample/file?')) {
      reads.push('file');
      return { ok: false, status: 503, text: async () => 'Unavailable' } as Response;
    }
    return { ok: true, json: async () => ({ assets: [], engines: [] }) } as Response;
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await screen.findByText('Unavailable');
  expect(reads).toEqual(['metadata', 'file', 'metadata', 'file']);
});

it('explains why a private scene is waiting for a Hub connection', async () => {
  jest.spyOn(global, 'fetch').mockRejectedValue(new TypeError('Offline'));
  window.history.replaceState({}, '', '/view/a_sample');
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Hub connection needed' })).toBeVisible();
  expect(button('Connect a Hub')).toBeVisible();
  expect(screen.queryByText(/Opening scene/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
});

it.each(['/view/a_sample', '/#memory-event=d757497b-1a97-4ea1-bbce-a7850a911335'])(
  'keeps the sign-in action available when a fresh link to %s reaches a protected Hub',
  async (link) => {
    window.history.replaceState({}, '', link);
    const fetcher = jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const health = String(input) === '/healthz';
      return { ok: health, status: health ? 200 : 401, json: async () => ({ status: 'ok' }) } as Response;
    });
    render(<App />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/healthz', '/api/v1/engines']);
    expect(button(link.includes('memory-event') ? 'Reconnect Hub' : 'Connect a Hub')).toBeVisible();
    expect(window.location.pathname + window.location.hash).toBe(link);
  },
);

it('opens a same-origin Memory link when the Hub accepts this session, even with no engines listed', async () => {
  const id = 'd757497b-1a97-4ea1-bbce-a7850a911335';
  window.history.replaceState({}, '', '/#memory-event=' + id);
  const fetcher = jest.spyOn(global, 'fetch').mockImplementation(async () => ({
    ok: true, json: async () => ({ status: 'ok', assets: [], engines: [], media: [] }),
  } as Response));
  render(<App />);
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/v1/memory/selection', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ event_id: id }),
  })));
  expect(screen.queryByRole('button', { name: 'Reconnect Hub' })).toBeNull();
});

it('clears Memory selections for a different Portal session on the same Hub and hides them on expiry', async () => {
  const endpoint = 'https://hub.example.test';
  const connect = (token: string) => {
    setPortalSession(endpoint, token, Date.now() + 60000);
    setApiTarget(endpoint, 'portal');
  };
  const requests = jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const token = new Headers(init?.headers).get('Authorization');
    const title = token === 'Bearer first' ? 'First library' : 'Second library';
    const payload = String(input).includes('/memory/media')
      ? { media: [{ ref: 'memory-event:1', kind: 'image', title }] } : { assets: [], engines: [] };
    return { ok: true, json: async () => payload } as Response;
  });
  connect('first');
  render(<App />);
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Main sections' }))
    .getByRole('button', { name: 'From Memory' }));
  fireEvent.click(await screen.findByRole('button', { name: 'First library' }));
  expect(button('Create private scene')).toBeVisible();
  act(() => connect('second'));
  expect(await screen.findByRole('button', { name: 'Second library' })).toBeVisible();
  expect(screen.queryByText('First library')).toBeNull();
  expect(screen.queryByText('Create private scene')).toBeNull();
  requests.mockClear();
  act(() => clearPortalSession());
  expect(button('Reconnect Hub')).toBeVisible();
  expect(screen.queryByText('Second library')).toBeNull();
  expect(requests).not.toHaveBeenCalled();
});

it('recovers from a wrong aspect ratio and supports a keyboard-only local viewer', async () => {
  render(<App />);
  const click = jest.spyOn(HTMLInputElement.prototype, 'click');
  fireEvent.click(button('Open 360° photo'));
  expect(click).toHaveBeenCalledTimes(1);
  const wrong = choose(1024);
  const dispose = jest.spyOn(wrong, 'dispose');
  expect(await screen.findByRole('alert')).toHaveTextContent('2:1');
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Save postcard' })).toBeNull();
  fireEvent.click(button('Choose another 360° photo'));
  expect(click).toHaveBeenCalledTimes(2);
  choose(2048);
  await screen.findByRole('button', { name: 'Reset view' });
  const photo = screen.getByRole('region', { name: /My panorama/ });
  await waitFor(() => expect(photo).toHaveFocus());
  expect(fireEvent.keyDown(photo, { key: 'ArrowRight' })).toBe(false);
  expect(fireEvent.keyDown(photo, { key: 'Home' })).toBe(false);
  expect(screen.queryByRole('button', { name: 'Enter headset view' })).toBeNull();
  fireEvent.click(button('Hide scene controls'));
  expect(screen.queryByRole('button', { name: 'Reset view' })).toBeNull();
  expect(button('Show scene controls')).toBeVisible();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(button('Reset view')).toBeVisible();
});

it('waits for a confirmed VR device and leaves the photo usable after denied entry', async () => {
  const requestSession = jest.fn().mockRejectedValue(new DOMException('Declined', 'NotAllowedError'));
  Object.defineProperty(navigator, 'xr', { configurable: true, value: {
    isSessionSupported: async (mode: string) => mode === 'immersive-vr',
    requestSession,
  } });
  render(<App />);
  choose(2048);
  const enter = await screen.findByRole('button', { name: 'Enter headset view' });
  expect(requestSession).not.toHaveBeenCalled();
  fireEvent.click(enter);
  await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
  expect(requestSession).toHaveBeenCalledTimes(1);
  fireEvent.click(button('Dismiss'));
  expect(button('Enter headset view')).toBeEnabled();
  expect(button('Magic Window head tracking')).toHaveAttribute('aria-pressed', 'false');
  expect(button('Save postcard')).toBeVisible();
});

it('resolves a Memory handoff by id on this Hub and waits for confirmation', async () => {
  const id = 'd757497b-1a97-4ea1-bbce-a7850a911335';
  window.history.replaceState({}, '', '/#memory-event=' + id);
  setApiTarget('same-origin');
  const fetcher = jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const data = String(input).includes('/memory/selection')
      ? { status: 'ready', media: [{ ref: 'memory-event:' + btoa('event:' + id), kind: 'image', title: 'Dinner' }] }
      : { assets: [], engines: [] };
    return { ok: true, json: async () => data } as Response;
  });
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Create private scene' })).toBeEnabled();
  expect(fetcher).toHaveBeenCalledWith('/api/v1/memory/selection', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ event_id: id }),
  }));
  expect(fetcher.mock.calls.some(([input]) => String(input).includes('/jobs'))).toBe(false);
  fireEvent.click(button('Browse all memories'));
  expect(window.location.hash).toBe('');
  expect(screen.queryByRole('button', { name: 'Create private scene' })).toBeNull();
});

it('does not send the selected event to a previously connected, different Hub', () => {
  window.history.replaceState({}, '', '/#memory-event=d757497b-1a97-4ea1-bbce-a7850a911335');
  setApiTarget('https://other.example');
  const fetcher = jest.spyOn(global, 'fetch');
  render(<App />);
  expect(screen.getByText(/This memory belongs to a different Hub/)).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
});
