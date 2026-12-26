// `npm test` from the repo root runs these (node's built-in runner).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { gaBlock, gaInitSource, injectGa, readMeasurementId, stripGa, versionLine, viewerProfile } from './postbuild.mjs';

describe('Hub viewer profile', () => {
  it('distinguishes the standard image from the isolated bundle', () => {
    assert.deepEqual(viewerProfile({ REACT_APP_API_BASE: 'prompt' }), { schema: 1, mode: 'prompt', localTracker: false });
    assert.deepEqual(viewerProfile({ REACT_APP_API_BASE: '', REACT_APP_FACE_LANDMARKER_MODEL_URL: '/static/mediapipe/face_landmarker.task' }),
      { schema: 1, mode: 'same-origin', localTracker: true });
    assert.equal(viewerProfile({ REACT_APP_BUNDLE_FACE_LANDMARKER: '1' }).localTracker, true);
    assert.equal(viewerProfile({ REACT_APP_API_BASE: 'https://other.invalid' }).mode, 'external');
  });
});

const PAGE = '<!doctype html><html><head><title>t</title></head><body><div id="root"></div></body></html>';
const ID = 'G-TEST123456';

describe('readMeasurementId', () => {
  it('accepts a G- ID from either variable, and nothing else', () => {
    assert.equal(readMeasurementId({ GA_MEASUREMENT_ID: ID }), ID);
    assert.equal(readMeasurementId({ REACT_APP_GA_MEASUREMENT_ID: ID }), ID);
    assert.equal(readMeasurementId({ GA_MEASUREMENT_ID: `  ${ID}\n` }), ID);
    for (const bad of ['', 'UA-12345-1', 'g-lowercase', 'G-', 'G-ab cd', '<script>', 'G-ABC"><script>']) {
      assert.equal(readMeasurementId({ GA_MEASUREMENT_ID: bad }), '', JSON.stringify(bad));
    }
    assert.equal(readMeasurementId({}), '');
  });
});

describe('injectGa', () => {
  it('adds the first-party initializer once, just before </head>', () => {
    const out = injectGa(PAGE, ID);
    assert.ok(!out.includes('googletagmanager.com'));
    assert.ok(out.includes('<script src="/ga-init.js"></script>'));
    assert.ok(out.indexOf('ga4:start') < out.indexOf('</head>'));
  });

  it('is idempotent: injecting twice, or over an old tag, leaves one tag', () => {
    const once = injectGa(PAGE, ID);
    assert.equal(injectGa(once, ID), once);
    assert.equal(injectGa(once, 'G-OTHER99999'), once);
    assert.ok(!once.includes(ID));
  });

  it('removes a previous tag when the ID goes away, and leaves a clean page alone', () => {
    assert.equal(injectGa(injectGa(PAGE, ID), ''), PAGE);
    assert.equal(injectGa(PAGE, ''), PAGE);
  });

  it('refuses a page it cannot place the tag in', () => {
    assert.throws(() => injectGa('<html></html>', ID), /no <\/head>/);
  });

  it('stripGa tolerates an unterminated block rather than eating the page', () => {
    const broken = PAGE.replace('</head>', '<!-- ga4:start --></head>');
    assert.equal(stripGa(broken), broken);
  });

  it('uses a first-party script instead of an inline initializer', () => {
    const block = gaBlock();
    assert.equal((block.match(/<script/g) || []).length, 1);
    assert.equal((block.match(/<script[^>]*src=/g) || []).length, 1);
  });
});

/** Run ga-init.js the way a browser does: `window` is the global, so a bare `dataLayer` works. */
function runInit(src, location) {
  const loaders = [];
  const sandbox = {
    location,
    document: { createElement: () => ({}), head: { append: (loader) => loaders.push(loader) } },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox);
  return { layer: Array.from(sandbox.dataLayer || [], (entry) => Array.from(entry)), loaders };
}

describe('gaInitSource', () => {
  it('does not load analytics on a postcard link', () => {
    const src = gaInitSource(ID);
    const result = runInit(src, {
      pathname: '/view/a_7989c36d0900288d', origin: 'https://photo.ci.computer',
      hash: '#share=opaque-capability&hub=https%3A%2F%2Fmy-hub.example',
    });
    assert.deepEqual(result, { layer: [], loaders: [] });
  });

  it('leaves the home page path alone', () => {
    const { layer, loaders } = runInit(gaInitSource(ID), { pathname: '/', origin: 'https://photo.ci.computer' });
    const config = layer.find((entry) => entry[0] === 'config');
    assert.equal(config[1], ID);
    assert.equal(loaders[0].src, `https://www.googletagmanager.com/gtag/js?id=${ID}`);
    assert.equal(config[2].page_path, '/');
    assert.equal(config[2].page_location, 'https://photo.ci.computer/');
  });
});

describe('versionLine', () => {
  it('uses GITHUB_SHA when CI provides it, and never calls a CI build dirty', () => {
    assert.equal(versionLine({ GITHUB_SHA: 'abc123' }, '/'), 'abc123\n');
  });

  it('degrades to "unknown" outside a git checkout instead of failing the build', () => {
    assert.equal(versionLine({}, '/'), 'unknown\n');
  });
});
