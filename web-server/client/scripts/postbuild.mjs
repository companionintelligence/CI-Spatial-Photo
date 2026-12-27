#!/usr/bin/env node
/**
 * Runs after `react-scripts build` (see the `build` script in package.json) and does the
 * two things CRA cannot do from a template:
 *
 *   1. Injects Google Analytics 4 into build/index.html — and only when a measurement ID
 *      was supplied. `public/index.html` is a static template, so it cannot say "emit this
 *      tag if a variable is set"; this can.
 *   2. Writes build/version.txt, so "which commit is live?" has an answer that is not a
 *      guess. The live bundle once differed from a clean build of origin/main by a few
 *      bytes and nothing recorded why.
 *
 * GA4 rules, each of which exists because the alternative is a known failure:
 *   - The ID comes from the environment (GA_MEASUREMENT_ID, from the repo variable of the
 *     same name in the deploy workflow) and is NEVER committed. Unset or malformed means
 *     no tag at all, not a broken one.
 *   - The init code is an external file (build/ga-init.js), not an inline <script>, so the
 *     page's CSP never needs 'unsafe-inline' for scripts.
 *   - It is idempotent. The block is fenced by markers and removed before it is written
 *     again, so running this twice — or on a build that already has the tag — leaves one
 *     tag, not two.
 *   - Direct postcard visits never load Google's script. A viewer already open on the
 *     home page can navigate to a scene with browser history. Disable history-based
 *     page changes in GA4 as documented in docs/DEPLOY-CLOUDFLARE.md.
 *   - The tag is `async` and the init only pushes onto window.dataLayer, so a blocked or
 *     unreachable googletagmanager.com costs the page nothing.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GA_START = '<!-- ga4:start -->';
const GA_END = '<!-- ga4:end -->';
const GA_INIT_FILE = 'ga-init.js';
const GA_ID_PATTERN = /^G-[A-Z0-9]+$/;

/** A measurement ID from the environment, or '' when absent or not shaped like one. */
export function readMeasurementId(env = process.env) {
  const raw = (env.GA_MEASUREMENT_ID || env.REACT_APP_GA_MEASUREMENT_ID || '').trim();
  return GA_ID_PATTERN.test(raw) ? raw : '';
}

/** Remove a previously injected GA block, if there is one. */
export function stripGa(html) {
  const start = html.indexOf(GA_START);
  if (start === -1) return html;
  const end = html.indexOf(GA_END, start);
  if (end === -1) return html;
  return html.slice(0, start) + html.slice(end + GA_END.length);
}

/** Only the first-party initializer belongs in the app shell. */
export function gaBlock() {
  return `${GA_START}<script src="/${GA_INIT_FILE}"></script>${GA_END}`;
}

/** Put the GA block just before </head>, after stripping any earlier one. */
export function injectGa(html, id) {
  const clean = stripGa(html);
  if (!id) return clean;
  if (!clean.includes('</head>')) throw new Error('index.html has no </head> to inject into');
  return clean.replace('</head>', `${gaBlock()}</head>`);
}

/** The contents of ga-init.js for an ID. */
export function gaInitSource(id) {
  return (
    `if (!location.pathname.startsWith('/view/')) {\n` +
    `  window.dataLayer=window.dataLayer||[];\n` +
    `  function gtag(){window.dataLayer.push(arguments);}\n` +
    `  gtag('js',new Date());\n` +
    `  gtag('config','${id}',{page_path:location.pathname,page_location:location.origin+location.pathname});\n` +
    `  var loader=document.createElement('script');\n` +
    `  loader.async=true;\n` +
    `  loader.src='https://www.googletagmanager.com/gtag/js?id=${id}';\n` +
    `  document.head.append(loader);\n` +
    `}\n`
  );
}

/** What is live, in one line: a commit, and whether the tree it was built from was clean. */
export function versionLine(env = process.env, cwd = process.cwd()) {
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      return '';
    }
  };
  const sha = env.GITHUB_SHA || git('rev-parse', 'HEAD') || 'unknown';
  // `build/` is gitignored, so the build itself never makes the tree look dirty.
  const dirty = sha !== 'unknown' && !env.GITHUB_SHA && git('status', '--porcelain') !== '';
  return `${sha}${dirty ? '-dirty' : ''}\n`;
}

/** Describe the compiled choices to the offline installer without publishing endpoints. */
export function viewerProfile(env = process.env) {
  const api = env.REACT_APP_API_BASE;
  const mode = api === '' ? 'same-origin' : api === undefined || api === 'prompt' ? 'prompt' : 'external';
  const localTracker = env.REACT_APP_BUNDLE_FACE_LANDMARKER === '1' ||
    env.REACT_APP_FACE_LANDMARKER_MODEL_URL === '/static/mediapipe/face_landmarker.task';
  return { schema: 1, mode, localTracker };
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const build = join(root, 'build');
  const indexPath = join(build, 'index.html');
  if (!existsSync(indexPath)) {
    console.error(`postbuild: ${indexPath} not found — run react-scripts build first`);
    process.exit(1);
  }

  const id = readMeasurementId();
  const html = readFileSync(indexPath, 'utf8');
  writeFileSync(indexPath, injectGa(html, id));
  const initPath = join(build, GA_INIT_FILE);
  if (id) {
    writeFileSync(initPath, gaInitSource(id));
    console.log(`postbuild: GA4 injected (${id})`);
  } else {
    rmSync(initPath, { force: true });
    if (process.env.GA_MEASUREMENT_ID || process.env.REACT_APP_GA_MEASUREMENT_ID) {
      console.warn('postbuild: GA_MEASUREMENT_ID is set but is not a G-… ID; GA4 not injected');
    } else {
      console.log('postbuild: no GA_MEASUREMENT_ID; GA4 not injected');
    }
  }

  // Keep the lazy ES module and its SIMD and non-SIMD WASM files together.
  const vision = join(root, 'node_modules', '@mediapipe', 'tasks-vision');
  const { version } = JSON.parse(readFileSync(join(vision, 'package.json'), 'utf8'));
  const runtime = join(build, 'static', 'mediapipe', version);
  mkdirSync(runtime, { recursive: true });
  cpSync(join(vision, 'vision_bundle.mjs'), join(runtime, 'vision.js'));
  cpSync(join(vision, 'wasm'), runtime, { recursive: true });
  if (process.env.REACT_APP_BUNDLE_FACE_LANDMARKER === '1') {
    // Never ship a login page or an incomplete download in place of a tracker.
    const file = process.env.FACE_LANDMARKER_FILE || join(root, 'face_landmarker.task');
    const model = readFileSync(file);
    if (createHash('sha256').update(model).digest('hex') !== '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff') {
      throw new Error('Expected the MediaPipe float16 v1 face_landmarker.task. See docs/UI-GUIDE.md.');
    }
    writeFileSync(join(build, 'static', 'mediapipe', 'face_landmarker.task'), model);
  }
  writeFileSync(join(build, 'hub-viewer.json'), JSON.stringify(viewerProfile()));
  writeFileSync(join(build, 'version.txt'), versionLine(process.env, root));
}

// Only when run directly, so the tests can import the pure functions above. Compared by
// real path: /tmp is a symlink on macOS, and argv[1] is not resolved the way import.meta.url is.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
