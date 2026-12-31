package com.companionintelligence.photo;

import android.os.Bundle;
import android.os.SystemClock;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    // The singleTask activity is recreated on recovery. Keep the guard across
    // instances, on the UI thread, without storing any navigation or user data.
    private static final long RETRY_INTERVAL_MS = 30_000;
    private static long retryAfter;

    @Override
    public void onCreate(Bundle state) {
        registerPlugin(PhotoSceneViewerPlugin.class);
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (bridge == null || view != bridge.getWebView()) return true;

                // A dead renderer cannot reload. Detach it and run Capacitor's
                // normal teardown exactly once, including native plugin cleanup.
                if (view.getParent() instanceof ViewGroup parent) parent.removeView(view);
                bridge.onDestroy();
                bridge.onDetachedFromWindow();
                bridge = null;
                if (isFinishing() || isDestroyed()) return true;

                long now = SystemClock.elapsedRealtime();
                if (now >= retryAfter) {
                    retryAfter = now + RETRY_INTERVAL_MS;
                    recreate();
                } else {
                    // Repeated startup failures must not spin up more renderers.
                    setContentView(R.layout.renderer_recovery);
                    findViewById(R.id.retry_viewer).setOnClickListener(button -> {
                        button.setEnabled(false);
                        retryAfter = SystemClock.elapsedRealtime() + RETRY_INTERVAL_MS;
                        recreate();
                    });
                }
                return true;
            }
        });
        super.onCreate(state);
    }
}
