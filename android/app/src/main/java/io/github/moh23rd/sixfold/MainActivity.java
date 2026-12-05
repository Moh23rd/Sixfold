package io.github.moh23rd.sixfold;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.capacitorjs.plugins.splashscreen.SplashScreenPlugin;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginLoadException;
import com.getcapacitor.PluginManager;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static final String EXTRA_ACTION = "sixfold.action";
    // Logcat tag for the back-key trail: what the App plugin saw when a back
    // press arrived. Read it before blaming the input path for a missing return.
    private static final String BACK_LOG = "SixfoldBack";
    private static final float TEXT_ZOOM_MIN = 0.85f;
    // How far the page follows the system text size. 1.3 is Android's largest
    // preset and the point the fixed chrome still holds: at 1.5 a 32.6px sudoku
    // digit no longer fits its 29px cell, and the board's title collides with
    // the clock. The page stops following the setting here instead of breaking
    // the board at the accessibility sizes above it.
    private static final float TEXT_ZOOM_MAX = 1.3f;

    // The bar heights the page was last given, in CSS pixels. -1 means nothing
    // has been reported yet, so the first pass always crosses the bridge.
    private static final int NO_INSET = -1;
    private int insetTop = NO_INSET;
    private int insetRight = NO_INSET;
    private int insetBottom = NO_INSET;
    private int insetLeft = NO_INSET;
    private int paintCallbackId = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // A shortcut can start the activity before the page exists. Keep the
        // action until the page asks for it; a normal launcher start leaves it
        // null. A recreated activity is handed the original intent again — the
        // shortcut extra is still in it — so only a fresh launch may read it,
        // or changing the system font size would replay the shortcut.
        if (savedInstanceState == null) captureAction(getIntent());

        // The page reports its surface colour whenever the appearance changes, so
        // the last reported colour is the appearance this launch should open in.
        // Picking the launch theme here — before the splash is installed — keeps
        // the splash and its handoff in that appearance instead of the phone's
        // day/night setting. No stored colour leaves the day/night theme in place.
        // Keep the system's per-app night mode in step with the page's own
        // choice first: that is what the next cold start's system-painted
        // splash resolves, before this callback can run. The activity theme
        // below still handles API < 31 and the very first launch.
        WindowSurfacePlugin.applyNightMode(this, WindowSurfacePlugin.storedTheme(this));

        final int surface = WindowSurfacePlugin.storedColor(this);
        if (surface != 0) {
            setTheme(isDark(surface) ? R.style.AppTheme_NoActionBarLaunch_Dark : R.style.AppTheme_NoActionBarLaunch_Light);
        }

        // Install the platform launch screen here, from the theme chosen above.
        // This call also swaps postSplashScreenTheme in for the running app.
        // The SplashScreen plugin then keeps its full-screen launch picture up
        // (launchAutoHide is off) until the page signals that the hub or guide
        // has painted. That extra layer is what covers the cold WebView's first
        // frames after Android's platform splash exits; the page-side handoff
        // in js/native.js hides it.
        SplashScreen.installSplashScreen(this);

        super.onCreate(savedInstanceState);

        // installSplashScreen (above) swaps in postSplashScreenTheme during
        // super.onCreate, so this lands after the handoff and gives every surface
        // the exact palette colour rather than the flat light/dark one the themes
        // carry. The WebView
        // needs it too: it paints white until the page has a background of its own,
        // which read as a second, blank splash between the launch screen and the
        // hub. One helper owns all three, so the launch and every later report
        // cannot drift apart.
        final int webViewSurface = surface != 0 ? surface : ContextCompat.getColor(this, R.color.app_surface);
        final Bridge bridge = getBridge();
        final WebView webView = bridge.getWebView();
        WindowSurfacePlugin.applySurface(this, webView, webViewSurface);

        // Android's font-size setting is otherwise invisible to a WebView: it
        // renders CSS pixels at a fixed scale, so a reader who raised the system
        // size still got the same small copy. Follow it, capped where the
        // layouts still hold together; the page's own type scale remains the
        // floor for a reader who has not changed the setting.
        webView.getSettings().setTextZoom(textZoom(getResources().getConfiguration().fontScale));

        // Links to GitHub belong in the browser, not in a chromeless WebView
        // with no address bar. The shell's own pages all come from localhost,
        // so anything else is handed to the system and the page stays put.
        webView.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                final Uri url = request.getUrl();
                final String scheme = url.getScheme();
                final String host = url.getHost();
                if (("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                    && !"localhost".equalsIgnoreCase(host)
                    && !"127.0.0.1".equals(host)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, url));
                    } catch (ActivityNotFoundException ignored) {
                        // No browser installed: leave the app where it is.
                    }
                    return true;
                }
                return super.shouldOverrideUrlLoading(view, request);
            }

            // A new document starts with no custom properties, so the legal page
            // needs the bar heights again even though the window's own insets
            // have not moved.
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                paintCallbackId += 1;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pushInsets(true);
            }
        });

        // Draw the WebView behind the system bars. installStableInsets below
        // leaves the content full-bleed and reports the bar heights to the page
        // (SystemBars' handling is off).
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getWindow().setNavigationBarContrastEnforced(false);
        }

        installStableInsets();
    }

    /* The app's plugins are registered here, in the hook the activity runs after
       capacitor.plugins.json has been read and before the bridge builds
       anything.

       The splash plugin is replaced in that list rather than shadowed by id: a
       PluginHandle loads its plugin as soon as the handle is created, so the
       shipped class has to leave the list before create() or its launch splash
       would exist with nobody left to hide it. That splash is the one whose
       hide() removes the pre-draw listener off the UI thread and kills API 34
       on a cold start (see SplashHiderPlugin); ours carries the same plugin id,
       so js/native.js keeps calling "SplashScreen". */
    @Override
    protected void load() {
        try {
            final List<Class<? extends Plugin>> plugins =
                new ArrayList<>(new PluginManager(getAssets()).loadPluginClasses());
            if (plugins.remove(SplashScreenPlugin.class)) plugins.add(SplashHiderPlugin.class);
            bridgeBuilder.setPlugins(plugins);
        } catch (PluginLoadException ignored) {
            // The shipped list stays in place, which is how the app launched
            // before this swap existed; the app's own plugins are still added
            // below.
        }
        registerPlugin(GallerySavePlugin.class);
        registerPlugin(WindowSurfacePlugin.class);
        registerPlugin(HapticsPlugin.class);
        registerPlugin(LaunchActionPlugin.class);
        registerPlugin(LaunchPaintPlugin.class);
        registerPlugin(WallpaperColorsPlugin.class);
        super.load();
    }

    /**
     * Arms one Android visual-state callback after the page says its launch
     * layer is ready. The callback is the proof that the WebView committed a
     * frame; the page waits for the values it writes before hiding the OS
     * splash. It is deliberately not triggered from onPageFinished, which can
     * run before the guide or hub has painted.
     */
    void requestPaintSignal(PluginCall call) {
        final Bridge bridge = getBridge();
        final WebView view = bridge == null ? null : bridge.getWebView();
        if (view == null) {
            if (call != null) call.reject("no WebView");
            return;
        }
        final int callbackId = ++paintCallbackId;
        view.postVisualStateCallback(SystemClock.uptimeMillis(), new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long requestId) {
                if (callbackId != paintCallbackId) return;
                view.evaluateJavascript(
                    "window.__sixfoldPainted=true;window.__sixfoldPaintAt=performance.now();",
                    ignored -> { if (call != null) call.resolve(); }
                );
            }
        });
    }

    /* SystemBars' inset handling is disabled in capacitor.config.json, and the
       activity content is not padded for the bars: the WebView keeps the whole
       window and the page paints its own background under the transparent bars,
       which is what edge-to-edge looks like. A padded content view left a flat
       band of the window colour above the status bar and below the navigation
       bar — the page never reached the edges, so the hub and its glass blur
       stopped short of them.

       Padding the DecorView, as that plugin does, is not stable on API 36's
       edge-to-edge window either: the framework clears the DecorView's padding
       between inset passes, so the page height flipped between padded and
       unpadded every few frames. The whole page jumped, and an IME keeps
       dispatching insets, which turned the jump into a flash. The content view
       is only padded for the keyboard, which keeps the focused field above it.
       Consuming the insets stops anything below it from adding a second copy. */
    private void installStableInsets() {
        final View content = findViewById(android.R.id.content);
        if (content == null) return;
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            final Insets bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            final Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            final boolean keyboard = insets.isVisible(WindowInsetsCompat.Type.ime());
            view.setPadding(0, 0, 0, keyboard ? Math.max(bars.bottom, ime.bottom) : 0);
            reportInsets(bars.left, bars.top, bars.right, keyboard ? 0 : bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(content);
    }

    /* The page keeps its own gutters and its glass bands clear of the bars
       through --safe-area-inset-*, which the shell's stylesheet resolves from
       env() and this property. A WebView reports env() as zero, so the heights
       are handed over here, in CSS pixels, whenever they change. While the
       keyboard is up the content is padded instead, so the page is told its
       bottom inset is gone and only one of the two keeps the same clearance. */
    private void reportInsets(int left, int top, int right, int bottom) {
        final float density = getResources().getDisplayMetrics().density;
        final int l = Math.round(left / density);
        final int t = Math.round(top / density);
        final int r = Math.round(right / density);
        final int b = Math.round(bottom / density);
        if (l == insetLeft && t == insetTop && r == insetRight && b == insetBottom) return;
        insetLeft = l;
        insetTop = t;
        insetRight = r;
        insetBottom = b;
        pushInsets(false);
    }

    /* Sets the four properties on the document's root element. Inline on the
       page rather than through a plugin call: the values have to be there for
       the first layout that uses them, and a page navigation starts over. */
    private void pushInsets(boolean force) {
        if (insetTop == NO_INSET && !force) return;
        final Bridge bridge = getBridge();
        if (bridge == null) return;
        final WebView webView = bridge.getWebView();
        if (webView == null) return;
        final String js = "(function(){var s=document.documentElement&&document.documentElement.style;" +
            "if(!s)return;" +
            "s.setProperty('--safe-area-inset-top','" + Math.max(insetTop, 0) + "px');" +
            "s.setProperty('--safe-area-inset-right','" + Math.max(insetRight, 0) + "px');" +
            "s.setProperty('--safe-area-inset-bottom','" + Math.max(insetBottom, 0) + "px');" +
            "s.setProperty('--safe-area-inset-left','" + Math.max(insetLeft, 0) + "px');" +
            "})();";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // The activity is kept across a system font-size change, so the page
        // does not reload back to the hub mid-game; apply the new scale here,
        // because onCreate ran with the previous one.
        final Bridge bridge = getBridge();
        if (bridge != null && bridge.getWebView() != null) {
            final WebSettings settings = bridge.getWebView().getSettings();
            settings.setTextZoom(textZoom(newConfig.fontScale));
        }
    }

    /* A press the page never hears leaves nothing behind: by the time it is
       missing, the input dispatcher has already handed the key to this window,
       so the trail has to start at the activity. These lines record the key
       arriving and what the page's own handler answered, which is the one fact
       that separates a press the app swallowed from one it handed on. Nothing
       here consumes or registers anything, so the path under test is the path
       that ships. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_DOWN) {
            Log.i(BACK_LOG, "back key arrived");
        }
        return super.dispatchKeyEvent(event);
    }

    /* System back is the page's: the activity hands the key to the shell's own
       handler instead of the App plugin's `backButton` event. The plugin's
       listener registry is emptied by Capacitor on every page start
       (`BridgeWebViewClient.onPageStarted` calls `Bridge.reset()`, which calls
       `removeAllListeners()` on every plugin), and its back handler then finds
       no listener and `canGoBack` false and returns without notifying or
       navigating: the press was swallowed with nothing left to show for it.
       Calling the page directly is not affected by that reset. Not calling
       super keeps the dispatcher's callback from handling the same press a
       second time. */
    @Override
    public void onBackPressed() {
        final Bridge bridge = getBridge();
        final WebView view = bridge == null ? null : bridge.getWebView();
        if (view == null) {
            super.onBackPressed();
            return;
        }
        final boolean canGoBack = view.canGoBack();
        // The answer is read back from the WebView, so no listener registry can
        // stand in for the page: 'handled' means the page's own handler ran,
        // 'missing' that this document never exported one.
        final String js = "(function () { var handler = window.SixfoldBack;" +
            " if (typeof handler !== 'function') return 'missing';" +
            " handler({ canGoBack: " + canGoBack + " }); return 'handled'; })()";
        view.evaluateJavascript(
            js, result -> Log.i(BACK_LOG, "back to the page: canGoBack=" + canGoBack + ", handler " + result));
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureAction(intent);
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().evaluateJavascript(
                "window.SixfoldLaunchAction && window.SixfoldLaunchAction()", null);
        }
    }

    /** Android's font-size setting, within the range the layouts can hold. */
    private static int textZoom(float fontScale) {
        return Math.round(Math.min(Math.max(fontScale, TEXT_ZOOM_MIN), TEXT_ZOOM_MAX) * 100);
    }

    private static void captureAction(Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra(EXTRA_ACTION);
        if (action != null && !action.isEmpty()) LaunchActionPlugin.pending = action;
    }

    /** Perceived brightness of a surface colour, enough to pick between two themes. */
    private static boolean isDark(int color) {
        return 0.2126 * Color.red(color) + 0.7152 * Color.green(color) + 0.0722 * Color.blue(color) < 128;
    }
}
