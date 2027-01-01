package bg.srednaskorost.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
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

    static void setText(String t) {
        LocationService s = current;
        if (t == null || t.equals(text)) return;
        text = t;
        if (s != null) s.getSystemService(NotificationManager.class).notify(ID, s.build());
    }

    @Override
    public void onCreate() {
        super.onCreate();
        current = this;
        NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    private Notification build() {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, LocationService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(text != null ? text : getString(R.string.tracking))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, getString(R.string.stop), stop).build())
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
        if (listening) getSystemService(LocationManager.class).removeUpdates(this);
        if (wake != null && wake.isHeld()) wake.release();
        if (current == this) current = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
