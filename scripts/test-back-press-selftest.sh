#!/usr/bin/env bash
# Runs the back-press self-test on a workstation: the smoke boots its own
# emulator, its adb wrapper swallows the real KEYCODE_BACK for the first
# assertion pass, that pass must fail with the input-path message, and the real
# pass then decides the row. CI runs the same smoke with SMOKE_BACK_SELFTEST=1
# on the API 34 row, reusing that row's boot instead of starting a second
# emulator.
#
# The APK must already be built (npm run native:apk:debug). API_LEVEL,
# AVD_NAME and SMOKE_IMAGE_TAG are honored; the default image is the row's own.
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
  # Kept for a reader who wants to see the call log after a failure.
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
echo "--- calls the sabotaged pass made ---"
cat "$WORK/failure/back-selftest/state/calls.log" 2>/dev/null || true

problem=""
if [ "$status" -ne 0 ]; then
  problem="the smoke exited $status; the sabotaged pass is part of this check, so a red row is a failure rather than the expected red"
elif ! grep -qF 'the system back press never reached the app' "$LOG"; then
  problem="the smoke passed without ever reporting the input-path message"
fi

if [ -n "$problem" ]; then
  echo "::error::back-press self-test failed: $problem"
  exit 1
fi

echo
grep -m1 'the system back press never reached the app' "$LOG"
echo "PASS: the real KEYCODE_BACK was swallowed at the adb input path, that pass failed with the input-path message, and the real pass passed"
