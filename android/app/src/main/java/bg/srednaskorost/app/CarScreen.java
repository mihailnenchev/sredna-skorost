package bg.srednaskorost.app;

import android.content.Context;
import android.content.Intent;

import androidx.annotation.NonNull;
import androidx.car.app.CarContext;
import androidx.car.app.Screen;
import androidx.car.app.model.Action;
import androidx.car.app.model.MessageTemplate;
import androidx.car.app.model.Pane;
import androidx.car.app.model.PaneTemplate;
import androidx.car.app.model.Row;
import androidx.car.app.model.Template;
import androidx.lifecycle.DefaultLifecycleObserver;
import androidx.lifecycle.LifecycleOwner;

/** The one screen shown on the car display: up to four rows that the page fills in through AndroidBridge.car(). */
public class CarScreen extends Screen implements DefaultLifecycleObserver {
    private final Runnable refresh = this::invalidate;

    CarScreen(@NonNull CarContext ctx) {
        super(ctx);
        getLifecycle().addObserver(this);
    }

    @Override public void onStart(@NonNull LifecycleOwner owner) { LocationService.carListener = refresh; }
    @Override public void onStop(@NonNull LifecycleOwner owner) { if (LocationService.carListener == refresh) LocationService.carListener = null; }

    @NonNull
    @Override
    public Template onGetTemplate() {
        Context ctx = getCarContext();
        boolean en = "en".equals(ctx.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE).getString("lang", "bg"));
        String title = ctx.getString(en ? R.string.app_name_en : R.string.app_name);
        String[] rows = LocationService.car;
        if (MainActivity.current == null || rows == null) {
            // The measuring runs in the phone app; without it there is nothing to show
            return new MessageTemplate.Builder(ctx.getString(en ? R.string.car_open_en : R.string.car_open))
                    .setTitle(title)
                    .setHeaderAction(Action.APP_ICON)
                    .addAction(new Action.Builder()
                            .setTitle(ctx.getString(en ? R.string.car_open_btn_en : R.string.car_open_btn))
                            .setOnClickListener(() -> {
                                try { ctx.startActivity(new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (RuntimeException ignored) { }
                                invalidate();
                            })
                            .build())
                    .build();
        }
        Pane.Builder pane = new Pane.Builder();
        for (int i = 0; i + 1 < rows.length && i < 8; i += 2) {
            if (rows[i] == null || rows[i].isEmpty()) continue;
            Row.Builder row = new Row.Builder().setTitle(rows[i]);
            if (rows[i + 1] != null && !rows[i + 1].isEmpty()) row.addText(rows[i + 1]);
            pane.addRow(row.build());
        }
        return new PaneTemplate.Builder(pane.build()).setTitle(title).setHeaderAction(Action.APP_ICON).build();
    }
}
