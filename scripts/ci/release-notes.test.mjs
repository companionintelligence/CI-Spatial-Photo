// The pre-release notes say what each run built and signed. Part of the root `npm test`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { TEMPLATE, renderNotes } from './release-notes.mjs';

const template = readFileSync(TEMPLATE, 'utf8');
const base = { template, version: '2.1.0', tag: 'v2.1.0', commit: 'abc123' };
const LINUX = ['photo-time-machine-v2.1.0-linux-amd64.deb', 'photo-time-machine-v2.1.0-linux-x86_64.rpm'];
const files = ({ windows, macos, apk }) => [
  ...LINUX,
  `photo-time-machine-v2.1.0-windows-x64-setup${windows ? '' : '-unsigned'}.exe`,
  `photo-time-machine-v2.1.0-windows-x64${windows ? '' : '-unsigned'}.msi`,
  `photo-time-machine-v2.1.0-macos-universal${macos ? '' : '-unsigned'}.dmg`,
  ...(apk ? [apk] : []),
];

test('an unsigned run says how to get past SmartScreen and Gatekeeper, and names its files', () => {
  const apk = 'photo-time-machine-v2.1.0-android-throwaway-signed.apk';
  const notes = renderNotes({
    ...base,
    files: files({ apk }),
    windowsSigned: false,
    macosSigned: false,
    android: { apk, key: 'throwaway', cert: 'ab12' },
  });
  assert.match(notes, /^\*\*Pre-release\.\*\* Desktop and Android builds/);
  assert.match(notes, /Nothing in the desktop apps is notarized or code-signed by a publisher\./);
  assert.match(notes, /`photo-time-machine-v2\.1\.0-windows-x64-setup-unsigned\.exe`/);
  assert.match(notes, /`photo-time-machine-v2\.1\.0-macos-universal-unsigned\.dmg`/);
  assert.match(notes, /Run anyway/);
  assert.match(notes, /Open Anyway/);
  assert.match(notes, /made for this build and then thrown away/);
  assert.match(notes, /Signing certificate SHA-256: `ab12`/);
  assert.doesNotMatch(notes, /\{\{/);
});

test('a signed run claims only what was signed', () => {
  const apk = 'photo-time-machine-v2.1.0-android-release-signed.apk';
  const notes = renderNotes({
    ...base,
    files: files({ windows: true, macos: true, apk }),
    windowsSigned: true,
    macosSigned: true,
    android: { apk, key: 'keystore', cert: 'cd34' },
  });
  assert.match(notes, /signed with Developer ID and notarized/);
  assert.match(notes, /Authenticode signature/);
  assert.match(notes, /the project's release key/);
  assert.doesNotMatch(notes, /Run anyway|Open Anyway|unsigned|\{\{/);

  const macOnly = renderNotes({ ...base, files: files({ macos: true }), windowsSigned: false, macosSigned: true });
  assert.match(macOnly, /the Windows installers are not signed/);
  assert.match(macOnly, /Run anyway/);
  assert.match(macOnly, /No Android build in this release\./);
  assert.match(macOnly, /^\*\*Pre-release\.\*\* Desktop builds/);
});

test('an APK signed with the release key is not contradicted by the desktop line', () => {
  // A run with only the Android keystore secrets: the APK is signed, neither desktop app is.
  const apk = 'photo-time-machine-v2.1.0-android-release-signed.apk';
  const notes = renderNotes({
    ...base,
    files: files({ apk }),
    windowsSigned: false,
    macosSigned: false,
    android: { apk, key: 'keystore', cert: 'ef56' },
  });
  assert.match(notes, /the project's release key/);
  assert.match(notes, /Nothing in the desktop apps is notarized or code-signed by a publisher\./);
  assert.doesNotMatch(notes, /Nothing here is notarized|\{\{/);
});

test('notes are refused when the files do not match what was signed', () => {
  assert.throws(
    () => renderNotes({ ...base, files: files({}), windowsSigned: true, macosSigned: false }),
    /expected one release file matching .*windows-x64-setup/,
  );
  assert.throws(
    () => renderNotes({ ...base, files: files({}), windowsSigned: false, macosSigned: false, android: { apk: 'missing.apk', key: 'throwaway', cert: 'x' } }),
    /missing\.apk is not among the release files/,
  );
  const apk = 'photo-time-machine-v2.1.0-android-throwaway-signed.apk';
  assert.throws(
    () => renderNotes({ ...base, files: files({ apk }), windowsSigned: false, macosSigned: false, android: { apk, key: 'debug', cert: 'x' } }),
    /ANDROID_KEY must be keystore or throwaway/,
  );
});
