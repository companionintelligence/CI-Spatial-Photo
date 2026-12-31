package com.companionintelligence.photo;

import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.os.SystemClock;
import android.webkit.WebView;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public class RendererRecoveryTest {
    private interface Check {
        boolean run(MainActivity activity);
    }

    private static void await(ActivityScenario<MainActivity> scenario, String step, Check check) {
        long deadline = SystemClock.elapsedRealtime() + 20_000;
        AtomicBoolean passed = new AtomicBoolean();
        do {
            scenario.onActivity(activity -> passed.set(check.run(activity)));
            if (passed.get()) return;
            SystemClock.sleep(100);
        } while (SystemClock.elapsedRealtime() < deadline);
        fail(step);
    }

    private static boolean terminateReadyRenderer(MainActivity activity) {
        if (activity.getBridge() == null) return false;
        WebView view = activity.getBridge().getWebView();
        if (view.getProgress() < 100 || view.getWebViewRenderProcess() == null) return false;
        assertTrue(view.getWebViewRenderProcess().terminate());
        return true;
    }

    @Test
    public void recoverOnceThenWaitForManualRetry() {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            AtomicReference<MainActivity> first = new AtomicReference<>();
            await(scenario, "first renderer", activity -> {
                first.set(activity);
                return terminateReadyRenderer(activity);
            });
            await(scenario, "automatic restart", activity ->
                    activity != first.get() && terminateReadyRenderer(activity));
            await(scenario, "native retry", activity -> activity.getBridge() == null
                    && activity.findViewById(R.id.retry_viewer) != null
                    && activity.findViewById(R.id.retry_viewer).performClick());
            await(scenario, "manual restart", activity -> activity.getBridge() != null
                    && activity.getBridge().getWebView().getProgress() == 100);
        }
    }
}
