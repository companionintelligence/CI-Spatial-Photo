# Photo Time Machine on headsets and in stores

## First headset release

Open a bundled 360° scene, a saved panorama, or a guest panorama link in a browser that reports
immersive WebXR support. Choose **Enter headset view** after the photo loads. Look around from the
capture point, then aim at **Exit headset view** and select it, or use the headset's system exit.
The 360° image keeps a level horizon and uses the saved opening heading. The browser viewer still
supports drag and keyboard controls. Library browsing, scene creation, and link management happen
in the browser. [Meta's WebXR PWA guide](https://developers.meta.com/vr/documentation/web/pwa-webxr-gs/)

Start with Warm Restaurant and Dinner by the Fire. Validate seated viewing, readability, selection
and exit with either controller, system exit and re-entry, and a guest link from a Hub with live
HTTPS sharing. Repeat on each headset before naming it in a listing. Keep the public demos
available to reviewers and supply a review Hub account for private-library and creation flows.
[Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)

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
