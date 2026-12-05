// The gate that decides whether a release job signs and uploads. Part of the root `npm test`.
// TEST_BASH=/bin/bash runs it under that shell.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const bash = process.env.TEST_BASH || 'bash';
const gateScript = path.join(here, 'signing-gate.sh');

/** Runs a script with a clean environment: nothing of a CI job's own outputs or summary. */
function run(args, env = {}) {
  return spawnSync(bash, args, { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
}

// The gate as mobile-release.yml calls it.
const ANDROID = [
  'Android', 'ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS',
  '--optional', 'ANDROID_KEY_PASSWORD',
  '--upload', 'PLAY_SERVICE_ACCOUNT_JSON',
];
const NAMES = ANDROID.slice(1).filter((name) => !name.startsWith('--'));
const SIGNING = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS'];
const UPLOAD = 'PLAY_SERVICE_ACCOUNT_JSON';

/** Runs the signing gate with the listed secrets set and the rest missing. */
function gate(mode, set) {
  const env = { MODE: mode };
  for (const name of NAMES) env[`HAS_${name}`] = String(set.includes(name));
  return run([gateScript, ...ANDROID], env);
}

test('a dry run signs nothing, even with every secret set', () => {
  const result = gate('dry-run', NAMES);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^ready=false\nupload=false$/m);
});

test('signing needs the keystore secrets; the key password may be left out', () => {
  assert.match(gate('sign', SIGNING).stdout, /^ready=true\nupload=false$/m);
  assert.match(gate('sign', [...SIGNING, 'ANDROID_KEY_PASSWORD']).stdout, /^ready=true\nupload=false$/m);
  // The upload secret is not looked at outside upload mode.
  assert.match(gate('sign', [...SIGNING, UPLOAD]).stdout, /^ready=true\nupload=false$/m);
  assert.match(gate('upload', [...SIGNING, UPLOAD]).stdout, /^ready=true\nupload=true$/m);
  const noUpload = gate('upload', SIGNING);
  assert.match(noUpload.stdout, /Not uploading, because none of these secrets is set: PLAY_SERVICE_ACCOUNT_JSON/);
  assert.match(noUpload.stdout, /^ready=true\nupload=false$/m);
});

test('with no secret at all the job builds unsigned and says why', () => {
  const result = gate('sign', []);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Android: not signed or uploaded, because none of these secrets is set: ANDROID_KEYSTORE_BASE64/);
  assert.match(result.stdout, /^ready=false\nupload=false$/m);
});

test('a partly configured platform fails and names what is missing', () => {
  for (const set of [['ANDROID_KEY_ALIAS'], ['ANDROID_KEY_PASSWORD']]) {
    const result = gate('sign', set);
    assert.equal(result.status, 1, set.join());
    assert.match(result.stdout, /signing is only partly configured. Missing secrets: ANDROID_KEYSTORE_BASE64/);
  }
  const uploadOnly = gate('upload', [UPLOAD]);
  assert.equal(uploadOnly.status, 1);
  assert.match(uploadOnly.stdout, /Missing secrets: ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS/);
});

test('the signing gate takes only true or false, and never prints what it was given instead', () => {
  const result = run([gateScript, 'Android', 'KEY'], { MODE: 'sign', HAS_KEY: 'not-a-flag-value' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /HAS_KEY must be true or false/);
  assert.doesNotMatch(result.stdout + result.stderr, /not-a-flag-value/);
  assert.notEqual(run([gateScript, 'Android', 'KEY'], { MODE: 'sign' }).status, 0);
  assert.notEqual(run([gateScript, 'Android'], { MODE: 'production' }).status, 0);
});
