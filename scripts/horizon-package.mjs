#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: { qa, origin }, positionals: [output] } = parseArgs({
  allowPositionals: true,
  options: { qa: { type: 'boolean' }, origin: { type: 'string' } },
});
if (!output || !origin) throw new Error('Usage: node scripts/horizon-package.mjs --origin https://HOST [--qa] OUTPUT');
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
