# Photo Time Machine mobile apps

The Android and iOS apps bundle the same viewer. Connect the app to your Photo Time Machine
processing server to create depth from photos or video, browse saved memories and use Magic
Window. The browser and app do their own front-camera tracking. Video frames stay on the device.

## Private Hub sign-in

Connect to the private network, then select **Connect Hub** and **Sign in to a private Hub**.
Enter the HTTPS origin of your authenticated Photo server, including the port. Use a server
you trust that relays device approval to your private Portal. Verify the Portal address and
match the displayed code before approving. The app checks the selected server with the
grant before switching. It retries an interrupted configuration lookup once.

On Android, if the browser closes or fails to load, return to Photo and tap
**Reopen CI Portal**. You can also enter the same code at the displayed
`/device` address in another trusted browser. Stop if you see a certificate
warning. Once you approve, Photo retries a dropped HTTPS health or engine
request once within the original connection timeout. It keeps the grant on
the selected server without requesting another code.

The Android test driver can use `openApprovalPage(page, issuer, address)` from
`scripts/approval-navigation.mjs` for a separate Playwright approval browser.
It retries the initial page request up to twice when the network changes or
Chromium replaces its certificate verifier before the page commits. Both
cases share the same retry limit. Certificate errors stop the test. Wait for
the form before submitting it once. The APK cannot control certificate
verification in another browser.

**Sign in with CI Portal** still starts hosted discovery. A session-only web launcher,
an unauthenticated server and a public scene link cannot accept a private device grant.

## iPhone and iPad

Use Xcode 26 or later and the iOS 15+ simulator or device runtime. Install the CLI dependencies
with `npm ci` in `mobile/` and `web-server/client/`, then run these commands in `mobile/`.

```sh
npm run build:ios
npm run open:ios
```

The Capacitor project uses Swift Package Manager. It includes camera and local-network permission
descriptions. Quick Look opens with the current **AR facing** direction for supported meshes.
The default unauthenticated server allows `capacitor://localhost` from this branch. For an
existing 2.2.0 server, add that exact origin to its `ALLOWED_ORIGINS` before connecting. Use HTTPS
for a remote server.

A simulator build needs no Apple team. A physical iPhone build needs a signing team and
provisioning for `com.companionintelligence.photo`.

## Android

On Android 8 and later, Photo recreates its activity once if the WebView renderer
exits. Another exit within 30 seconds shows a native **Reopen Photo** action.
Reopen the scene and enable Magic Window again. In-progress actions may need to
be repeated. This recovery requires an updated Android app.

After syncing the viewer, run `./gradlew assembleDebugAndroidTest` in
`mobile/android`. This builds every test APK, including the generated Cordova
library. Its test classpath uses the Kotlin BOM in the root `build.gradle` to
keep the standard library and JDK adapters aligned across Capacitor syncs.

On an isolated API 29+ emulator with a separate WebView renderer, run
`./gradlew :app:connectedDebugAndroidTest` from the same directory. The test
deliberately terminates two successive renderers and checks automatic recovery
and the manual retry.

Android uses the same local build and Gradle release workflow below. **View in AR** opens Google
Scene Viewer for HTTPS meshes it can fetch directly. The app itself can view memories from a
plain HTTP server on the local network and meshes that require a server token.

## Build

You need Node 22 or later, JDK 21, and an Android SDK with `platforms;android-36` and
build-tools; set `ANDROID_HOME`. Install the viewer's dependencies once (`npm ci` in
`web-server/client`), then:

```sh
cd mobile
npm ci
npm run build            # viewer build, copy, cap sync, notices, cap copy
cd android
./gradlew assembleRelease
```

| Script | Does |
| --- | --- |
| `build:web` | the root `npm run build` (needs a POSIX shell for `env -u`; on Windows use Git Bash) |
| `copy:web` | `scripts/copy-web.mjs`: refuses a build that carries a server address or the analytics tag (`scripts/check-app-viewer.mjs`), then copies it and `LICENSE` into `www/` |
| `sync` | `cap sync android`: `www/` into the Android project, and the generated Gradle files |
| `notices` | `scripts/third-party-notices.mjs build android`: the viewer's npm packages, Capacitor and the Maven libraries on the release classpath, into `www/THIRD-PARTY-NOTICES.txt`. Needs the synced project, because it asks Gradle |
| `art` | `scripts/native-art.mjs`: launcher icons and launch screens from `assets/icon.svg` |

`android/` is the project `cap add android` generated, committed with its edits and without
build outputs or the files `cap sync` writes (see `android/.gitignore`), the same way as
CI-Spatial-Web's shell.

## Scheme and cleartext

The page is served from `http://localhost` (`androidScheme: 'http'`) and the app allows plain
HTTP (`server.cleartext: true`, `android:usesCleartextTraffic="true"`). That follows from how
people reach their server from a phone:

- **The server picker** offers "This machine" (`http://localhost:8000`) and "Same host"; both
  mean nothing on a phone, so the address field is the only way in. Its own copy says a phone
  needs an HTTPS address, but that is a rule about browsers: an HTTPS page cannot load plain-HTTP
  images and meshes.
- **The docs** (`docs/BRING-YOUR-OWN-SERVER.md`) name an HTTPS tunnel or an HTTPS host as the way
  to reach a server from a phone, and say a plain-HTTP LAN address only half-works in a browser.
- **The Hub and its gateway.** A Companion Hub publishes the viewer at an HTTPS address through
  its gateway, and the processing server's API on host port 18831, plain HTTP. Hub installs run
  the 2.0.0 viewer image, which does not pass `/api` through, so from another device today the
  Hub's server is reached at `http://<hub address>:18831`. `docker compose` likewise publishes
  the server on `:8000`, plain HTTP.

So people reach their server either at an HTTPS address, which works with any setting, or at a
plain-HTTP address on their own network, which an HTTPS-only app would refuse outright. On
`http://localhost` there is no mixed content, so with cleartext allowed both kinds work fully:
splats, thumbnails and meshes. Three things keep that safe enough:

- `http://localhost` is still a secure context, so the camera API works.
- The origin is loopback, which every server, 2.0.0 included, already accepts with auth off.
- With auth off, a server's LAN port is already readable by anything on that network, so the app
  adds no exposure. The picker still assumes `https://` for a bare host name.

`allowMixedContent` stays false (it has no effect on an `http://` page) and `CapacitorHttp` stays
off, so `fetch` is the WebView's own and the server's CORS rules mean what they do on the web.
If a later version moves to `https://localhost`, the WebView's storage moves with the origin and
people must enter their server again.

The picker knows it is in this app (`web-server/client/src/utils/nativeShell.ts`): it hides both
presets, says to enter the computer's address and port (8000 for docker compose, 18831 on a
Hub) or an HTTPS address, and warns that a typed `localhost` is the phone itself.

## Permissions

| Permission | Why |
| --- | --- |
| `INTERNET` | the processing server |
| `CAMERA` | Magic Window head tracking (front camera, video only), asked for when it is switched on. The camera is not a required feature, so devices without one can install the app |

Android adds `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`, the app's own signature permission from
AndroidX. Links out of the app (ci.computer, the docs) open in the browser: Capacitor hands any
page that is not the app's own to the system.

The app's data is neither backed up nor transferred to another device, because the WebView's
storage holds the server address and, when the server has auth on, its bearer token.
`allowBackup="false"` does that alone on Android 11 and earlier. From Android 12 on, for an app
that targets API 31 or later, it stops cloud backup but, on some manufacturers' devices, not
device-to-device transfers. So `android:dataExtractionRules` points at
`res/xml/data_extraction_rules.xml`, which excludes every data domain from both cloud backup and
device transfer and includes nothing. On a new phone, people enter their server again.

## Signing

Release builds are not debuggable, and are signed only when all four of
`ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
`ANDROID_KEY_PASSWORD` are set (`android/app/build.gradle`); some but not all fails the build.
Without them `assembleRelease` writes an unsigned APK. Nothing about a key is ever written into
this directory, and `.gitignore` refuses keystores.

The release workflow (`.github/workflows/native-release.yml`) builds the APK unsigned and signs
it afterwards with the key its `android_signing` input picks:

| Mode | Key |
| --- | --- |
| `auto` (default) | with `sign` on: the keystore secrets when they are set, `throwaway` when none are; only some of them set fails the run, naming the missing ones. With `sign` off: `throwaway` |
| `keystore` | needs `sign`. `ANDROID_KEYSTORE_BASE64` (decoded into the runner's temp directory), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` (defaults to the store password) |
| `throwaway` | a key made with `keytool` for that run and deleted after it |
| `skip` | no APK |

The APK is named for its key: `...-android-release-signed.apk` or
`...-android-throwaway-signed.apk`. Android installs an update only over an app signed with the
same key, so a throwaway-signed APK can never be updated in place: people uninstall it first,
which also clears the server address it remembers. Create the release keystore and its secrets
before any build people should keep.

## Google Play app bundle

`.github/workflows/mobile-release.yml` builds the release app bundle (AAB) and checks its
package, version, target API (36 or later) and 16 KB page support. It is dispatch-only:

```sh
gh workflow run mobile-release.yml --ref main                    # dry run, unsigned
gh workflow run mobile-release.yml --ref main -f mode=upload     # sign and send to internal testing
```

| `mode` | Does |
| --- | --- |
| `dry-run` (default) | builds and checks the bundle, reads no signing secret and keeps it on the run, named `UNSIGNED` |
| `sign` | signs it with the upload key (the keystore secrets above) and keeps it on the run |
| `upload` | signs it and sends it to the internal testing track, as a draft release unless `play_release_status` is `completed`; it needs `PLAY_SERVICE_ACCOUNT_JSON` too |

Nothing here releases to Play production.

- Create the app in Play Console and upload its first bundle there by hand; after that,
  `mode=upload` sends builds to internal testing.
- Raise `versionCode` in `android/app/build.gradle` (and in `tests/native-config.test.mjs`, which
  pins it) before every upload: Play takes each one once.
- Release builds run without R8 (`minifyEnabled false`). The run warns when the bundle holds more
  than 10 MB of DEX code; from February 2027 Google Play asks apps that large for a minimum of
  R8 optimization.

## Icons and launch screens

`npm run art` draws them from `assets/icon.svg`, the source of the web and desktop icons, with
`@resvg/resvg-js`: the legacy and round launcher icons, an adaptive icon (the tile's gradient
behind, the two frames in front inside the safe zone, the frames again as the Android 13 themed
icon) and the launch screens, the icon on the viewer's ground colour `#041620`. Android 12 and
later draw their own launch screen from the adaptive icon on the same colour. None of Capacitor's
placeholders remain; `tests/native-config.test.mjs` checks every size and that no placeholder
came back.

## Licences

The APK carries `LICENSE.txt` (PolyForm Noncommercial 1.0.0) and `THIRD-PARTY-NOTICES.txt` in its
assets; inside the app they are at `http://localhost/LICENSE.txt` and
`http://localhost/THIRD-PARTY-NOTICES.txt`. The notices list the viewer's npm packages, Capacitor
(MIT) and the AndroidX, Kotlin and Cordova libraries (Apache-2.0), with their licence texts. They
cover the viewer and this app only. The desktop installers carry the viewer's and the desktop
app's notices instead, and only the `THIRD-PARTY-NOTICES.txt` attached to a release, which the
release workflow renders from every part it built, lists all of them.

## Verified, and not

Verified on Windows with the Android SDK (local build): `cap sync android` and
`./gradlew assembleRelease` with a throwaway key made outside the clone; `apksigner verify` (v2
scheme, one signer); `aapt2 dump badging` (package, label "Photo Time Machine", versionName
2.1.0, versionCode 210, INTERNET and CAMERA, minSdk 24, targetSdk 36, not debuggable); the
notices and licence in the APK's assets; `aapt2 dump xmltree` of the merged manifest
(`allowBackup` false, `dataExtractionRules` pointing at the rules) and of the compiled rules
(all nine domains excluded from both cloud backup and device transfer). On an Android 15
emulator (WebView 124, software rendering), the release APK showed the setup card without
presets and with the phone's copy, connected to a plain-HTTP server on the host, loaded a
gallery thumbnail and rendered a splat, and the footer's Docs link opened Chrome. Not run: a
physical device, the camera prompt and head tracking, an HTTPS server, Android versions before
15, and a real cloud backup or device-to-device transfer.

## Before a store build

- Choose the permanent application id; an Android id cannot change once uploaded.
- Create the upload keystore and store it as the four Actions secrets, and add the Play service
  account for uploads ([Google Play app bundle](#google-play-app-bundle)).
- A privacy policy and Play's data-safety answers: photos go to the user's own server.
- Decide whether plain HTTP stays allowed for a store build, and whether Android's coming local
  network permission needs declaring for the target SDK in use.
