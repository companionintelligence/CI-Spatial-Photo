// Attach to a Playwright BrowserContext before opening a signed-in journey.
// Keep only counts and status codes. URLs may contain private IDs and codes.
export function integrationEndpoint(url) {
  const { pathname } = new URL(url);
  if (pathname === '/api/auth/passkey/generate-authenticate-options') return 'passkey';
  if (pathname === '/api/llm/models') return 'models';
  if (pathname === '/authenticate/whoami') return 'scanAccount';
  if (/^\/(scans|sessions)\/.+\.manifest\.json$/.test(pathname)) return 'scanManifest';
  return null;
}

export function observeIntegrations(context) {
  const counts = {};
  const failures = [];
  function record(response) {
    const key = integrationEndpoint(response.url());
    if (!key) return;
    counts[key] = (counts[key] ?? 0) + 1;
    const status = response.status();
    if (!response.ok() && status !== 304) failures.push(`${key} HTTP ${status}`);
  }
  context.on('response', record);
  return () => {
    context.off('response', record);
    if (failures.length) throw new Error(failures.join(', '));
    return counts;
  };
}
