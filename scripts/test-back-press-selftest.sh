#!/usr/bin/env bash
# Proves the legal page's back-press proof can fail. The smoke boots its own
# emulator with SMOKE_BACK_SELFTEST=1, so that step sends a key that is not a
# back press through the same adb input path. The row must then exit 1 with the
# input-path message ("the system back press never reached the app"); a green
# row means the check would pass without the press ever arriving, which is the
# loosening this self-test exists to catch. Any other failure is reported as a
# self-test failure too, so a lost emulator cannot stand in for the expected red.
#
# The APK must already be built (npm run native:apk:debug). API_LEVEL,
# AVD_NAME and SMOKE_IMAGE_TAG are honored; the default is the API 34 row.
set -euo pipefail

SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
if [ -z "$SDK" ]; then
  echo "::error::ANDROID_SDK_ROOT or ANDROID_HOME must point at an Android SDK"
  exit 1
fi
API="${API_LEVEL:-34}"
AVD="${AVD_NAME:-sixfold-smoke-$API}"
APK="android/app/build/outputs/apk/debug/app-debug.apk"
[ -f "$APK" ] || { echo "::error::$APK has not been built (run npm run native:apk:debug)"; exit 1; }

REAL_ADB="$SDK/platform-tools/adb"
[ -x "$REAL_ADB" ] || { echo "::error::platform-tools are missing from $SDK"; exit 1; }
# The smoke calls adb without a serial, so a second device would answer some of
# its calls and read as a mystery failure instead of a self-test result.
if "$REAL_ADB" devices | grep -qE "^(emulator|usb|[0-9])[^[:space:]]*[[:space:]]+device$"; then
  echo "::error::a device is already attached; this self-test boots its own emulator"
  "$REAL_ADB" devices
  exit 1
fi

if [ -n "${SMOKE_TEST_DIR:-}" ]; then
  # Kept for a reader who wants the log and the failure artefacts afterwards.
  WORK="$SMOKE_TEST_DIR"
  mkdir -p "$WORK"
else
  WORK=$(mktemp -d)
  trap 'rm -rf "$WORK"' EXIT
fi

LOG="$WORK/smoke.log"
status=0
API_LEVEL="$API" AVD_NAME="$AVD" FAILURE_DIR="$WORK/failure" SMOKE_ATTEMPTS=1 \
  SMOKE_LAUNCH_ONLY=0 SMOKE_BACK_SELFTEST=1 \
  bash scripts/android-emulator-smoke.sh > "$LOG" 2>&1 || status=$?

echo "--- smoke output (last 40 lines) ---"
tail -n 40 "$LOG"

problem=""
if [ "$status" -eq 0 ]; then
  problem="the smoke passed with no back press delivered; the step accepted a return no press asked for"
elif [ "$status" -ne 1 ]; then
  problem="the smoke exited $status, not 1, so the red did not come from the back-press check"
elif ! grep -qF 'the system back press never reached the app' "$LOG"; then
  problem="the smoke failed with exit 1 but not with the input-path message; another check decided the row"
elif ! grep -qF 'back-press self-test' "$LOG"; then
  problem="the smoke failed at the back press without the self-test's own record"
fi

if [ -n "$problem" ]; then
  echo "::error::back-press self-test failed: $problem"
  exit 1
fi

echo
grep -m1 'the system back press never reached the app' "$LOG"
echo "PASS: the row went red with the input-path message when the back press was withheld, so the proof cannot pass without a delivered press"
