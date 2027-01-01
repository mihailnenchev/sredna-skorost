#!/usr/bin/env bash
# Инсталира APK в емулатора, подава GPS точки към входа на вградена отсечка и събира екранни снимки и логове в out/.
set -u
APK=android/app/build/outputs/apk/release/app-release.apk
PKG=bg.srednaskorost.app
mkdir -p out
fail=0

sleep 60   # a fresh emulator restarts Google services in its first minute, which kills apps that use WebView
adb install -r "$APK" > out/install.txt 2>&1 || fail=1
cat out/install.txt
for p in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION POST_NOTIFICATIONS; do adb shell pm grant $PKG android.permission.$p; done
adb shell appops set $PKG SYSTEM_ALERT_WINDOW allow || true
adb logcat -c
adb shell am start -W -n $PKG/.MainActivity --ez overlay true > out/start.txt 2>&1
sleep 10
PID0=$(adb shell pidof $PKG)
adb exec-out screencap -p > out/1-start.png

# Каране с 33 м/с (около 119 км/ч) по посока 116° през входа на "АМ Европа: Илиянци → Чепинци" (42.765374, 23.296963)
drive() {  # от метър $1 до метър $2 спрямо входа
  for m in $(seq "$1" 33 "$2"); do
    read -r lat lon <<< "$(awk -v m="$m" 'BEGIN{pi=atan2(0,-1);b=116*pi/180;lat0=42.765374;lon0=23.296963;k=cos(lat0*pi/180)*111320;printf "%.6f %.6f", lat0+m*cos(b)/111320, lon0+m*sin(b)/k}')"
    adb emu geo fix "$lon" "$lat" 550 12 64 > /dev/null   # дължина, ширина, височина, спътници, скорост във възли
    sleep 1
  done
}
drive -1500 400
adb exec-out screencap -p > out/2-in-section.png

# Минаване на заден план: измерването трябва да продължи и известието да се обновява
adb shell input keyevent KEYCODE_HOME
sleep 2
drive 433 1500
adb exec-out screencap -p > out/3-background.png
adb shell dumpsys window windows | grep -E "Window\{[^}]* $PKG\}" > out/overlay.txt || true
adb shell dumpsys notification --noredact > out/notifications-full.txt 2>&1
grep -A25 "pkg=$PKG" out/notifications-full.txt | grep -E 'android.title|android.text|tickerText' > out/notification.txt || true
cat out/notification.txt

adb shell am start -W -n $PKG/.MainActivity > /dev/null 2>&1
sleep 3
adb exec-out screencap -p > out/4-back-in-app.png

adb logcat -d > out/logcat-full.txt 2>&1
grep -E "AndroidRuntime|FATAL|$PKG|chromium.*(Uncaught|ERROR)|Console" out/logcat-full.txt | tail -200 > out/logcat.txt
rm -f out/logcat-full.txt out/notifications-full.txt
[ "$(adb shell pidof $PKG)" = "$PID0" ] || { echo "process was restarted during the test (was $PID0)" | tee -a out/result.txt; fail=1; }
[ -s out/overlay.txt ] || { echo "floating window was not shown in the background" | tee -a out/result.txt; fail=1; }
adb shell pidof $PKG > out/pid.txt || { echo "process is not running" | tee -a out/result.txt; fail=1; }
grep -q "FATAL EXCEPTION" out/logcat.txt && { echo "crash found in logcat" | tee -a out/result.txt; fail=1; }
grep -q "средна" out/notification.txt || { echo "notification does not show a section average" | tee -a out/result.txt; fail=1; }
[ $fail = 0 ] && echo "ok" | tee -a out/result.txt
exit $fail
