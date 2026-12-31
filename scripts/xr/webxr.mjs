// Run the built viewer on an intercepted origin with a local Photo export.
// IWER and Playwright are installed only in this test project.
import { chromium } from 'playwright';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';

const { values: { build, scene, aspect, distance, drop, twice, camera } } = parseArgs({ options: {
  build: { type: 'string', default: resolve(import.meta.dirname, '../../web-server/client/build') },
  scene: { type: 'string' },
  camera: { type: 'string' },
  distance: { type: 'string', default: '3' },
  aspect: { type: 'string', default: '1.7777777778' },
  drop: { type: 'string' },
  twice: { type: 'boolean' },
} });
if ((twice || drop !== undefined) && !['metadata', 'file'].includes(drop)) {
  throw new Error('Use --drop metadata or --drop file, optionally with --twice');
}
if (!scene?.toLowerCase().endsWith('.ply') || !statSync(scene).isFile()) {
  throw new Error('Supply --scene <Photo.ply> and optionally --build <viewer build directory>');
}
const root = resolve(build);
const index = join(root, 'index.html');
assert(statSync(index).isFile(), 'Build the Photo viewer first');
if (camera !== undefined) {
  assert(camera.toLowerCase().endsWith('.y4m') && statSync(camera).isFile(),
    'Use --camera with a local .y4m recording of a moving face');
  assert(statSync(join(root, 'static/mediapipe/face_landmarker.task'), { throwIfNoEntry: false })?.isFile(),
    'The camera check requires a viewer built with REACT_APP_BUNDLE_FACE_LANDMARKER=1');
}
const origin = 'https://photo.test';
// PLY carries the points. Photo supplies depth_camera separately in the asset response.
assert(+distance > 0.05 && +distance < 100 && +aspect > 0 && +aspect < 100, 'Invalid depth camera');
const asset = {
  depth_camera: { distance: Number(distance), aspect: Number(aspect) },
  asset_id: 'a_0000000000000001', kind: 'splat', engine: 'depth-image', owner: 'fixture',
  source_type: 'image', source_origin: 'upload', source_filenames: ['fixture.jpg'],
  temporal: false, formats: { ply: 'fixture.ply' }, share_url: '', created_at: '2026-01-01T00:00:00Z',
};
const api = '/api/v1/assets/' + asset.asset_id;
const view = '/view/' + asset.asset_id;

// Full Chromium supports GPU-backed WebGL in headless mode. Linux ANGLE
// needs an explicit GL backend on hosts where it would pick SwiftShader.
const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chromium' }),
  args: ['--enable-webgl', '--enable-gpu',
    ...(camera ? ['--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + resolve(camera)] : []),
    ...(process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=gl'] : [])],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const errors = [];
  const reads = [];
  let remaining = drop ? (twice ? 2 : 1) : 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (camera && (url.origin !== origin || route.request().method() !== 'GET')) {
      errors.push('Unexpected external request or upload during the camera check');
    }
    if (url.origin === origin && url.pathname === '/api/v1/jobs' && route.request().method() === 'POST') {
      errors.push('Opening an existing scene tried to submit a job');
    }
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    const path = url.pathname;
    if (path === view) return route.fulfill({ path: index });
    const isFile = path === api + '/file' && url.searchParams.get('format') === 'ply';
    if (path === api || isFile) {
      const kind = isFile ? 'file' : 'metadata';
      reads.push(kind);
      if (drop === kind && remaining > 0) {
        remaining--;
        return route.abort('connectionclosed');
      }
      if (!isFile) return route.fulfill({ json: asset });
      return route.fulfill({ path: resolve(scene), contentType: 'application/octet-stream' });
    }
    if (path === '/api/v1/assets') return route.fulfill({ json: { assets: [asset] } });
    const file = resolve(root, '.' + path);
    if (file.startsWith(root + sep) && statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return route.fulfill({ path: file });
    }
    return route.fulfill({ status: 404 });
  });

  const iwer = readFileSync(join(import.meta.dirname, 'node_modules/iwer/build/iwer.min.js'), 'utf8');
  function install() {
    localStorage.setItem('ci_api_base', 'same-origin');
    const device = new IWER.XRDevice(IWER.metaQuest3);
    device.stereoEnabled = true;
    device.installRuntime({ forceInstall: true });
    window.testHeadset = device;
    window.measured = { frames: 0, selects: 0 };
    const getPose = XRFrame.prototype.getViewerPose;
    const seen = new WeakSet();
    XRFrame.prototype.getViewerPose = function (space) {
      const pose = getPose.call(this, space);
      if (pose?.views.length === 2 && pose.views[0].eye === 'left' && pose.views[1].eye === 'right'
          && !seen.has(this)) {
        seen.add(this);
        window.measured.frames++;
      }
      return pose;
    };
  }
  await page.addInitScript({ content: iwer + '\n;(' + install.toString() + ')();' });
  if (camera) {
    await page.context().grantPermissions([], { origin });
    await page.addInitScript(() => {
      // Measure the rendered photo separately from the detector's own GL context.
      const gl = WebGL2RenderingContext.prototype;
      const locations = new WeakSet();
      const lookup = gl.getUniformLocation;
      const write = gl.uniformMatrix4fv;
      gl.getUniformLocation = function (program, name) {
        const location = lookup.call(this, program, name);
        if (location && name === 'projectionMatrix') locations.add(location);
        return location;
      };
      gl.uniformMatrix4fv = function (location, ...args) {
        const samples = window.cameraProjections;
        if (samples && samples.size < 5 && locations.has(location) && this.canvas.isConnected) {
          samples.add(Array.from(args[1]).slice(0, 16).map(n => n.toFixed(6)).join(','));
        }
        return write.call(this, location, ...args);
      };
    });
  }
  await page.goto(origin + view);
  const beforeManualRetry = drop === 'file' ? ['metadata', 'file', 'file'] : ['metadata', 'metadata'];
  if (twice) {
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    await retry.waitFor();
    assert.deepEqual(reads, beforeManualRetry);
    await retry.click();
  }
  await page.locator('[data-splat-status=ready]').waitFor({ state: 'attached', timeout: 60000 });
  console.log('Scene loaded');
  const tracking = page.getByRole('button', { name: 'Magic Window head tracking', exact: true });
  if (camera) {
    await tracking.click();
    const retry = page.getByRole('button', { name: 'Retry camera', exact: true });
    await retry.waitFor();
    await page.context().grantPermissions(['camera'], { origin });
    await retry.click();
    await page.getByRole('button', { name: 'Recentre', exact: true }).click({ timeout: 45000 });
    await page.evaluate(() => {
      const stream = document.querySelector('.viewer-camera-source').srcObject;
      if (stream.getAudioTracks().length) throw new Error('Unexpected microphone access');
      window.cameraTrack = stream.getVideoTracks()[0];
      window.cameraProjections = new Set();
    });
    await page.waitForFunction(() => window.cameraProjections.size >= 5);
    console.log('Camera retry and changing photo projection verified');
  }
  const enter = page.getByRole('button', { name: 'Enter headset view', exact: true });
  await enter.click();
  await page.getByRole('button', { name: 'Exit headset view', exact: true }).waitFor();
  await page.waitForFunction(() => window.measured.frames >= 10, undefined, { polling: 100, timeout: 60000 });
  if (camera) {
    await page.waitForFunction(() => window.cameraTrack.readyState === 'ended');
    assert.equal(await tracking.count(), 0);
  }
  console.log('Stereo running');
  await page.evaluate(() => {
    const device = window.testHeadset;
    device.activeSession.addEventListener('select', () => window.measured.selects++);
    device.controllers.right.connected = true;
    device.controllers.right.quaternion.set(0, 0, 0, 1);
  });
  // Aim at the left and right in-headset controls. Wait for rendered frames
  // between input changes so the slower software renderer sees each edge.
  for (const x of [-0.32, 0.32]) {
    for (const value of [0, 1, 0]) {
      const before = await page.evaluate(({ x, value }) => {
        const device = window.testHeadset;
        const hand = device.controllers.right;
        hand.position.set(device.position.x + x, device.position.y - 0.48, device.position.z - 0.35);
        hand.updateButtonValue('trigger', value);
        return window.measured.frames;
      }, { x, value });
      await page.waitForFunction(n => !window.testHeadset.activeSession || window.measured.frames >= n + 2,
        before, { polling: 50 });
    }
  }
  await page.waitForFunction(() => !window.testHeadset.activeSession);
  await enter.waitFor();
  if (camera) {
    await tracking.waitFor();
    assert.equal(await tracking.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.viewer-camera-source').count(), 0);
    console.log('Camera released on entry and stayed off on exit');
  }
  const stats = await page.evaluate(() => window.measured);
  assert.equal(stats.selects, 2);
  assert.deepEqual(errors, []);
  if (drop) {
    // Manual recovery fetches fresh metadata before starting exactly one download.
    const expected = twice ? [...beforeManualRetry, 'metadata', 'file'] : ['metadata', drop, 'file'];
    assert.deepEqual(reads, expected);
    console.log('Scene requests:', reads.join(' → '));
  }
  console.log('PASS IWER Quest 3, %d stereo frames, two controller selections, returned to Photo', stats.frames);
} finally {
  await browser.close();
}
