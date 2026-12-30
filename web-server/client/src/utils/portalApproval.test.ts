import { webcrypto } from 'crypto';
import { PortalSignIn, waitForPortalApproval } from './portalDiscovery';

const cryptoBeforeTest = Object.getOwnPropertyDescriptor(global, 'crypto');
const fetchBeforeTest = global.fetch;
const nextTask = window.setTimeout.bind(window);
const grant = { access_token: 'test-grant', expires_in: 60 };
const poll = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();

function response(status: number, body: object, retryAfter?: string): Response {
  return {
    ok: status === 200, status, json: async () => body,
    headers: new Headers(retryAfter ? { 'Retry-After': retryAfter } : {}),
  } as Response;
}

function approval(lifetimeMs = 120000): PortalSignIn {
  return {
    code: 'ABCD-EFGH', deviceCode: 'single-use', intervalMs: 5000,
    expiresAt: Date.now() + lifetimeMs, verificationUrl: 'https://issuer.test/device',
    endpoint: { issuer: 'https://issuer.test', viaServer: true, nativeOrigin: 'https://photo.test:8443' },
  };
}

function delayedGrant(ms: number) {
  poll.mockImplementationOnce((_, init) => new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => resolve(response(200, grant)), ms);
    init?.signal?.addEventListener('abort', () => {
      window.clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    });
  }));
}

async function advance(ms: number) {
  jest.advanceTimersByTime(ms);
  // Allow the fetch and body promises to settle before moving the fake clock.
  await new Promise<void>(resolve => nextTask(resolve, 0));
}

beforeEach(() => {
  jest.useFakeTimers();
  Object.defineProperty(global, 'crypto', { value: webcrypto, configurable: true });
  poll.mockReset();
  global.fetch = poll;
});

afterEach(() => {
  if (cryptoBeforeTest) Object.defineProperty(global, 'crypto', cryptoBeforeTest);
  else Reflect.deleteProperty(global, 'crypto');
  global.fetch = fetchBeforeTest;
  jest.useRealTimers();
});

it('keeps a slow single-use token exchange alive across a cold Hub start', async () => {
  delayedGrant(15000);
  const result = waitForPortalApproval(approval(), new AbortController().signal);
  await advance(5000);
  await advance(12000);
  expect(poll.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await advance(3000);
  await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
  expect(poll).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it.each([408, 429, 502, 503, 504])('backs off on temporary HTTP %i without a second code', async status => {
  poll.mockResolvedValueOnce(response(status, {}, '14'))
    .mockResolvedValueOnce(response(200, grant));
  const result = waitForPortalApproval(approval(), new AbortController().signal);
  await advance(5000);
  await advance(13999);
  expect(poll).toHaveBeenCalledTimes(1);
  await advance(1);
  await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
  expect(poll).toHaveBeenCalledTimes(2);
  for (const [url, init] of poll.mock.calls) {
    expect(url).toBe('https://photo.test:8443/api/v1/portal/device/token');
    expect(JSON.parse(String(init?.body)).device_code).toBe('single-use');
  }
});

it('preserves slow_down and backs off again if the connection drops', async () => {
  poll.mockResolvedValueOnce(response(400, { error: 'slow_down' }))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(response(200, grant));
  const result = waitForPortalApproval(approval(), new AbortController().signal);
  await advance(5000);
  await advance(9999);
  expect(poll).toHaveBeenCalledTimes(1);
  await advance(1);
  await advance(19999);
  expect(poll).toHaveBeenCalledTimes(2);
  await advance(1);
  await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
});

it.each([
  [400, 'access_denied', /declined/i], [400, 'expired_token', /expired/i],
  [400, 'invalid_grant', /new sign-in/i], [500, 'server_error', /new sign-in/i],
  [503, 'access_denied', /declined/i],
] as const)('stops on HTTP %i with %s', async (status, error, message) => {
  poll.mockResolvedValueOnce(response(status, { error }));
  await Promise.all([
    expect(waitForPortalApproval(approval(), new AbortController().signal)).rejects.toThrow(message),
    advance(5000),
  ]);
  expect(poll).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('stops an in-flight poll at code expiry', async () => {
  delayedGrant(15000);
  const result = waitForPortalApproval(approval(9000), new AbortController().signal);
  await advance(5000);
  await Promise.all([expect(result).rejects.toThrow(/expired/i), advance(4000)]);
  expect(poll.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

it('aborts a slow token exchange when the user cancels', async () => {
  const attempt = new AbortController();
  delayedGrant(15000);
  const result = waitForPortalApproval(approval(), attempt.signal);
  await advance(5000);
  attempt.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await advance(90000);
  expect(poll).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('bounds a stalled exchange and retries only after backing off', async () => {
  delayedGrant(90000);
  poll.mockResolvedValueOnce(response(200, grant));
  const result = waitForPortalApproval(approval(), new AbortController().signal);
  await advance(5000);
  await advance(40000);
  expect(poll.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await advance(9999);
  expect(poll).toHaveBeenCalledTimes(1);
  await advance(1);
  await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
});

it('stops at code expiry when the relay asks for a longer wait', async () => {
  poll.mockResolvedValueOnce(response(503, { error: 'temporarily_unavailable' }, '120'));
  const result = waitForPortalApproval(approval(60000), new AbortController().signal);
  await advance(5000);
  await Promise.all([expect(result).rejects.toThrow(/expired/i), advance(55000)]);
  expect(poll).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('recovers a dropped response with the same private proof and acknowledges receipt', async () => {
  const attempt = approval();
  Object.assign(attempt.endpoint, { delivery: true });
  poll.mockRejectedValueOnce(new TypeError('connection closed after approval'))
    .mockResolvedValueOnce(response(200, grant))
    .mockResolvedValueOnce(response(204, {}));
  const result = waitForPortalApproval(attempt, new AbortController().signal);
  await advance(5000);
  await advance(10000);
  await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
  expect(poll).toHaveBeenCalledTimes(3);
  const [first, retry, ack] = poll.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(first.delivery_key).toMatch(/^[0-9a-f]{64}$/);
  expect(retry).toEqual(first);
  expect(ack).toMatchObject({device_code: first.device_code, delivery_key: first.delivery_key});
  expect(poll.mock.calls[2][0]).toBe('https://photo.test:8443/api/v1/portal/device/ack');
  expect(JSON.stringify(ack)).not.toContain(grant.access_token);
});

it('recovers a truncated body and keeps the grant when acknowledgement is lost', async () => {
  const keys = [];
  for (let i = 0; i < 2; i++) {
    const attempt = approval();
    attempt.endpoint.delivery = true;
    poll.mockReset().mockResolvedValueOnce({
      status: 200, ok: true, json: async () => { throw new TypeError('truncated'); },
    } as unknown as Response).mockResolvedValueOnce(response(200, grant))
      .mockRejectedValueOnce(new TypeError('ack dropped'));
    const result = waitForPortalApproval(attempt, new AbortController().signal);
    await advance(5000);
    await advance(10000);
    await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
    expect(poll).toHaveBeenCalledTimes(3);
    keys.push(JSON.parse(String(poll.mock.calls[0][1]?.body)).delivery_key);
  }
  expect(keys[0]).not.toEqual(keys[1]);
});

it.each([true, false])('does not send delivery keys to legacy or direct endpoints (viaServer %s)', async viaServer => {
  const attempt = approval();
  attempt.endpoint = { issuer: 'https://issuer.test', viaServer, delivery: !viaServer };
  poll.mockResolvedValueOnce(response(200, grant));
  const result = waitForPortalApproval(attempt, new AbortController().signal);
  await advance(5000);
  await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
  expect(poll).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(poll.mock.calls[0][1]?.body))).not.toHaveProperty('delivery_key');
});

it.each([false, true])('resumes the Portal interval after recovery (slow_down %s)', async throttled => {
  const retrying = jest.fn();
  if (throttled) poll.mockResolvedValueOnce(response(400, { error: 'slow_down' }));
  poll.mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(response(400, { error: 'authorization_pending' }))
    .mockResolvedValueOnce(response(200, grant));
  const result = waitForPortalApproval(approval(), new AbortController().signal, retrying);
  const base = throttled ? 10000 : 5000;
  if (throttled) await advance(5000);
  await advance(base);
  expect(retrying).toHaveBeenLastCalledWith(true);
  await advance(2 * base);
  expect(retrying).toHaveBeenLastCalledWith(false);
  const count = poll.mock.calls.length;
  await advance(base - 1);
  expect(poll).toHaveBeenCalledTimes(count);
  await advance(1);
  expect(poll).toHaveBeenCalledTimes(count + 1);
  await expect(result).resolves.toMatchObject({ accessToken: 'test-grant' });
});
