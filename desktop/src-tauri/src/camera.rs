//! WebKitGTK leaves the permission decision to its host. Ask for each capture
//! and keep the decision scoped to the page which opened the prompt.
use gtk::prelude::{Cast, DialogExt, GtkWindowExt, MessageDialogExt, WidgetExt};
use gtk::{ButtonsType, DialogFlags, MessageDialog, MessageType, ResponseType};
use std::cell::Cell;
use tauri::Url;
use webkit2gtk::{
    PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt,
    WebView, WebViewExt,
};

fn can_prompt(uri: &str, dev: Option<&Url>, video: bool, audio: bool) -> bool {
    let Ok(url) = Url::parse(uri) else {
        return false;
    };
    video
        && !audio
        && url.username().is_empty()
        && url.password().is_none()
        && ((url.scheme() == "tauri"
            && url.host_str() == Some("localhost")
            && url.port().is_none())
            || dev.is_some_and(|server| server.origin() == url.origin()))
}

pub fn install(view: &WebView, dev: Option<Url>) {
    if let Some(settings) = WebViewExt::settings(view) {
        settings.set_enable_media_stream(true);
    }
    view.connect_permission_request(move |view, request| {
        let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else {
            return false;
        };
        let page = view.uri().unwrap_or_default();
        if !can_prompt(
            &page,
            dev.as_ref(),
            media.is_for_video_device(),
            media.is_for_audio_device(),
        ) {
            request.deny();
            return true;
        }
        let Some(parent) = view
            .toplevel()
            .and_then(|w| w.downcast::<gtk::Window>().ok())
        else {
            request.deny();
            return true;
        };
        let dialog = MessageDialog::new(
            Some(&parent),
            DialogFlags::MODAL | DialogFlags::DESTROY_WITH_PARENT,
            MessageType::Question,
            ButtonsType::None,
            "Allow Magic Window to use your camera?",
        );
        dialog.set_title("Photo Time Machine");
        dialog.set_secondary_text(Some(
            "Head tracking runs on this device. Turn off Magic Window to stop the camera.",
        ));
        dialog.add_button("Cancel", ResponseType::Cancel);
        dialog.add_button("Allow camera", ResponseType::Accept);
        dialog.set_default_response(ResponseType::Cancel);

        // Retain the request for the async response. Closing the dialog can itself
        // send a response, so take the request exactly once.
        let pending = Cell::new(Some(request.clone()));
        let view = view.clone();
        dialog.connect_response(move |dialog, response| {
            let Some(request) = pending.take() else {
                return;
            };
            if response == ResponseType::Accept && view.uri().as_ref() == Some(&page) {
                request.allow();
            } else {
                request.deny();
            }
            dialog.close();
        });
        dialog.show_all();
        true
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_local_viewer_can_ask_for_video_only() {
        let bundled = "tauri://localhost/view/a_photo";
        assert!(can_prompt(bundled, None, true, false));
        assert!(!can_prompt(bundled, None, true, true));
        assert!(!can_prompt(bundled, None, false, true));
        assert!(!can_prompt(bundled, None, false, false));
        for other in [
            "tauri://other/",
            "tauri://localhost:88/",
            "https://example.com/",
            "about:blank",
        ] {
            assert!(!can_prompt(other, None, true, false));
        }
        let dev = Url::parse("http://localhost:3000/").unwrap();
        assert!(can_prompt(dev.as_str(), Some(&dev), true, false));
        assert!(!can_prompt(dev.as_str(), None, true, false));
        assert!(!can_prompt(
            "http://localhost:8000/",
            Some(&dev),
            true,
            false
        ));
    }
}
