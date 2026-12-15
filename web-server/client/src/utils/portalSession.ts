/** A Portal bearer belongs only to the server selected during this sign-in.
 * Keep it in memory: a reload or expired grant requires a new device approval.
 */
type PortalSession = { target: string; token: string; expiresAt: number };

let current: PortalSession | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function changed() {
  listeners.forEach((listener) => listener());
}

export function portalAccessToken(target: string | null): string | null {
  if (current && Date.now() >= current.expiresAt) clearPortalSession();
  return target && current?.target === target ? current.token : null;
}

export function setPortalSession(target: string, token: string, expiresAt: number): void {
  if (!target || !token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('The Portal sign-in has expired. Start a new sign-in.');
  }
  clearPortalSession();
  const session = { target, token, expiresAt };
  current = session;
  expiryTimer = setTimeout(() => {
    if (current === session) clearPortalSession();
  }, expiresAt - Date.now());
  changed();
}

export function clearPortalSession(): void {
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  expiryTimer = null;
  if (current !== null) {
    current = null;
    changed();
  }
}

export function subscribePortalSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
