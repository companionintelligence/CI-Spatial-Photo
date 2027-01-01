# Photo Time Machine on headsets and in stores

For the Photo 2.3 developer candidate, start with the [RC17 verification record](release-checks/RC17.md).
It identifies the tested images and separates simulator results from the remaining device checks.

## First headset release

Open a bundled 360° scene, a saved panorama, a generated depth photo, or a guest link in a browser that reports
immersive WebXR support. Choose **Enter headset view** after the photo loads. The installed Horizon
app opens Warm Restaurant and makes one attempt to enter immersive view from the launcher. The
button remains available if the automatic request is declined. Look around from the
capture point. Select the photo away from either button to bring the controls in front of you
without rotating the photo. **Recenter** brings the saved opening heading to the direction you
are facing and keeps the horizon level. Aim at **Exit view** and select it, or use the
headset's system exit. The browser viewer still
supports drag and keyboard controls. Library browsing, scene creation, and link management happen
in the browser. [Meta's WebXR PWA guide](https://developers.meta.com/vr/documentation/web/pwa-webxr-gs/)

For a depth photo, choose **Enter headset view** to see the photo fixed in space. Lean gently
to see depth. **Recenter** places it in front of you again. Headset view needs immersive VR
support. **View in your room** separately requests immersive AR and surface hit testing.
Verify both flows independently on supported hardware, including exit and a return to touch or mouse controls.

Start with Warm Restaurant and Dinner by the Fire. Validate seated viewing, readability, selection
and exit with either controller. Turn away, recall the controls, and confirm that only selecting
**Recenter** rotates the scene. Check system exit and re-entry, and a guest link from a Hub with live
HTTPS sharing. Repeat on each headset before naming it in a listing. Keep the public demos
available to reviewers and supply a review Hub account for private-library and creation flows.
[Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)

## Build the Horizon package

Use the existing HTTPS viewer, JDK 17, Android platform 34 and Android Build Tools 34.0.0.
Point Bubblewrap at the JDK and Android SDK in `~/.bubblewrap/config.json`. The QA configuration
uses its own package ID and the staging viewer. Generate and build it from the repository root.
[Meta PWA packaging guide](https://developers.meta.com/vr/documentation/web/pwa-packaging/)

```sh
node scripts/horizon-package.mjs --qa --build --origin https://ci-spatial-photo-staging.ci-cloud.workers.dev /tmp/photo-horizon-qa
```

For the store, use a separate output directory and run the generator with the production HTTPS
origin and the Horizon Dashboard app ID in `HORIZON_APP_ID`. Set `HORIZON_KEYSTORE` to the approved
Horizon keystore's absolute path, `HORIZON_KEY_ALIAS` to its alias, and `HORIZON_CERT_SHA256` to
its SHA-256 certificate fingerprint. Use the generated `assetlinks.json` to add the signing
certificate and package ID to `/.well-known/assetlinks.json` on the same HTTPS origin. Keep the
keystore outside the web build and configure `BUBBLEWRAP_KEYSTORE_PASSWORD` and
`BUBBLEWRAP_KEY_PASSWORD` through the release environment. Run the generator with `--build`
to create the signed APK. The script pins Meta Bubblewrap 1.24.1, preserves the app version and
sets the generated Quest project to compile and target API 34. Verify the APK metadata and
certificate before installing it on Quest. Test direct launcher entry, exiting, and reopening
a postcard from the hosted viewer before preparing the store submission. [Meta WebXR PWA guide](https://developers.meta.com/vr/documentation/web/pwa-webxr-gs/)

## Store order

| Store | What to prepare |
| --- | --- |
| **CI Marketplace and hosted web** | Deploy the same viewer and authenticated Hub API. Verify Portal sign-in, a real photo-to-scene job, and a guest link with an independent browser before restoring public availability. [Hub and viewer setup](UI-GUIDE.md) |
| **Apple App Store and Google Play** | Use the existing iOS app and Android bundle. Set up production signing and permanent app records. Run TestFlight and Play internal testing with the public demos, review Hub, QR links, permission disclosures, and phone screenshots. [Mobile build guide](../mobile/README.md) · [Apple App Review](https://developer.apple.com/app-store/review/) · [Google Play release guide](https://support.google.com/googleplay/android-developer/answer/9859348) |
| **Meta Horizon Store** | Validate the HTTPS viewer on Quest Browser, then prepare a WebXR PWA store package from the web manifest. Retest immersive entry and public postcards in the installed package. [Meta's WebXR PWA guide](https://developers.meta.com/vr/documentation/web/pwa-webxr-gs/) |
| **Mac App Store and Microsoft Store** | Keep using the existing desktop viewer. Prepare a sandboxed Mac App Store build and test its Hub and camera access. For Windows, certify an MSIX or a properly signed MSI/EXE for the store. [Desktop build guide](../desktop/README.md) · [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) · [Microsoft Store desktop distribution](https://learn.microsoft.com/en-us/windows/apps/distribute-through-store/how-to-distribute-your-win32-app-through-microsoft-store) |
| **PICO and Apple Vision Pro** | Check the WebXR experience on PICO Browser and Safari on Vision Pro. Verify the PICO distribution package for the target OS. For the visionOS App Store, build an immersive SwiftUI and RealityKit viewer against the same Hub and postcard API. [PICO WebXR](https://developer.picoxr.com/document/web/) · [Apple visionOS](https://developer.apple.com/visionos/) |
| **Android XR, SteamVR, and Linux** | Validate the Android app on Android XR and scope a native OpenXR immersive viewer for Android XR and SteamVR distribution. Package the Linux desktop app for Flatpak and check repository eligibility before submission. [Android XR OpenXR](https://developer.android.com/develop/xr/openxr/get-started) · [Steamworks release process](https://partner.steamgames.com/doc/store/releasing?language=english) · [Flathub submission](https://docs.flathub.org/docs/for-app-authors/submission) |

Use one Photo Time Machine identity, support site, privacy policy, and postcard format across
the launch. The current repository uses PolyForm Noncommercial 1.0.0 and some optional
reconstruction weights have their own restrictions. Confirm publisher distribution terms and
the license of each bundled checkpoint before store submission. [Project license](../LICENSE)
