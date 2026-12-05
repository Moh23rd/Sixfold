package io.github.moh23rd.sixfold;

import android.util.Log;

import androidx.appcompat.app.AppCompatActivity;

import com.capacitorjs.plugins.splashscreen.SplashScreenPlugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The launch splash plugin, with hide() on the UI thread.
 *
 * Capacitor runs a plugin method on its own "CapacitorPlugins" thread, and the
 * stock hide() removes the launch pre-draw listener from that thread. A
 * ViewTreeObserver may only be mutated from the UI thread: while the listener
 * returns false the UI thread dispatches a pre-draw pass every frame, and the
 * off-thread removal shifts the listener array under it. On API 34 the pass
 * then calls a null listener and the app dies on a cold start, which the
 * emulator row read as "FATAL EXCEPTION: main ...
 * ViewTreeObserver.dispatchOnPreDraw". Deferring the whole hide to the UI
 * thread keeps the removal and the dispatch on one thread, and changes nothing
 * else: it is the thread the call was meant to run on
 * (ionic-team/capacitor-plugins#2627, still open in 8.0.2).
 */
@CapacitorPlugin(name = "SplashScreen")
public class SplashHiderPlugin extends SplashScreenPlugin {

    // One line, like the back-key trail: which thread hid the launch splash is
    // the fact a launch crash report needs.
    private static final String LOG = "SixfoldSplash";

    @Override
    @PluginMethod
    public void hide(final PluginCall call) {
        final AppCompatActivity activity = getActivity();
        if (activity == null) {
            super.hide(call);
            return;
        }
        activity.runOnUiThread(() -> hideOnUiThread(call));
    }

    /* Only reached from the activity's own run loop, so super.hide()'s removal
       of the pre-draw listener cannot interleave with a dispatch. */
    private void hideOnUiThread(final PluginCall call) {
        Log.i(LOG, "hiding the launch splash on " + Thread.currentThread().getName());
        super.hide(call);
    }
}
