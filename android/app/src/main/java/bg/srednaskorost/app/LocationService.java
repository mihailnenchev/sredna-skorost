package bg.srednaskorost.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/** Foreground service that keeps GPS running while the screen is off or another app is open. */
public class LocationService extends Service implements LocationListener {
    static final String ACTION_STOP = "bg.srednaskorost.app.STOP";
    private static final String CHANNEL = "tracking";
    private static final int ID = 1;

    private static LocationService current;
    private static String text;

    private PowerManager.WakeLock wake;
    private boolean listening;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile boolean appVisible = true;
    private static String big = "–", small = "км/ч", state = "idle";

    // Android Auto: pairs of title and text for the rows on the car display, and the screen to redraw when they change
    static volatile String[] car;
    static volatile Runnable carListener;

    static void setCar(String[] rows) {
        car = rows;
        MAIN.post(() -> { Runnable r = carListener; if (r != null) { try { r.run(); } catch (RuntimeException ignored) { } } });
    }

    // Floating window shown over other apps while ours is in the background
    private LinearLayout bubble;
    private TextView bubbleBig, bubbleSmall, bubbleCam;
    private WindowManager.LayoutParams bubbleLp;

    /** Called from the web app (any thread): new notification text and floating window content. */
    static void update(String t, String b, String sm, String st) {
        MAIN.post(() -> {
            LocationService s = current;
            if (b != null) big = b;
            if (sm != null) small = sm;
            if (st != null) state = st;
            boolean changed = t != null && !t.equals(text);
            if (changed) text = t;
            if (s != null && (changed || (t == null && b == null && sm == null && st == null))) {   // all null: a setting changed
                try { s.getSystemService(NotificationManager.class).notify(ID, s.build()); } catch (RuntimeException ignored) { }
            }
            if (s != null) s.syncBubble();
        });
    }

    static void setAppVisible(boolean visible) {
        appVisible = visible;
        MAIN.post(() -> { if (current != null) current.syncBubble(); });
    }

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    /** Shows, updates or hides the floating window to match the setting, the permission and whether the app is on screen. */
    private void syncBubble() {
        boolean want = !appVisible
                && getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE).getBoolean("overlay", false)
                && Settings.canDrawOverlays(this);
        WindowManager wm = getSystemService(WindowManager.class);
        try {
            if (!want) {
                if (bubble != null) { wm.removeView(bubble); bubble = null; }
                return;
            }
            if (bubble == null) {
                bubble = new LinearLayout(this);
                bubble.setOrientation(LinearLayout.VERTICAL);
                bubble.setGravity(Gravity.CENTER_HORIZONTAL);
                bubble.setPadding(dp(14), dp(6), dp(14), dp(8));
                bubbleBig = new TextView(this);
                bubbleBig.setTextColor(0xFFFFFFFF);
                bubbleBig.setTypeface(Typeface.DEFAULT_BOLD);
                bubbleBig.setGravity(Gravity.CENTER);
                bubbleSmall = new TextView(this);
                bubbleSmall.setTextColor(0xFFFFFFFF);
                bubbleSmall.setGravity(Gravity.CENTER);
                bubble.addView(bubbleBig);
                bubble.addView(bubbleSmall);
                // Optional button that records a camera at the current position without opening the app
                bubbleCam = new TextView(this);
                bubbleCam.setTextColor(0xFFFFFFFF);
                bubbleCam.setTextSize(14);
                bubbleCam.setTypeface(Typeface.DEFAULT_BOLD);
                bubbleCam.setGravity(Gravity.CENTER);
                bubbleCam.setPadding(dp(10), dp(8), dp(10), dp(8));
                GradientDrawable camBg = new GradientDrawable();
                camBg.setCornerRadius(dp(10));
                camBg.setStroke(dp(1), 0xFFFFFFFF);
                bubbleCam.setBackground(camBg);
                LinearLayout.LayoutParams camLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                camLp.topMargin = dp(6);
                bubbleCam.setLayoutParams(camLp);
                bubbleCam.setOnClickListener(v -> {
                    MainActivity a = MainActivity.current;
                    if (a != null) a.js("window.__nativeAddCam&&window.__nativeAddCam()");
                    bubbleCam.setText("✓");
                    MAIN.postDelayed(() -> { if (bubbleCam != null) bubbleCam.setText(""); if (current != null) current.syncBubble(); }, 1500);
                });
                bubble.addView(bubbleCam);
                if (bubbleLp == null) {
                    bubbleLp = new WindowManager.LayoutParams(
                            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
                    bubbleLp.gravity = Gravity.TOP | Gravity.START;
                    android.content.SharedPreferences p = getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE);
                    bubbleLp.x = p.getInt("bx", dp(12));   // where the user left it last time
                    bubbleLp.y = p.getInt("by", dp(140));
                }
                bubble.setOnTouchListener(new View.OnTouchListener() {
                    private float downX, downY; private int startX, startY; private boolean moved;
                    @Override public boolean onTouch(View v, MotionEvent e) {
                        switch (e.getActionMasked()) {
                            case MotionEvent.ACTION_DOWN:
                                downX = e.getRawX(); downY = e.getRawY(); startX = bubbleLp.x; startY = bubbleLp.y; moved = false;
                                return true;
                            case MotionEvent.ACTION_MOVE:
                                float dx = e.getRawX() - downX, dy = e.getRawY() - downY;
                                if (Math.abs(dx) > dp(8) || Math.abs(dy) > dp(8)) moved = true;
                                if (moved && bubble != null) {
                                    bubbleLp.x = startX + (int) dx; bubbleLp.y = startY + (int) dy;
                                    try { getSystemService(WindowManager.class).updateViewLayout(bubble, bubbleLp); } catch (RuntimeException ignored) { }
                                }
                                return true;
                            case MotionEvent.ACTION_UP:
                                if (moved) getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE).edit().putInt("bx", bubbleLp.x).putInt("by", bubbleLp.y).apply();
                                if (!moved) {   // a tap brings the app back
                                    try { startActivity(new Intent(LocationService.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (RuntimeException ignored) { }
                                }
                                return true;
                            default:
                                return false;
                        }
                    }
                });
                wm.addView(bubble, bubbleLp);
            }
            android.content.SharedPreferences sp = getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE);
            boolean large = sp.getBoolean("big", false);
            bubbleCam.setVisibility(sp.getBoolean("camBtn", false) ? View.VISIBLE : View.GONE);
            if (!"✓".contentEquals(bubbleCam.getText())) bubbleCam.setText("en".equals(sp.getString("lang", "bg")) ? "+ camera" : "+ камера");

            bubbleBig.setTextSize(large ? 46 : 30);
            bubbleSmall.setTextSize(large ? 19 : 13);
            bubbleBig.setText(big);
            bubbleSmall.setText(small);
            GradientDrawable bg = new GradientDrawable();
            bg.setCornerRadius(dp(16));
            bg.setColor("bad".equals(state) ? 0xE6C8102E : "warn".equals(state) ? 0xE6A85D00 : "ok".equals(state) ? 0xE60B6B43 : 0xE6101513);
            bubble.setBackground(bg);
        } catch (RuntimeException e) {   // permission revoked meanwhile, or the window is already gone
            bubble = null;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        current = this;
        NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    private boolean english() { return "en".equals(getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE).getString("lang", "bg")); }

    private Notification build() {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, LocationService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(getString(english() ? R.string.app_name_en : R.string.app_name))
                .setContentText(text != null ? text : getString(english() ? R.string.tracking_en : R.string.tracking))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, getString(english() ? R.string.stop_en : R.string.stop), stop).build())
                .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            MainActivity a = MainActivity.current;
            if (a != null) a.finishAndRemoveTask();
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(ID, build());
            if (!listening) {
                getSystemService(LocationManager.class).requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this, Looper.getMainLooper());
                listening = true;
            }
            syncBubble();
            if (wake == null) {
                wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "srednaskorost:gps");
                wake.acquire();
            }
        } catch (RuntimeException e) {   // no permission, or GPS hardware missing
            MainActivity a = MainActivity.current;
            if (a != null) a.js("window.__nativeGps&&window.__nativeGps('denied')");
            stopSelf();
        }
        return START_STICKY;
    }

    @Override
    public void onLocationChanged(Location l) {
        MainActivity a = MainActivity.current;
        if (a != null) a.fix(l);
    }

    @Override public void onProviderDisabled(String provider) {
        MainActivity a = MainActivity.current;
        if (a != null) a.js("window.__nativeGps&&window.__nativeGps('off')");
    }
    @Override public void onProviderEnabled(String provider) { }
    @Override public void onStatusChanged(String provider, int status, Bundle extras) { }   // required before Android 11

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (bubble != null) { try { getSystemService(WindowManager.class).removeView(bubble); } catch (RuntimeException ignored) { } bubble = null; }
        if (listening) getSystemService(LocationManager.class).removeUpdates(this);
        if (wake != null && wake.isHeld()) wake.release();
        if (current == this) current = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
