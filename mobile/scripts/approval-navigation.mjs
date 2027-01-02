// The browser approving an Android device grant runs separately from the APK.
// A network change or a cold verifier restart can interrupt the first GET.
// Stop at response commit so later failures (including form submissions) cannot
// cause this helper to repeat a navigation.
export async function openApprovalPage(page, issuer, address) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.origin !== issuer || url.username || url.password ||
      !['/private', '/device'].includes(url.pathname) || url.hash) {
    throw new Error('Expected a Portal sign-in or device approval page.');
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await page.goto(url.href, { waitUntil: 'commit' });
    } catch (error) {
      // Match the navigation error itself. The URL and call log can contain arbitrary text.
      const interrupted = /^(?:page\.goto: )?net::ERR_(?:CERT_VERIFIER_CHANGED|NETWORK_CHANGED)(?:\s|$)/;
      if (attempt >= 2 || !interrupted.test(error.message)) throw error;
      await page.waitForTimeout(500 * (attempt + 1));
    }
  }
}
