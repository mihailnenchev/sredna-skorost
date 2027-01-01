package bg.srednaskorost.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Shows the web app from the APK's assets and feeds it GPS fixes from LocationService. */
public class MainActivity extends Activity {
    static MainActivity current;

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView web;
    private TextToSpeech tts;
    private volatile boolean voice;
    private ToneGenerator tone;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        current = this;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if ("file".equals(u.getScheme())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });
        web.loadUrl("file:///android_asset/www/index.html");

        try { tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 90); } catch (RuntimeException e) { tone = null; }
        tts = new TextToSpeech(getApplicationContext(), status -> {
            if (status != TextToSpeech.SUCCESS) return;
            int r = tts.setLanguage(new Locale("bg", "BG"));
            voice = r >= TextToSpeech.LANG_AVAILABLE;
            js("window.__nativeVoice&&window.__nativeVoice(" + voice + ")");
        });
    }

    /** Asks for the location permission if needed, then starts the foreground service. */
    private void ensureTracking() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            startTracking();
            return;
        }
        List<String> ask = new ArrayList<>();
        ask.add(Manifest.permission.ACCESS_FINE_LOCATION);
        ask.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (Build.VERSION.SDK_INT >= 33) ask.add(Manifest.permission.POST_NOTIFICATIONS);
        requestPermissions(ask.toArray(new String[0]), 1);
    }

    private void startTracking() {
        try {
            startForegroundService(new Intent(this, LocationService.class));
        } catch (RuntimeException e) {
            js("window.__nativeGps&&window.__nativeGps('wait')");
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) startTracking();
        else js("window.__nativeGps&&window.__nativeGps('denied')");
    }

    /** Called by LocationService for every GPS fix. */
    void fix(Location l) {
        long ageMs = (SystemClock.elapsedRealtimeNanos() - l.getElapsedRealtimeNanos()) / 1_000_000L;
        long t = System.currentTimeMillis() - Math.max(0, ageMs);
        js(String.format(Locale.US, "window.__nativeFix&&window.__nativeFix(%.7f,%.7f,%.1f,%.2f,%d)",
                l.getLatitude(), l.getLongitude(),
                l.hasAccuracy() ? l.getAccuracy() : 0f,
                l.hasSpeed() ? l.getSpeed() : -1f, t));
    }

    void js(String code) {
        main.post(() -> { if (web != null) web.evaluateJavascript(code, null); });
    }

    @Override
    public void onBackPressed() {
        moveTaskToBack(true);   // keep measuring in the background
    }

    @Override
    protected void onDestroy() {
        if (current == this) current = null;
        if (isFinishing()) stopService(new Intent(this, LocationService.class));
        if (tts != null) tts.shutdown();
        if (tone != null) tone.release();
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }

    /** Methods the web app calls as window.AndroidBridge.*; they run on a WebView thread. */
    private class Bridge {
        @JavascriptInterface
        public void start() { main.post(MainActivity.this::ensureTracking); }

        @JavascriptInterface
        public boolean hasVoice() { return voice; }

        @JavascriptInterface
        public void say(String text, int beeps) {
            int n = Math.max(0, Math.min(beeps, 5));
            for (int i = 0; i < n; i++) {
                main.postDelayed(() -> { if (tone != null) tone.startTone(ToneGenerator.TONE_PROP_BEEP, 180); }, i * 300L);
            }
            if (voice && text != null && !text.isEmpty()) {
                main.postDelayed(() -> { if (tts != null) tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "say"); }, n * 300L);
            }
        }

        @JavascriptInterface
        public void status(String text) { LocationService.setText(text); }

        @JavascriptInterface
        public void share(String text) {
            main.post(() -> {
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
                try { startActivity(Intent.createChooser(send, null)); } catch (Exception ignored) { }
            });
        }
    }
}
