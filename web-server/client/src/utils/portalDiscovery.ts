import { nativeShell } from './nativeShell';

const PORTAL_ORIGIN = 'https://hub.ci.computer';
const CLIENT_ID = 'ci-photo-time-machine';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const REQUEST_TIMEOUT_MS = 12000;
// Portal consumes an approved device code once. Give the relay's 30s exchange
// time to return through a cold Hub before cancelling the browser request.
const TOKEN_TIMEOUT_MS = 40000;
const PHOTO_WEB_ORIGINS = new Set([
  'https://photo.ci.computer',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

export interface PortalSignIn {
  code: string;
  deviceCode: string;
  verificationUrl: string;
  expiresAt: number;
  intervalMs: number;
  endpoint: PortalEndpoint;
}

export interface PortalEndpoint {
  issuer: string;
  viaServer: boolean;
  useCurrentHub?: boolean;
  delivery?: boolean;
  /** Entered in the native picker. Never read this origin from a server response. */
  nativeOrigin?: string;
}

export interface PortalGrant {
  accessToken: string;
  expiresAt: number;
}

export interface PortalBackend {
  url: string;
  name: string;
  reach: 'public' | 'tailnet';
}

export interface PortalBackends {
  servers: PortalBackend[];
  localOnly: number;
}

export function canDiscoverPortalBackend(): boolean {
  return typeof window !== 'undefined' &&
    (nativeShell() !== null || ['http:', 'https:'].includes(window.location.protocol));
}

function privateOrigin(input: string): string {
  const message = 'Enter the HTTPS address of your Photo server, including its port if needed.';
  const value = input.trim();
  if (!nativeShell() || !/^https:\/\/[^\s/?#@\\]+\/?$/i.test(value)) throw new Error(message);
  try {
    return new URL(value).origin;
  } catch {
    throw new Error(message);
  }
}

async function portalEndpoint(signal: AbortSignal, nativeHub?: string): Promise<PortalEndpoint> {
  if (nativeHub === undefined && (nativeShell() !== null || PHOTO_WEB_ORIGINS.has(window.location.origin))) {
    return { issuer: PORTAL_ORIGIN, viaServer: false };
  }
  const nativeOrigin = nativeHub === undefined ? undefined : privateOrigin(nativeHub);
  const config = () => requestJson(`${nativeOrigin ?? ''}/api/v1/portal/config`, {}, signal);
  // Recover a dropped connection only for the anonymous configuration GET.
  const { ok, body } = await config().catch(async error => {
    if (signal.aborted || !(error instanceof TypeError || error?.name === 'AbortError')) throw error;
    await delay(350, signal);
    return config();
  });
  if (!ok || typeof body?.issuer !== 'string') {
    throw new Error('This Photo Time Machine server has no CI Portal issuer configured.');
  }
  if (nativeOrigin && body.use_current_hub !== true) {
    throw new Error('This Photo server does not support private Portal sign-in. Check the server address.');
  }
  const issuer = new URL(body.issuer);
  if (issuer.protocol !== 'https:' || issuer.href !== `${issuer.origin}/`) {
    throw new Error('This Photo Time Machine server returned an invalid CI Portal issuer.');
  }
  return {
    issuer: issuer.origin, viaServer: true, useCurrentHub: body.use_current_hub === true, nativeOrigin,
    delivery: body.device_delivery === true && body.use_current_hub === true &&
      (nativeOrigin !== undefined || window.location.protocol === 'https:'),
  };
}

function portalPath(endpoint: PortalEndpoint, path: string): string {
  if (!endpoint.viaServer) return new URL(path, endpoint.issuer).href;
  const base = endpoint.nativeOrigin ?? '';
  if (path === '/api/auth/device/code') return base + '/api/v1/portal/device/code';
  if (path === '/api/auth/device/token') return base + '/api/v1/portal/device/token';
  if (path === '/api/auth/device/ack') return base + '/api/v1/portal/device/ack';
  if (path === `/api/users/me/apps?slug=${CLIENT_ID}`) return '/api/v1/portal/apps';
  throw new Error('Unsupported Portal route');
}

async function requestJson(url: string, init: RequestInit, signal: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const request = new AbortController();
  const abort = () => request.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timeout = window.setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: request.signal,
    });
    const body = await response.json().catch(() => null);
    if (request.signal.aborted) throw new DOMException('Request cancelled', 'AbortError');
    return { ok: response.ok, status: response.status, body, retryAfter: response.headers?.get('Retry-After') };
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

function devicePost(
  endpoint: PortalEndpoint, path: 'code' | 'token', values: Record<string, string>,
  signal: AbortSignal, timeoutMs?: number,
) {
  return requestJson(portalPath(endpoint, `/api/auth/device/${path}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...values, client_id: CLIENT_ID }),
  }, signal, timeoutMs);
}

const positiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export async function startPortalSignIn(signal: AbortSignal, nativeHub?: string): Promise<PortalSignIn> {
  const endpoint = await portalEndpoint(signal, nativeHub);
  const shell = nativeShell();
  const platform = shell === 'ios' ? 'iOS' : shell === 'android' ? 'Android' : shell === 'desktop' ? 'Desktop' : 'Web browser';
  const { ok, body } = await devicePost(endpoint, 'code', {
    scope: 'openid',
    device_name: 'Photo Time Machine',
    device_platform: platform,
  }, signal);

  if (!ok && body?.error === 'invalid_client') {
    throw new Error('CI Portal sign-in is not available for Photo Time Machine yet. You can enter the server address instead.');
  }
  if (!ok || typeof body?.device_code !== 'string' || !body.device_code ||
      typeof body.user_code !== 'string' || !/^[A-Z]{4}-?[A-Z]{4}$/.test(body.user_code) ||
      !positiveNumber(body.expires_in)) {
    throw new Error('CI Portal could not start sign-in. Try again in a moment.');
  }

  const code = body.user_code.replace('-', '').replace(/^(....)/, '$1-');
  const url = new URL('/device', endpoint.issuer);
  url.searchParams.set('user_code', body.user_code);
  return {
    code,
    deviceCode: body.device_code,
    verificationUrl: url.href,
    expiresAt: Date.now() + body.expires_in * 1000,
    intervalMs: positiveNumber(body.interval) ? body.interval * 1000 : 5000,
    endpoint,
  };
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new DOMException('Sign-in cancelled', 'AbortError'));
    };
    const timer = window.setTimeout(finish, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

function pollBackoff(interval: number): number {
  // Preserve any longer slow_down interval already required by Portal.
  return Math.max(interval, Math.min(interval * 2, 30000));
}

function retryDelay(value?: string | null): number {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

export async function waitForPortalApproval(
  signIn: PortalSignIn, signal: AbortSignal, onRetry?: (retrying: boolean) => void,
): Promise<PortalGrant> {
  // The proof lives only in this polling attempt. A device code alone cannot
  // retrieve a lost grant. Direct Portal requests and older Hubs stay unchanged.
  const delivery = signIn.endpoint.viaServer && signIn.endpoint.delivery
    ? Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
    : undefined;
  // Portal slow_down applies for the whole sign-in. Transport backoff only
  // applies until the issuer answers again.
  let portalInterval = signIn.intervalMs;
  let interval = portalInterval;
  let retryAfter = 0;
  while (Date.now() < signIn.expiresAt) {
    await delay(Math.min(Math.max(interval, retryAfter), signIn.expiresAt - Date.now()), signal);
    retryAfter = 0;
    const remaining = signIn.expiresAt - Date.now();
    if (remaining <= 0) break;

    let result;
    try {
      result = await devicePost(signIn.endpoint, 'token', {
        grant_type: DEVICE_GRANT,
        device_code: signIn.deviceCode,
        ...(delivery ? { delivery_key: delivery } : {}),
      }, signal, Math.min(TOKEN_TIMEOUT_MS, remaining));
    } catch (error) {
      if (signal.aborted) throw error;
      // RFC 8628 requires lowering the poll frequency after a connection timeout.
      onRetry?.(true);
      interval = pollBackoff(interval);
      continue;
    }

    if (Date.now() >= signIn.expiresAt) break;
    const { ok, body, status } = result;
    if (ok && typeof body?.access_token === 'string' && body.access_token &&
        positiveNumber(body.expires_in)) {
      if (delivery) {
        // Forget the sealed copy immediately. An unavailable acknowledgement
        // must not undo a successful sign-in or delay connection to the Hub.
        void requestJson(portalPath(signIn.endpoint, '/api/auth/device/ack'), {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_code: signIn.deviceCode, delivery_key: delivery }),
        }, new AbortController().signal, 3000).catch(() => {});
      }
      return { accessToken: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    }
    if (body?.error === 'authorization_pending') {
      interval = portalInterval;
      onRetry?.(false);
      continue;
    }
    if (body?.error === 'slow_down') {
      portalInterval += 5000;
      interval = portalInterval;
      onRetry?.(false);
      continue;
    }
    if (body?.error === 'expired_token') break;
    if (body?.error === 'access_denied') throw new Error('CI Portal sign-in was declined.');
    // A connection can also die after HTTP 200 but before the body arrives.
    if (delivery && ok && body === null) {
      onRetry?.(true);
      interval = pollBackoff(interval);
      continue;
    }
    // A warming gateway may return HTML or no body. Never replay a terminal
    // OAuth error (including server_error after the grant has been spent).
    if ([408, 429, 502, 503, 504].includes(status) &&
        (!body?.error || body.error === 'temporarily_unavailable')) {
      onRetry?.(true);
      interval = pollBackoff(interval);
      retryAfter = retryDelay(result.retryAfter);
      continue;
    }
    throw new Error('CI Portal could not complete sign-in. Start a new sign-in to try again.');
  }
  throw new Error('The sign-in code expired. Start a new sign-in to try again.');
}

export function parsePortalBackends(value: unknown): PortalBackends {
  if (!Array.isArray(value)) throw new Error('CI Portal returned an unexpected server list.');

  const servers = new Map<string, PortalBackend>();
  let localOnly = 0;
  for (const entry of value) {
    if (!entry || typeof entry.url !== 'string' || typeof entry.deviceName !== 'string') continue;
    if (entry.reach === 'this-machine') {
      localOnly += 1;
      continue;
    }

    if (entry.reach !== 'public' && entry.reach !== 'tailnet') continue;
    try {
      const endpoint = new URL(entry.url);
      if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') continue;
      if (endpoint.protocol !== 'https:' && !(entry.reach === 'tailnet' && endpoint.protocol === 'http:')) continue;

      servers.set(endpoint.origin, {
        url: endpoint.origin,
        name: entry.deviceName.trim() || endpoint.hostname,
        reach: entry.reach,
      });
    } catch {
      // Skip an entry that cannot name a server.
    }
  }
  return { servers: Array.from(servers.values()), localOnly };
}

// A relayed device grant is already issued through this origin. Never use
// an address supplied by the config response as the bearer destination.
export function currentHub(endpoint: PortalEndpoint, location: Pick<Location, 'protocol' | 'origin' | 'hostname'>): PortalBackend | null {
  if (!endpoint.viaServer || !endpoint.useCurrentHub || location.protocol !== 'https:') return null;
  return { url: location.origin, name: location.hostname, reach: location.hostname.endsWith('.ts.net') ? 'tailnet' : 'public' };
}

export async function findPortalBackends(token: string, signal: AbortSignal, endpoint: PortalEndpoint): Promise<PortalBackends> {
  const local = currentHub(endpoint, endpoint.nativeOrigin ? new URL(endpoint.nativeOrigin) : window.location);
  if (local) return { servers: [local], localOnly: 0 };
  const { ok, body } = await requestJson(portalPath(endpoint, `/api/users/me/apps?slug=${CLIENT_ID}`), {
    headers: { Authorization: `Bearer ${token}` },
  }, signal);
  if (!ok) throw new Error('CI Portal could not list your Photo Time Machine servers. Try signing in again.');
  return parsePortalBackends(body?.apps);
}
