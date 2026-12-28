import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getApiTarget, resetApiTargetCache, setApiTarget } from '../utils/apiTarget';
import PortalServerConnect from './PortalServerConnect';
import { clearPortalSession } from '../utils/portalSession';

const portal = 'https://hub.ci.computer';
const backend = 'https://my-photo.example.test';
const entry = { deviceName: 'Living room Hub', url: backend, reach: 'public' };
const originalFetch = global.fetch;
const shell = window as unknown as { Capacitor?: unknown };

function mockRequests(
  apps: unknown[],
  { backendHealthy = true, pending = false, privateHub = false, recovering = false } = {},
) {
  let polls = 0;
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    function json(body: unknown, ok = true) {
      return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
    }

    const request = new URL(String(input), window.location.origin);
    if (request.pathname === '/api/v1/portal/config') return json({
      issuer: portal, use_current_hub: privateHub, nativeOrigin: 'https://wrong.example.test',
    });
    if (request.origin === (privateHub ? backend : window.location.origin)) {
      if (request.pathname === '/api/v1/portal/device/code') {
        return json({ device_code: 'device-secret', user_code: 'ABCD-EFGH', interval: 0.01, expires_in: 600 });
      }
      if (request.pathname === '/api/v1/portal/device/token') {
        if (recovering && polls++ === 0) {
          return { ...json({ error: 'temporarily_unavailable' }, false), status: 503 };
        }
        if (pending) {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
          });
        }
        if (polls++ === 0) return json({ error: 'authorization_pending' }, false);
        return json({ access_token: 'portal-token', refresh_token: 'unused-refresh-token', expires_in: 3600 });
      }
      if (request.pathname === '/api/v1/portal/apps') return json({ apps });
    }
    if (request.pathname === '/healthz') return json({ status: 'ok' });
    if (request.pathname === '/api/v1/engines') return json(backendHealthy ? { engines: [] } : { unrelated: true });
    throw new Error(`Unexpected request: ${request}`);
  }) as jest.MockedFunction<typeof fetch>;
  global.fetch = fetchMock;
  return fetchMock;
}

function mountConnection(address?: string) {
  const onConnected = jest.fn();
  function Connection() {
    const [active, setActive] = useState(false);
    return <PortalServerConnect active={active} setActive={setActive} onConnected={onConnected} />;
  }
  if (address !== undefined) shell.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
  render(<Connection />);
  if (address !== undefined) {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to a private Hub' }));
    fireEvent.change(screen.getByLabelText('Photo server address'), { target: { value: address } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue with private Hub' }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with CI Portal' }));
  }
  return onConnected;
}

beforeEach(() => { setApiTarget(null); });
afterEach(() => {
  delete shell.Capacitor;
  clearPortalSession();
  global.fetch = originalFetch;
  localStorage.clear();
  resetApiTargetCache();
});

it('recovers a dropped native config GET and keeps the grant on the address the user entered', async () => {
  const calls = mockRequests([], { privateHub: true });
  calls.mockRejectedValueOnce(new TypeError('Connection closed'));
  const connected = mountConnection(backend + '/');
  expect((await screen.findByRole('link', { name: 'Open CI Portal' })).getAttribute('href'))
    .toBe(portal + '/device?user_code=ABCD-EFGH');
  await waitFor(() => expect(connected).toHaveBeenCalledTimes(1));
  expect(getApiTarget()).toBe(backend);
  const urls = calls.mock.calls.map(([url]) => new URL(String(url)));
  expect(urls.every(url => url.origin === backend)).toBe(true);
  expect(urls.map(url => url.pathname)).toEqual([
    '/api/v1/portal/config', '/api/v1/portal/config', '/api/v1/portal/device/code',
    '/api/v1/portal/device/token', '/api/v1/portal/device/token', '/healthz', '/api/v1/engines',
  ]);
  expect(JSON.parse(String(calls.mock.calls[2][1]?.body)).device_platform).toBe('Android');
  for (const [, init] of calls.mock.calls) {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
  }
});

it('refuses private sign-in on a legacy server without issuing a device code', async () => {
  const calls = mockRequests([]);
  mountConnection(backend);
  expect((await screen.findByRole('alert')).textContent).toMatch(/does not support private Portal/);
  expect(calls).toHaveBeenCalledTimes(1);
  expect(getApiTarget()).toBeNull();
});

it('reopens Android approval with the same code and pending grant after a browser interruption', async () => {
  const calls = mockRequests([], { privateHub: true, pending: true });
  const connected = mountConnection(backend);
  const link = await screen.findByRole('link', { name: 'Open CI Portal' });
  link.addEventListener('click', event => event.preventDefault());
  fireEvent.click(link);
  const reopen = screen.getByRole('link', { name: 'Reopen CI Portal' });
  expect(reopen.getAttribute('target')).toBe('_self');
  expect(reopen.getAttribute('href')).toBe(portal + '/device?user_code=ABCD-EFGH');
  expect(screen.getByText(portal + '/device')).toBeTruthy();
  fireEvent.click(reopen);
  await waitFor(() => expect(calls).toHaveBeenCalledTimes(3));
  expect(calls.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/api/v1/portal/config', '/api/v1/portal/device/code', '/api/v1/portal/device/token',
  ]);
  expect(calls.mock.calls[2][1]?.signal?.aborted).toBe(false);
  expect(connected).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Back to connection options' }));
  expect(calls.mock.calls[2][1]?.signal?.aborted).toBe(true);
  expect(screen.queryByText('ABCD-EFGH')).toBeNull();
});

it.each(['/healthz', '/api/v1/engines'])('recovers Android approval after a dropped %s read', async path => {
  const calls = mockRequests([], { privateHub: true });
  const respond = calls.getMockImplementation()!;
  let attempts = 0;
  calls.mockImplementation(async (url, init) => {
    if (url === backend + path && ++attempts === 1) throw new TypeError('Failed to fetch');
    return respond(url, init);
  });
  const connected = mountConnection(backend);
  await waitFor(() => expect(connected).toHaveBeenCalledTimes(1), { timeout: 3000 });
  expect(calls.mock.calls.filter(([url]) => url === backend + '/api/v1/portal/device/code')).toHaveLength(1);
  const probes = calls.mock.calls.filter(([url]) => !String(url).includes('/portal/'));
  expect(probes.map(([url]) => new URL(String(url)).pathname)).toEqual(['/healthz', path, '/api/v1/engines']);
  for (const [url, init] of probes) {
    expect(new URL(String(url)).origin).toBe(backend);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer portal-token' } });
  }
});

it('does not retry a refused Android grant or replace it with hosted discovery', async () => {
  const calls = mockRequests([], { privateHub: true });
  const respond = calls.getMockImplementation()!;
  calls.mockImplementation(async (url, init) => url === backend + '/healthz'
    ? { ok: false, status: 403, json: async () => ({}) } as Response : respond(url, init));
  const connected = mountConnection(backend);
  expect((await screen.findByRole('alert')).textContent).toMatch(/403/);
  expect(connected).not.toHaveBeenCalled();
  expect(calls.mock.calls.filter(([url]) => url === backend + '/healthz')).toHaveLength(1);
  expect(calls.mock.calls.every(([url]) => new URL(String(url)).origin === backend)).toBe(true);
});

it.each([true, false])('bounds Android probe retries after disconnect (cancel = %s)', async cancel => {
  const calls = mockRequests([], { privateHub: true });
  const respond = calls.getMockImplementation()!;
  let reads = 0;
  calls.mockImplementation(async (url, init) => {
    if (url === backend + '/api/v1/engines') {
      reads++;
      throw new TypeError('Failed to fetch');
    }
    return respond(url, init);
  });
  const connected = mountConnection(backend);
  await waitFor(() => expect(reads).toBe(1));
  if (cancel) {
    fireEvent.click(screen.getByRole('button', { name: 'Back to connection options' }));
    await new Promise(resolve => setTimeout(resolve, 450));
  } else {
    await screen.findByRole('alert');
  }
  expect(reads).toBe(cancel ? 1 : 2);
  expect(Boolean(screen.queryByRole('alert'))).toBe(!cancel);
  expect(connected).not.toHaveBeenCalled();
  expect(getApiTarget()).toBeNull();
});

it('does not automatically repeat a device code POST on disconnect', async () => {
  const calls = mockRequests([], { privateHub: true });
  calls.mockResolvedValueOnce({
    ok: true, json: async () => ({ issuer: portal, use_current_hub: true }),
  } as Response);
  calls.mockRejectedValueOnce(new TypeError('Connection closed'));
  mountConnection(backend);
  expect((await screen.findByRole('alert')).textContent).toMatch(/Could not reach/);
  expect(calls.mock.calls.map(([url]) => url)).toEqual([
    backend + '/api/v1/portal/config', backend + '/api/v1/portal/device/code',
  ]);
  expect(getApiTarget()).toBeNull();
});

it('never falls back to hosted discovery when the private config remains unreachable', async () => {
  const calls = mockRequests([], { privateHub: true });
  calls.mockRejectedValue(new TypeError('Connection closed'));
  mountConnection(backend);
  await screen.findByRole('alert');
  expect(calls.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(backend + '/api/v1/portal/config'));
});

it.each(['http://phone.local', 'https://user@server.test', backend + '/view', backend + '?secret', backend + '#grant'])(
  'rejects unsafe private Hub addresses before making requests (%s)', async address => {
    const calls = mockRequests([]);
    mountConnection(address);
    expect((await screen.findByRole('alert')).textContent).toMatch(/HTTPS address/);
    expect(calls).not.toHaveBeenCalled();
  },
);

it('connects to one verified server and uses its Portal token for protected API calls', async () => {
  const calls = mockRequests([entry]);
  const onConnected = mountConnection();
  const approvalLink = await screen.findByRole('link', { name: 'Open CI Portal' });
  expect(approvalLink.getAttribute('href')).toBe(`${portal}/device?user_code=ABCD-EFGH`);
  expect(screen.getByText('ABCD-EFGH')).toBeTruthy();

  await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
  expect(getApiTarget()).toBe(backend);
  expect(calls.mock.calls.map(([url]) => String(url))).toEqual([
    '/api/v1/portal/config',
    '/api/v1/portal/device/code',
    '/api/v1/portal/device/token',
    '/api/v1/portal/device/token',
    '/api/v1/portal/apps',
    `${backend}/healthz`,
    `${backend}/api/v1/engines`,
  ]);
  expect(JSON.parse(String(calls.mock.calls[1][1]?.body))).toMatchObject({
    client_id: 'ci-photo-time-machine', scope: 'openid',
  });
  expect(calls.mock.calls[4][1]?.headers).toEqual({ Authorization: 'Bearer portal-token' });
  expect(calls.mock.calls[5][1]?.headers).toEqual({ Authorization: 'Bearer portal-token' });
  expect(calls.mock.calls[6][1]?.headers).toEqual({ Authorization: 'Bearer portal-token' });
  for (const [, init] of calls.mock.calls) expect(init?.credentials).toBe('omit');
  expect(localStorage.getItem('ci_api_base')).toBeNull();
});

it('refreshes a newly paired Hub without asking for device approval a second time', async () => {
  const apps: unknown[] = [];
  const calls = mockRequests(apps);
  const onConnected = mountConnection();
  const refresh = await screen.findByRole('button', { name: 'Refresh Hubs' });
  apps.push(entry);
  fireEvent.click(refresh);
  await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
  expect(getApiTarget()).toBe(backend);
  const requests = calls.mock.calls.map(([url]) => String(url));
  expect(requests.filter((url) => url.endsWith('/device/code'))).toHaveLength(1);
  expect(requests.filter((url) => url.endsWith('/portal/apps'))).toHaveLength(2);
});

it('waits for a choice when multiple Hubs are available', async () => {
  const other = 'https://studio-photo.example.test';
  const calls = mockRequests([entry, { url: other, deviceName: 'Studio Hub', reach: 'public' }]);
  const onConnected = mountConnection();
  const choose = await screen.findByRole('button', { name: /Studio Hub/ });
  expect(onConnected).not.toHaveBeenCalled();
  expect(calls.mock.calls).toHaveLength(5);

  fireEvent.click(choose);
  await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
  expect(getApiTarget()).toBe(other);
});

it('offers a manual address when discovery returns only local or invalid endpoints', async () => {
  const calls = mockRequests([
    { ...entry, reach: 'this-machine' },
    { ...entry, url: 'http://photo.example.test' },
    { ...entry, url: 'https://name:password@my-photo.example.test' },
  ]);
  const onConnected = mountConnection();
  expect(await screen.findByRole('heading', { name: 'No reachable servers found' })).toBeTruthy();
  expect(screen.getByText(/This machine only/)).toBeTruthy();
  expect(onConnected).not.toHaveBeenCalled();
  expect(calls.mock.calls).toHaveLength(5);
  fireEvent.click(screen.getByRole('button', { name: 'Enter a server address instead' }));
  expect(screen.getByRole('button', { name: 'Sign in with CI Portal' })).toBeTruthy();
});

it('does not replace the current address when a discovered address fails the probe', async () => {
  setApiTarget('https://current.example.test');
  mockRequests([entry], { backendHealthy: false });
  const onConnected = mountConnection();
  expect((await screen.findByRole('alert', {}, { timeout: 4000 })).textContent).toMatch(/Could not connect to Living room Hub/);
  expect(getApiTarget()).toBe('https://current.example.test');
  expect(onConnected).not.toHaveBeenCalled();
});

it('cancels pending sign-in when switching to a manual address', async () => {
  const calls = mockRequests([entry], { pending: true });
  mountConnection();
  await screen.findByRole('link', { name: 'Open CI Portal' });
  await waitFor(() => expect(calls.mock.calls).toHaveLength(3));
  fireEvent.click(screen.getByRole('button', { name: 'Enter a server address instead' }));
  expect(calls.mock.calls[2][1]?.signal?.aborted).toBe(true);
  expect(screen.queryByText('Waiting for approval')).toBeNull();
  expect(getApiTarget()).toBeNull();
});

it('keeps the same mobile code visible during relay recovery and lets the user cancel', async () => {
  const calls = mockRequests([], { privateHub: true, pending: true, recovering: true });
  const connected = mountConnection(backend);
  await screen.findByText(/Reconnecting to CI Portal with this code/);
  expect(screen.getByText('ABCD-EFGH')).toBeTruthy();
  await waitFor(() => expect(calls.mock.calls.filter(([url]) => String(url).endsWith('/token'))).toHaveLength(2));
  fireEvent.click(screen.getByRole('button', { name: 'Back to connection options' }));
  expect(calls.mock.calls.filter(([url]) => String(url).endsWith('/code'))).toHaveLength(1);
  expect(calls.mock.calls[3][1]?.signal?.aborted).toBe(true);
  expect(connected).not.toHaveBeenCalled();
});
