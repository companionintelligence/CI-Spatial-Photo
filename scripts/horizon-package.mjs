#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: { qa, origin, build }, positionals: [output] } = parseArgs({
  allowPositionals: true,
  options: { qa: { type: 'boolean' }, origin: { type: 'string' }, build: { type: 'boolean' } },
});
if (!output || !origin) throw new Error('Usage: node scripts/horizon-package.mjs --origin https://HOST [--qa] [--build] OUTPUT');
const site = new URL(origin);
if (site.protocol !== 'https:' || site.origin !== origin) throw new Error('Use an HTTPS origin with no path or trailing slash.');

const applicationId = qa ? '0' : process.env.HORIZON_APP_ID;
const keyPath = qa ? undefined : process.env.HORIZON_KEYSTORE;
const keyAlias = qa ? undefined : process.env.HORIZON_KEY_ALIAS;
const fingerprint = qa ? undefined : process.env.HORIZON_CERT_SHA256?.trim().toUpperCase();
if (!qa && (!/^[1-9]\d*$/.test(applicationId || '') || !keyPath || !keyAlias || !fingerprint)) {
  throw new Error('Set HORIZON_APP_ID, HORIZON_KEYSTORE, HORIZON_KEY_ALIAS and HORIZON_CERT_SHA256 for a store build.');
}
if (fingerprint && !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fingerprint)) {
  throw new Error('HORIZON_CERT_SHA256 must be the colon-separated SHA-256 fingerprint of the signing certificate.');
}
if (build && !qa && (!process.env.BUBBLEWRAP_KEYSTORE_PASSWORD || !process.env.BUBBLEWRAP_KEY_PASSWORD)) {
  throw new Error('Load the keystore and key passwords into the Bubblewrap build environment.');
}

const manifestPath = '/manifest.json';
const manifestUrl = new URL(manifestPath, site);
const web = JSON.parse(readFileSync(new URL(`../web-server/client/public${manifestPath}`, import.meta.url), 'utf8'));
const gradle = readFileSync(new URL('../mobile/android/app/build.gradle', import.meta.url), 'utf8');
const versionCode = Number(gradle.match(/^\s*versionCode (\d+)$/m)?.[1]);
const versionName = gradle.match(/^\s*versionName "([^"]+)"$/m)?.[1];
if (!versionCode || !versionName) throw new Error('Could not read the app version from the Android build.');

const iconUrl = (purpose) => {
  const icon = web.icons.find((entry) => entry.purpose === purpose && entry.sizes === '512x512');
  return new URL(icon.src, manifestUrl).href;
};
const packageId = `com.companionintelligence.photo.horizon${qa ? '.qa' : ''}`;
const manifest = {
  packageId,
  applicationId,
  host: site.host,
  name: web.name,
  launcherName: qa ? `${web.name} QA` : web.name,
  display: web.display,
  orientation: web.orientation,
  themeColor: web.theme_color,
  backgroundColor: web.background_color,
  startUrl: '/?scene=warm-restaurant&launch=headset',
  iconUrl: iconUrl('any'),
  maskableIconUrl: iconUrl('maskable'),
  webManifestUrl: manifestUrl.href,
  fullScopeUrl: new URL(web.scope, manifestUrl).href,
  signingKey: { path: keyPath ? resolve(keyPath) : './qa.keystore', alias: keyAlias || 'qa' },
  appVersion: versionName,
  appVersionCode: versionCode,
  splashScreenFadeOutDuration: 300,
  enableNotifications: false,
  isMetaQuest: true,
  horizonOSAppMode: 'immersive',
  minSdkVersion: 29,
  fingerprints: fingerprint ? [{ value: fingerprint }] : [],
};

mkdirSync(output, { recursive: true });
const writeJson = (name, value) => writeFileSync(join(output, name), `${JSON.stringify(value, null, 2)}\n`);
writeJson('twa-manifest.json', manifest);
if (fingerprint) {
  writeJson('assetlinks.json', [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: packageId, sha256_cert_fingerprints: [fingerprint] },
  }]);
}

if (build) {
  const bubblewrap = (...args) => execFileSync('npx', ['--yes', '@meta-quest/bubblewrap-cli@1.24.1', ...args], {
    cwd: output, stdio: 'inherit',
  });
  bubblewrap('update', '--skipVersionUpgrade');
  const gradleFile = join(output, 'app', 'build.gradle');
  const project = readFileSync(gradleFile, 'utf8');
  // Bubblewrap 1.24.1 generates API 32 for Quest. Meta's PWA packaging guide specifies API 34.
  const target = /^(\s*)targetSdkVersion 32$/m;
  if (!target.test(project)) throw new Error('Bubblewrap generated an unexpected target SDK.');
  writeFileSync(gradleFile, project.replace('compileSdkVersion 32', 'compileSdkVersion 34')
    .replace(target, '$1//noinspection ExpiredTargetSdkVersion\n$1targetSdkVersion 34'));
  const rootGradle = join(output, 'build.gradle');
  writeFileSync(rootGradle, readFileSync(rootGradle, 'utf8').replaceAll('jcenter()', 'mavenCentral()'));
  bubblewrap('build', ...(qa ? ['--skipSigning'] : []));
}
