package com.companionintelligence.photo;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PhotoSceneViewer")
public class PhotoSceneViewerPlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        String source = call.getString("url");
        if (source == null) {
            call.reject("Open a memory with an HTTPS mesh to use Scene Viewer.");
            return;
        }

        Uri file = Uri.parse(source);
        if (!"https".equals(file.getScheme()) || file.getHost() == null || file.getUserInfo() != null
                || file.getQueryParameterNames().size() != 1
                || !"glb".equals(file.getQueryParameter("format"))
                || file.getPath() == null
                || !file.getPath().matches("/api/v1/assets/[A-Za-z0-9_]+/file")) {
            call.reject("Open a memory with an HTTPS mesh to use Scene Viewer.");
            return;
        }

        Uri viewer = Uri.parse("https://arvr.google.com/scene-viewer/1.0").buildUpon()
                .appendQueryParameter("file", file.toString())
                .appendQueryParameter("mode", "ar_preferred")
                .build();
        Intent intent = new Intent(Intent.ACTION_VIEW, viewer);
        intent.setPackage("com.google.android.googlequicksearchbox");

        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Google Scene Viewer is unavailable on this device. You can still explore this mesh here.");
        }
    }
}
