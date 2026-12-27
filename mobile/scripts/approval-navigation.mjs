// The browser approving an Android device grant runs separately from the APK.
// Chromium can replace its verifier during cold start, cancelling the first GET.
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
      if (attempt >= 2 || !/\bnet::ERR_CERT_VERIFIER_CHANGED\b/.test(error.message)) throw error;
      await page.waitForTimeout(500 * (attempt + 1));
    }
  }
}
