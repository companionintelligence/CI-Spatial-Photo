// What the release workflows do with key material and with the Android handoff, checked by running
// the workflows' own step text with the platform tools stubbed. Nothing is signed or uploaded.
// Part of the root `npm test`. TEST_BASH=/bin/bash runs the steps under that shell.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const bash = process.env.TEST_BASH || 'bash';
const workflow = (name) => readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-workflow-'));
  made.push(dir);
  return dir;
}

/** The step called `name`: its text, from its `- name:` line to the next step. */
function step(text, name) {
  const lines = text.split('\n');
  const found = lines.flatMap((line, index) => (line === `      - name: ${name}` ? [index] : []));
  assert.equal(found.length, 1, `expected one step called "${name}", found ${found.length}`);
  const body = [];
  for (let at = found[0]; at < lines.length; at += 1) {
    if (at > found[0] && lines[at] !== '' && !lines[at].startsWith('        ')) break;
    body.push(lines[at]);
  }
  return body.join('\n');
}

/** The shell script of a step's `run: |` block. */
function script(stepText) {
  const lines = stepText.split('\n');
  const at = lines.indexOf('        run: |');
  assert.notEqual(at, -1, 'the step has a `run: |` block');
  const out = [];
  for (const line of lines.slice(at + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    out.push(line.slice(10));
  }
  return out.join('\n');
}

/** The variable names in the step's `env:` block, in order. */
function envNames(stepText) {
  const lines = stepText.split('\n');
  const at = lines.indexOf('        env:');
  const names = [];
  if (at === -1) return names;
  for (const line of lines.slice(at + 1)) {
    const match = /^ {10}([A-Z][A-Z0-9_]*):/.exec(line);
    if (match) names.push(match[1]);
    else if (!line.startsWith('          ')) break;
  }
  return names;
}

/**
 * A folder of stand-in tools, to put first on the PATH. Each one notes the environment and the
 * arguments it was started with. `wrap` names real tools to run after noting; `fake` gives the
 * body of a tool that is not run for real (a string, or a function of the log folder).
 */
function tools(dir, { wrap = [], fake = {} }) {
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'log');
  mkdirSync(bin);
  mkdirSync(log);
  const install = (name, body) => {
    const file = path.join(bin, name);
    writeFileSync(file, `#!/bin/bash\nenv >>"${log}/${name}.env"\necho "$*" >>"${log}/${name}.args"\n${body}\n`);
    chmodSync(file, 0o755);
  };
  for (const name of wrap) {
    const real = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
    assert.ok(real, `${name} is installed`);
    install(name, `exec "${real}" "$@"`);
  }
  for (const [name, body] of Object.entries(fake)) install(name, typeof body === 'function' ? body(log) : body);
  const read = (name, kind) => readFileSync(path.join(log, `${name}.${kind}`), 'utf8');
  return {
    bin,
    log,
    // These throw when the tool never ran, so a check of its environment cannot pass on nothing.
    seen: (name) => read(name, 'env'),
    args: (name) => read(name, 'args'),
    file: (name) => readFileSync(path.join(log, name), 'utf8'),
  };
}

function stepEnv(dir, stub) {
  const temp = path.join(dir, 'runner-temp');
  mkdirSync(temp, { recursive: true });
  return {
    PATH: `${stub.bin}:${process.env.PATH}`,
    HOME: path.join(dir, 'home'),
    RUNNER_TEMP: temp,
    GITHUB_ENV: path.join(dir, 'github-env'),
    GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
  };
}

function run(scriptText, dir, env) {
  return spawnSync(bash, ['-c', scriptText], { cwd: dir, env, encoding: 'utf8' });
}

function assertNoSecrets(stub, tool, secrets) {
  const seen = stub.seen(tool);
  for (const [name, value] of Object.entries(secrets)) {
    assert.ok(!new RegExp(`^${name}=`, 'm').test(seen), `${tool} was started with ${name} in its environment`);
    assert.ok(!seen.includes(value), `${tool} was started with the value of ${name} in its environment`);
  }
}

// --- the debug key ------------------------------------------------------------------------------

test('the APK check refuses the Android debug key whichever way round its name is written', () => {
  const check = step(workflow('native-release.yml'), 'Check the APK');
  const found = check.match(/^ *if (grep -[A-Za-z]+ '[^'\n]*certificate DN[^'\n]*' "\$RUNNER_TEMP\/apksigner\.txt"); then$/gm);
  assert.equal(found?.length, 1, 'one line of the step looks for the debug key by its certificate name');
  const command = found[0].trim().slice('if '.length, -'; then'.length);

  const flagged = (dn) => {
    const dir = scratch();
    writeFileSync(
      path.join(dir, 'apksigner.txt'),
      `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\nSigner #1 certificate DN: ${dn}\nSigner #1 certificate SHA-256 digest: 00ff\n`,
    );
    return spawnSync(bash, ['-c', command], { env: { PATH: process.env.PATH, RUNNER_TEMP: dir } }).status === 0;
  };

  // The Android build tools write the debug certificate's name starting with the country.
  for (const dn of ['C=US, O=Android, CN=Android Debug', 'CN=Android Debug, O=Android, C=US', 'O=Android, CN=Android Debug, C=US', 'CN=Android Debug']) {
    assert.equal(flagged(dn), true, `${dn} is the debug key`);
  }
  for (const dn of [
    'CN=Photo Time Machine upload key, O=Companion Intelligence, C=US',
    'CN=Photo Time Machine throwaway build key',
    'C=US, O=Android Debug Inc., CN=Release',
    'CN=Android Debugging Bridge, C=US',
  ]) {
    assert.equal(flagged(dn), false, `${dn} is not the debug key`);
  }
});

// --- the Android handoff ------------------------------------------------------------------------

test('the key mode, file name and certificate go to the release notes in the artifact, not in job outputs', () => {
  const text = workflow('native-release.yml');
  // The runner drops a job output that contains the value of one of the job's secrets.
  const androidJob = text.slice(text.indexOf('\n  android:\n'), text.indexOf('\n  assemble:\n'));
  assert.ok(androidJob.length > 1000, 'found the android job');
  assert.doesNotMatch(androidJob, /\n {4}outputs:/);
  assert.doesNotMatch(text, /needs\.android\.outputs/);

  const dir = scratch();
  const work = path.join(dir, 'work');
  const temp = path.join(dir, 'temp');
  mkdirSync(path.join(work, 'mobile/android/app/build/outputs/apk/release'), { recursive: true });
  mkdirSync(path.join(work, 'notices'), { recursive: true });
  mkdirSync(temp);
  writeFileSync(path.join(work, 'mobile/android/app/build/outputs/apk/release/app-release.apk'), 'apk');
  writeFileSync(path.join(work, 'notices/android.json'), '[]');
  writeFileSync(path.join(temp, 'apksigner.txt'), 'Signer #1 certificate SHA-256 digest: ab12cd34\n');

  // The android job's last step before the upload.
  const collect = run(script(step(text, 'Collect the release files')), work, {
    PATH: process.env.PATH,
    RUNNER_TEMP: temp,
    GITHUB_OUTPUT: path.join(dir, 'github-output'),
    MODE: 'keystore',
    TAG: 'v2.1.0',
  });
  assert.equal(collect.status, 0, collect.stderr);
  const apk = 'photo-time-machine-v2.1.0-android-release-signed.apk';
  assert.equal(readFileSync(path.join(work, 'dist/android-signing.txt'), 'utf8'), `mode=keystore\napk=${apk}\ncert=ab12cd34\n`);

  // The assemble job: the downloaded artifact, and the release folder it builds from it.
  const assemble = script(step(text, 'Assemble the release files'));
  assert.match(assemble, /cp artifacts\/android\/\*\.apk release\//);
  assert.doesNotMatch(assemble, /android-signing/, 'the file is not copied into the release files');
  cpSync(path.join(work, 'dist'), path.join(work, 'artifacts/android'), { recursive: true });
  mkdirSync(path.join(work, 'release'));
  for (const name of [
    apk,
    'photo-time-machine-v2.1.0-linux-amd64.deb',
    'photo-time-machine-v2.1.0-linux-x86_64.rpm',
    'photo-time-machine-v2.1.0-windows-x64-setup-unsigned.exe',
    'photo-time-machine-v2.1.0-windows-x64-unsigned.msi',
    'photo-time-machine-v2.1.0-macos-universal-unsigned.dmg',
  ]) {
    writeFileSync(path.join(work, 'release', name), '');
  }

  // Release notes, with no ANDROID_KEY, ANDROID_APK or ANDROID_CERT in the job's environment.
  // Only the path of the generator differs from the workflow: it is called by its full path.
  const notesStep = script(step(text, 'Release notes')).replace(
    'node scripts/ci/release-notes.mjs',
    `node "${path.join(ROOT, 'scripts/ci/release-notes.mjs')}"`,
  );
  assert.ok(notesStep.includes(ROOT), 'the generator is called by its full path');
  const notes = run(notesStep, work, {
    PATH: process.env.PATH,
    TAG: 'v2.1.0',
    GITHUB_SHA: 'abc123',
    ANDROID_BUILT: 'true',
    WINDOWS_SIGNED: 'false',
    MACOS_SIGNED: 'false',
  });
  assert.equal(notes.status, 0, notes.stderr);
  const written = readFileSync(path.join(work, 'notes.md'), 'utf8');
  assert.ok(written.includes(`\`${apk}\``));
  assert.match(written, /Signing certificate SHA-256: `ab12cd34`/);
  assert.match(written, /the project's release key/);

  // A run with no Android build has no such file, and the step reads none.
  rmSync(path.join(work, 'artifacts'), { recursive: true });
  const without = run(notesStep, work, {
    PATH: process.env.PATH,
    TAG: 'v2.1.0',
    GITHUB_SHA: 'abc123',
    ANDROID_BUILT: 'false',
    WINDOWS_SIGNED: 'false',
    MACOS_SIGNED: 'false',
  });
  assert.equal(without.status, 0, without.stderr);
  assert.match(readFileSync(path.join(work, 'notes.md'), 'utf8'), /No Android build in this release\./);
});

// --- key material stays out of the tools that do not need it ------------------------------------

const KEYCHAIN = {
  APPLE_CERTIFICATE: 'secret-p12-base64',
  APPLE_CERTIFICATE_PASSWORD: 'secret-p12-password',
  APPLE_ID: 'secret-apple-id@example.invalid',
  APPLE_PASSWORD: 'secret-app-specific-password',
  APPLE_TEAM_ID: 'ABCDE12345',
};

test('the macOS keychain step starts no tool with an Apple secret in its environment', () => {
  const stepText = step(workflow('native-release.yml'), 'Set up the signing keychain');
  assert.deepEqual(envNames(stepText), Object.keys(KEYCHAIN), 'the step has the secrets this test covers');
  const dir = scratch();
  const stub = tools(dir, {
    wrap: ['awk', 'grep', 'rm'],
    fake: {
      uuidgen: 'echo 00000000-0000-0000-0000-000000000000',
      base64: 'cat',
      security: (log) => `case "$1" in
  import) cat "$2" >"${log}/p12-content" ;;
  find-identity) printf '%s\\n' '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Developer ID Application: Example Holder (ABCDE12345)"' '     1 valid identities found' ;;
  find-certificate) echo '-----BEGIN CERTIFICATE-----' ;;
esac`,
      openssl: 'cat >/dev/null; echo "issuer=C = US, O = Apple Inc., OU = G2, CN = Developer ID Certification Authority"',
      xcrun: ':',
    },
  });
  const env = { ...stepEnv(dir, stub), ...KEYCHAIN };
  const result = run(script(stepText), dir, env);
  assert.equal(result.status, 0, result.stderr);

  for (const tool of ['uuidgen', 'base64', 'security', 'awk', 'grep', 'rm', 'openssl', 'xcrun']) assertNoSecrets(stub, tool, KEYCHAIN);

  // The values still reach the commands that need them.
  assert.equal(stub.file('p12-content'), KEYCHAIN.APPLE_CERTIFICATE);
  assert.match(stub.args('security'), /^import \S+ -k \S+ -P secret-p12-password -T /m);
  assert.match(
    stub.args('xcrun'),
    /^notarytool store-credentials photo-notary --apple-id secret-apple-id@example\.invalid --team-id ABCDE12345 --password secret-app-specific-password --keychain /m,
  );
  assert.match(readFileSync(env.GITHUB_ENV, 'utf8'), /^SIGNING_IDENTITY=0123456789ABCDEF0123456789ABCDEF01234567$/m);
});

test('the macOS keychain step still refuses a certificate from another team', () => {
  const stepText = step(workflow('native-release.yml'), 'Set up the signing keychain');
  const dir = scratch();
  const stub = tools(dir, {
    wrap: ['awk', 'grep', 'rm'],
    fake: {
      uuidgen: 'echo 00000000-0000-0000-0000-000000000000',
      base64: 'cat',
      security: `case "$1" in
  find-identity) printf '%s\\n' '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Developer ID Application: Example Holder (ZZZZZ99999)"' ;;
esac`,
      openssl: 'cat >/dev/null',
      xcrun: ':',
    },
  });
  const result = run(script(stepText), dir, { ...stepEnv(dir, stub), ...KEYCHAIN });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error::The certificate does not belong to the team in APPLE_TEAM_ID\./);
});

const ANDROID = {
  KEYSTORE_BASE64: 'secret-keystore-base64',
  STORE_PASSWORD: 'secret-store-password',
  KEY_ALIAS: 'secret-key-alias',
  KEY_PASSWORD: 'secret-key-password',
};

function signBundle(secrets) {
  const stepText = step(workflow('mobile-release.yml'), 'Sign the app bundle with the upload key');
  assert.deepEqual(envNames(stepText), Object.keys(ANDROID), 'the step has the secrets this test covers');
  const dir = scratch();
  const stub = tools(dir, {
    wrap: ['tr', 'rm', 'mkdir'],
    fake: {
      base64: 'cat',
      jarsigner: (log) => `cat "$2" >"${log}/keystore-content"`,
    },
  });
  const result = run(script(stepText), dir, { ...stepEnv(dir, stub), ...secrets });
  assert.equal(result.status, 0, result.stderr);
  return stub;
}

test('the bundle-signing step gives the key passwords to jarsigner alone', () => {
  const stub = signBundle(ANDROID);
  for (const tool of ['tr', 'base64', 'rm', 'mkdir']) assertNoSecrets(stub, tool, ANDROID);

  const seen = stub.seen('jarsigner');
  assert.match(seen, /^STORE_PASSWORD=secret-store-password$/m);
  assert.match(seen, /^KEY_PASSWORD=secret-key-password$/m);
  assertNoSecrets(stub, 'jarsigner', { KEYSTORE_BASE64: ANDROID.KEYSTORE_BASE64, KEY_ALIAS: ANDROID.KEY_ALIAS });
  assert.match(stub.args('jarsigner'), / -storepass:env STORE_PASSWORD -keypass:env KEY_PASSWORD .*app-release\.aab secret-key-alias$/m);
  assert.equal(stub.file('keystore-content'), ANDROID.KEYSTORE_BASE64);
});

test('the key password defaults to the store password, as it did', () => {
  const stub = signBundle({ ...ANDROID, KEY_PASSWORD: '' });
  assert.match(stub.seen('jarsigner'), /^KEY_PASSWORD=secret-store-password$/m);
});

// Run the actual production step with a local-only Cloudflare API and Wrangler.
function photoRelease(mode = '', environment = 'production') {
  const dir = scratch();
  const sha = 'a'.repeat(40);
  const old = 'b'.repeat(40);
  const previous = '00000000-0000-4000-8000-000000000001';
  const candidate = '00000000-0000-4000-8000-000000000002';
  const version = (id, revision, origin) => JSON.stringify({ success: true, result: {
    id,
    annotations: { 'workers/tag': revision, 'workers/message': revision },
    resources: {
      bindings: [{ name: 'ORIGIN_API_BASE', type: 'plain_text', text: origin }, { name: 'ASSETS', type: 'assets' }],
      script_runtime: { compatibility_date: '2025-09-15', assets: { raw_run_worker_first: true, not_found_handling: '404-page' } },
    },
  } });
  const receipt = {
    type: 'version-upload', version: 1, worker_name: mode === 'wrong-worker' ? 'other' : 'ci-spatial-photo-production',
    version_id: candidate, wrangler_environment: '',
  };
  const stub = tools(dir, { fake: {
    curl: `
      case "\${@: -1}" in
        https://photo.ci.computer/version.txt*) echo '${mode === 'stale' ? sha : old}' ;;
        */deployments)
          id='${previous}'
          if [[ -e deployed && "$MODE" != inactive || -e uploaded && "$MODE" == moved ]]; then id='${candidate}'; fi
          jq -n --arg id "$id" '{success:true, result:{deployments:[{versions:[{version_id:$id,percentage:100}]}]}}' ;;
        */versions/${previous}) echo '${version(previous, old, mode === 'old-binding' ? 'other' : '')}' ;;
        */versions/${candidate}) echo '${version(candidate, mode === 'wrong-revision' ? old : sha, mode === 'new-binding' ? 'other' : '')}' ;;
        *) exit 9 ;;
      esac`,
    wrangler: `
      case "$1 $2" in
        'deploy --env') [[ "$3" == staging ]] ;;
        'versions upload')
          touch uploaded
          echo '{"type":"wrangler-session"}' > "$WRANGLER_OUTPUT_FILE_PATH"
          echo '${JSON.stringify(receipt)}' >> "$WRANGLER_OUTPUT_FILE_PATH" ;;
        'versions deploy') touch deployed ;;
        *) exit 9 ;;
      esac`,
  } });
  mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
  cpSync(path.join(stub.bin, 'wrangler'), path.join(dir, 'node_modules/.bin/wrangler'));
  const build = path.join(dir, 'web-server/client/build');
  mkdirSync(path.join(build, '.well-known'), { recursive: true });
  writeFileSync(path.join(build, '.well-known/assetlinks.json'), '[]');
  writeFileSync(path.join(build, 'version.txt'), sha);
  const result = run(script(step(workflow('deploy-cloudflare.yml'), 'Deploy')), dir, {
    ...stepEnv(dir, stub), DEPLOY_ENVIRONMENT: environment, ORIGIN_API_BASE: '', MODE: mode,
    GITHUB_SHA: sha, GITHUB_RUN_ID: '7', CLOUDFLARE_API_TOKEN: 'stub', CLOUDFLARE_ACCOUNT_ID: 'stub',
  });
  return { result, stub, candidate };
}

test('Photo production activates only the verified uploaded version at 100 percent', () => {
  const { result, stub, candidate } = photoRelease();
  assert.equal(result.status, 0, result.stderr);
  const calls = stub.args('wrangler').trim().split('\n');
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^versions upload /);
  assert.ok(calls[1].startsWith(`versions deploy --env  --version-id ${candidate} --percentage 100 --yes`));
  assert.doesNotMatch(stub.args('curl'), /routes|domains|zones/);
});

test('Photo staging still uses its isolated environment', () => {
  const { result, stub } = photoRelease('', 'staging');
  assert.equal(result.status, 0, result.stderr);
  assert.match(stub.args('wrangler'), /^deploy --env staging /);
});

for (const mode of ['stale', 'old-binding', 'wrong-worker', 'wrong-revision', 'new-binding', 'moved', 'inactive']) {
  test('Photo rejects ' + mode + ' deployment state', () => {
    const { result, stub } = photoRelease(mode);
    assert.notEqual(result.status, 0);
    if (['stale', 'old-binding'].includes(mode)) assert.throws(() => stub.args('wrangler'), /ENOENT/);
    else if (mode !== 'inactive') assert.doesNotMatch(stub.args('wrangler'), /versions deploy/);
    else assert.match(stub.args('wrangler'), /versions deploy/);
  });
}
