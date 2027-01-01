const { chromium } = require('playwright-core');
const { mkdirSync, existsSync } = require('node:fs');
const { resolve, sep } = require('node:path');
const assert = require('node:assert/strict');

async function check(site, output) {
  const root = resolve(site);
  mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    for (const [width, height] of [[320, 720], [390, 844], [1440, 960]]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
      page.setDefaultTimeout(10_000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      // Serve the checked bundle only. No analytics, OAuth or network traffic.
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        const path = resolve(root, '.' + decodeURIComponent(url.pathname), url.pathname.endsWith('/') ? 'index.html' : '');
        if (url.origin !== 'http://localhost' || !path.startsWith(root + sep) || !existsSync(path)) {
          return route.abort();
        }
        return route.fulfill({ path });
      });
      await page.goto('http://localhost/');
      await page.locator('h1').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      async function capture(name) {
        await page.screenshot({ path: resolve(output, name + '-' + width + '.png'), animations: 'disabled' });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 1, name + ' overflows at ' + width + ' by ' + overflow + 'px');
        assert.deepEqual(errors, []);
      }
      await capture('home');
      const action = page.getByRole('button', { name: 'Connect Hub' });
      const bounds = await action.boundingBox();
      assert.ok(bounds.width >= 44 && bounds.height >= 44, 'Small action target at ' + width);
      assert.equal(await action.getAttribute('aria-haspopup'), 'dialog');
      await action.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      await capture('connect');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

check(...process.argv.slice(2)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
