package bg.srednaskorost.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.bluetooth.BluetoothDevice;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;

/** Opens the app when the phone connects to the Bluetooth device the user picked as their car, and tells it when that device disconnects. */
public class BtReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        boolean connected = BluetoothDevice.ACTION_ACL_CONNECTED.equals(intent.getAction());
        if (!connected && !BluetoothDevice.ACTION_ACL_DISCONNECTED.equals(intent.getAction())) return;
        String car = ctx.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE).getString("car", "");
        BluetoothDevice device = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
        if (car.isEmpty() || device == null || !car.equalsIgnoreCase(device.getAddress())) return;
        MainActivity running = MainActivity.current;
        if (running != null) {   // already running: the page decides whether to stop after a disconnect
            running.js("window.__nativeCar&&window.__nativeCar(" + connected + ")");
            return;
        }
        if (!connected) return;

        Intent open = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        // Android lets a background app open a screen only when it may draw over other apps; otherwise ask with a notification
        if (Settings.canDrawOverlays(ctx)) {
            try { ctx.startActivity(open); return; } catch (RuntimeException ignored) { }
        }
        boolean en = "en".equals(ctx.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE).getString("lang", "bg"));
        try {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            nm.createNotificationChannel(new NotificationChannel("car", ctx.getString(R.string.channel_car), NotificationManager.IMPORTANCE_HIGH));
            nm.notify(2, new Notification.Builder(ctx, "car")
                    .setSmallIcon(R.drawable.ic_stat)
                    .setContentTitle(ctx.getString(en ? R.string.app_name_en : R.string.app_name))
                    .setContentText(ctx.getString(en ? R.string.car_connected_en : R.string.car_connected))
                    .setAutoCancel(true)
                    .setContentIntent(PendingIntent.getActivity(ctx, 2, open, PendingIntent.FLAG_IMMUTABLE))
                    .build());
        } catch (RuntimeException ignored) { }   // notifications not allowed
    }
}
