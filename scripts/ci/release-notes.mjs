#!/usr/bin/env node
// Writes a pre-release's notes from .github/native-release/notes.md, saying what this run signed.
//
//   TAG=v2.1.0 COMMIT=<sha> WINDOWS_SIGNED=true|false MACOS_SIGNED=true|false \
//     ANDROID_BUILT=true|false ANDROID_KEY=keystore|throwaway ANDROID_APK=<name> \
//     ANDROID_CERT=<sha-256> node scripts/ci/release-notes.mjs <release folder> > notes.md
//
// File names come from the release folder. What is signed comes from the jobs' results, passed
// in the environment, never from which files happen to be there. ANDROID_KEY, ANDROID_APK and
// ANDROID_CERT are read only when ANDROID_BUILT is true.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const TEMPLATE = path.join(ROOT, '.github/native-release/notes.md');

const WINDOWS = {
  true: 'The app and both installers carry an Authenticode signature.',
  false:
    'SmartScreen says "Windows protected your PC" because the installer is not signed. Click **More info**, then **Run anyway**.',
};

const MACOS = {
  true: 'The app is signed with Developer ID and notarized by Apple. Open the disk image, drag the app to Applications and open it.',
  false:
    'The app is ad hoc signed, not notarized. Open the disk image and drag the app to Applications. The first time, Control-click (or right-click) the app and choose **Open**. If macOS only offers to move it to the Bin, open **System Settings > Privacy & Security** and click **Open Anyway** next to Photo Time Machine.',
};

function signing(windowsSigned, macosSigned) {
  if (windowsSigned && macosSigned) {
    return 'The Windows app and installers are signed, and the macOS app is signed with Developer ID and notarized.';
  }
  if (windowsSigned) return 'The Windows app and installers are signed; the macOS app is ad hoc signed and not notarized.';
  if (macosSigned) return 'The macOS app is signed with Developer ID and notarized; the Windows installers are not signed.';
  // Speaks for the desktop apps only: the Android section says how the APK is signed, and a run
  // can sign the APK with the release key while neither desktop app is signed.
  return 'Nothing in the desktop apps is notarized or code-signed by a publisher.';
}

function androidSection(android) {
  if (!android) return 'No Android build in this release.';
  const { apk, key, cert } = android;
  if (!['keystore', 'throwaway'].includes(key)) throw new Error(`ANDROID_KEY must be keystore or throwaway, not "${key}"`);
  if (!apk || !cert) throw new Error('an Android build needs ANDROID_APK and ANDROID_CERT');
  const signed =
    key === 'throwaway'
      ? '**Signing:** this APK is signed with a key that was made for this build and then thrown away. A later build signed with any other key will not install over it: uninstall this one first, which also clears the server address it remembers.'
      : "**Signing:** this APK is signed with the project's release key. A build signed with a different key (an earlier throwaway-signed pre-release, for example) will not install over it, or it over that: uninstall the other one first.";
  return [
    `\`${apk}\` is a release (not debuggable) build for Android 7 and later. To install it,`,
    'open the file on the phone and allow your browser or file manager to install unknown apps',
    'when Android asks (Settings > Apps > Special app access > Install unknown apps).',
    'Camera access is asked for only when you switch on head tracking.',
    '',
    signed,
    '',
    `Signing certificate SHA-256: \`${cert}\``,
  ].join('\n');
}

/** The notes: every placeholder of the template filled, or an error. */
export function renderNotes({ template, files, version, tag, commit, windowsSigned, macosSigned, android = null }) {
  const one = (pattern) => {
    const found = files.filter((file) => pattern.test(file));
    if (found.length !== 1) throw new Error(`expected one release file matching ${pattern}, found ${found.join(', ') || 'none'}`);
    return found[0];
  };
  if (android && !files.includes(android.apk)) throw new Error(`${android.apk} is not among the release files`);
  const suffix = (signed) => (signed ? '' : '-unsigned');
  const values = {
    TAG: tag,
    VERSION: version,
    COMMIT: commit,
    APPS: android ? 'Desktop and Android' : 'Desktop',
    SIGNING: signing(windowsSigned, macosSigned),
    WINDOWS_SETUP: one(new RegExp(`-windows-x64-setup${suffix(windowsSigned)}\\.exe$`)),
    WINDOWS_MSI: one(new RegExp(`-windows-x64${suffix(windowsSigned)}\\.msi$`)),
    MACOS_DMG: one(new RegExp(`-macos-universal${suffix(macosSigned)}\\.dmg$`)),
    WINDOWS_NOTE: WINDOWS[windowsSigned],
    MACOS_NOTE: MACOS[macosSigned],
    ANDROID: androidSection(android),
  };
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (placeholder, name) => {
    if (!values[name]) throw new Error(`nothing to put in ${placeholder}`);
    return values[name];
  });
}

function flag(env, name) {
  if (env[name] !== 'true' && env[name] !== 'false') throw new Error(`${name} must be true or false`);
  return env[name] === 'true';
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [folder] = process.argv.slice(2);
  const env = process.env;
  if (!folder || !env.TAG || !env.COMMIT) {
    console.error('usage: TAG=... COMMIT=... node scripts/ci/release-notes.mjs <release folder>');
    process.exit(2);
  }
  process.stdout.write(
    renderNotes({
      template: readFileSync(TEMPLATE, 'utf8'),
      files: readdirSync(folder),
      version: JSON.parse(readFileSync(path.join(ROOT, 'desktop/src-tauri/tauri.conf.json'), 'utf8')).version,
      tag: env.TAG,
      commit: env.COMMIT,
      windowsSigned: flag(env, 'WINDOWS_SIGNED'),
      macosSigned: flag(env, 'MACOS_SIGNED'),
      android: flag(env, 'ANDROID_BUILT') ? { apk: env.ANDROID_APK, key: env.ANDROID_KEY, cert: env.ANDROID_CERT } : null,
    }),
  );
}
