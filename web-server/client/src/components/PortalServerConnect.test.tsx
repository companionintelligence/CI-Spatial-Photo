import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getApiTarget, resetApiTargetCache, setApiTarget } from '../utils/apiTarget';
import PortalServerConnect from './PortalServerConnect';
import { clearPortalSession } from '../utils/portalSession';

const portal = 'https://hub.ci.computer';
const backend = 'https://my-photo.example.test';
const entry = { deviceName: 'Living room Hub', url: backend, reach: 'public' };
const originalFetch = global.fetch;

function mockRequests(
  apps: unknown[],
  { backendHealthy = true, pending = false } = {},
) {
  let polls = 0;
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    function json(body: unknown, ok = true) {
      return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
    }

    const request = new URL(String(input), window.location.origin);
    if (request.pathname === '/api/v1/portal/config') return json({ issuer: portal });
    if (request.origin === window.location.origin) {
      if (request.pathname === '/api/v1/portal/device/code') {
        return json({ device_code: 'device-secret', user_code: 'ABCD-EFGH', interval: 0.01, expires_in: 600 });
      }
      if (request.pathname === '/api/v1/portal/device/token') {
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

function mountConnection() {
  const onConnected = jest.fn();
  function Connection() {
    const [active, setActive] = useState(false);
    return <PortalServerConnect active={active} setActive={setActive} onConnected={onConnected} />;
  }
  render(<Connection />);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with CI Portal' }));
  return onConnected;
}

beforeEach(() => { setApiTarget(null); });
afterEach(() => {
  clearPortalSession();
  global.fetch = originalFetch;
  localStorage.clear();
  resetApiTargetCache();
});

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
