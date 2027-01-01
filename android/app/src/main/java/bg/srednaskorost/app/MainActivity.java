package bg.srednaskorost.app;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.SharedPreferences;
import android.provider.Settings;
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

import org.json.JSONArray;
import org.json.JSONObject;

/** Shows the web app from the APK's assets and feeds it GPS fixes from LocationService. */
public class MainActivity extends Activity {
    static MainActivity current;
    static final String PREFS = "app";

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView web;
    private TextToSpeech tts;
    private volatile boolean voice;
    private volatile boolean ttsReady;
    private volatile String lang = "bg";
    private ToneGenerator tone;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        current = this;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // Used by the emulator test to switch the floating window on without tapping through the settings
        if (getIntent() != null && getIntent().getBooleanExtra("overlay", false)) prefs().edit().putBoolean("overlay", true).apply();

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
            ttsReady = true;
            applyLang();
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

    /** Sets the speech language to the one chosen in the app and tells the page whether a voice exists for it. */
    private void applyLang() {
        if (!ttsReady || tts == null) return;
        try {
            int r = tts.setLanguage("en".equals(lang) ? Locale.UK : new Locale("bg", "BG"));
            voice = r >= TextToSpeech.LANG_AVAILABLE;
        } catch (RuntimeException e) { voice = false; }
        js("window.__nativeVoice&&window.__nativeVoice(" + voice + ")");
    }

    /** Stops measuring and closes the app. */
    void stopAll() {
        stopService(new Intent(this, LocationService.class));
        finishAndRemoveTask();
    }

    SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }

    @Override
    protected void onStart() {
        super.onStart();
        LocationService.setAppVisible(true);
        js("window.render&&window.render()");   // settings may have changed while we were away
    }

    @Override
    protected void onStop() {
        LocationService.setAppVisible(false);
        super.onStop();
    }

    /** Paired Bluetooth devices as a JSON array of {n: name, a: address}. */
    private String bondedDevices() {
        JSONArray out = new JSONArray();
        try {
            BluetoothAdapter adapter = getSystemService(BluetoothManager.class).getAdapter();
            if (adapter != null) {
                for (BluetoothDevice d : adapter.getBondedDevices()) {
                    out.put(new JSONObject().put("n", d.getName() == null ? "" : d.getName()).put("a", d.getAddress()));
                }
            }
        } catch (Exception ignored) { }   // no Bluetooth or no permission: empty list
        return out.toString();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code == 2) {
            js("window.__nativeBt&&window.__nativeBt(" + JSONObject.quote(bondedDevices()) + ")");
            return;
        }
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
        public void setLang(String l) { lang = "en".equals(l) ? "en" : "bg"; main.post(MainActivity.this::applyLang); }

        @JavascriptInterface
        public void stop() { main.post(MainActivity.this::stopAll); }

        @JavascriptInterface
        public boolean overlayBig() { return prefs().getBoolean("big", false); }

        @JavascriptInterface
        public void overlayBigSet(boolean big) { prefs().edit().putBoolean("big", big).apply(); LocationService.update(null, null, null, null); }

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
        public void status(String text) { LocationService.update(text, null, null, null); }

        /** Notification text plus the two lines and colour state of the floating window. */
        @JavascriptInterface
        public void update(String text, String big, String small, String state) { LocationService.update(text, big, small, state); }

        @JavascriptInterface
        public String overlayState() {
            if (!prefs().getBoolean("overlay", false)) return "off";
            return Settings.canDrawOverlays(MainActivity.this) ? "on" : "needs";
        }

        @JavascriptInterface
        public void overlaySet(boolean on) {
            prefs().edit().putBoolean("overlay", on).apply();
            if (on && !Settings.canDrawOverlays(MainActivity.this)) {
                main.post(() -> {
                    try { startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))); } catch (Exception ignored) { }
                });
            }
        }

        /** Returns the paired devices, or "" after asking for the Bluetooth permission (the list then arrives via __nativeBt). */
        @JavascriptInterface
        public String btList() {
            if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                main.post(() -> requestPermissions(new String[]{Manifest.permission.BLUETOOTH_CONNECT}, 2));
                return "";
            }
            return bondedDevices();
        }

        @JavascriptInterface
        public String btGet() {
            String a = prefs().getString("car", "");
            if (a.isEmpty()) return "";
            try { return new JSONObject().put("a", a).put("n", prefs().getString("carName", a)).toString(); } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public void btSet(String address, String name) {
            prefs().edit().putString("car", address == null ? "" : address).putString("carName", name == null ? "" : name).apply();
        }

        @JavascriptInterface
        public void share(String text) {
            main.post(() -> {
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
                try { startActivity(Intent.createChooser(send, null)); } catch (Exception ignored) { }
            });
        }
    }
}
