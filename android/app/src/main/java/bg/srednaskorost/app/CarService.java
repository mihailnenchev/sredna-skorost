package bg.srednaskorost.app;

import android.content.Intent;

import androidx.annotation.NonNull;
import androidx.car.app.CarAppService;
import androidx.car.app.Screen;
import androidx.car.app.Session;
import androidx.car.app.validation.HostValidator;

/** Entry point for Android Auto: the car's head unit binds to this service and draws CarScreen. */
public class CarService extends CarAppService {
    @NonNull
    @Override
    public HostValidator createHostValidator() {
        // The app is installed from an APK, not from a store, so there is no fixed list of hosts to check against
        return HostValidator.ALLOW_ALL_HOSTS_VALIDATOR;
    }

    @NonNull
    @Override
    public Session onCreateSession() {
        return new Session() {
            @NonNull
            @Override
            public Screen onCreateScreen(@NonNull Intent intent) {
                return new CarScreen(getCarContext());
            }
        };
    }
}
