#!/usr/bin/env bash
# Boots a headless emulator, then hands over to the WebView assertions.
#
# This replaces the third-party emulator action so the same commands can be run
# on a workstation: the job is only useful if it is debuggable, and an action
# that fails with "sh exited 2" hides what happened. Everything here is plain
# SDK tooling: install the image if missing, create an AVD, start the emulator
# with a software GPU, wait for the boot broadcast, then install, launch and
# assert (scripts/assert-android-shell.mjs).
#
# A hosted runner can lose the emulator mid-run: qemu disappears, and the
# assertion is left holding the last frame the compositor painted — which after
# a rotation is the theme's cream window background, not the app's page colour.
# The assertion reports that case with exit status 3 instead of a colour
# mismatch, and this script restarts the emulator and runs it again. Exit 13 is
# the other face of the same loss: Node exits with it when its event loop drains
# while a top-level await is still pending, which in this harness is the
# devtools socket of a WebView that went away. It is retried as a lost
# emulator, never reported as an app failure. Exit 4 is the platform removing
# the app from the screen while it was being sampled (a provider it depends on
# died under it, or the low-memory killer): the frame on screen was the
# launcher, so it cannot judge the app's paint. That repeats the assertion once
# on the same boot; a crash, an ANR or a colour mismatch is exit 1 and is never
# retried, so a real repaint regression cannot pass on a second attempt.
#
# Environment: ANDROID_SDK_ROOT or ANDROID_HOME must point at an SDK with
# cmdline-tools, platform-tools and build-tools. API_LEVEL and AVD_NAME are
# optional; FAILURE_DIR is where the logcat and a screenshot go on failure.
# SMOKE_ADB replaces the adb binary the assertion and this script call.
# SMOKE_ATTEMPTS bounds the boot+assert attempts on an emulator that dies.
# SMOKE_RETRY_SELF_TEST=1 arms the wrapper from
# scripts/lib/emulator-retry-selftest.sh, so the first assertion is removed
# from the screen and must be repeated successfully; CI runs it on the API 34
# row, on that row's own boot, and the row fails if the branch was not taken.
# SMOKE_BACK_SELFTEST=1 adds an assertion pass after the one that decides the
# row, whose adb wrapper swallows the real KEYCODE_BACK. That pass must fail with
# the input-path message; scripts/test-back-press-selftest.sh (npm run
# test:back-press-selftest) runs a workstation this way.
# SMOKE_IMAGE_TAG picks the system image variant. The default is the AOSP
# `default` image (no Play services), which is what the full-suite CI rows run;
# `google_apis` is still used where the newer Google WebView is the engine a
# real device would have (see the matrix in .github/workflows/test.yml).
#
# A boot is retried, not just an assertion: a lost guest, a guest that never
# reaches the boot broadcast, and the cold half of the boot — the emulator and
# system-image downloads and the AVD creation — each get a second attempt. A
# hosted runner whose cache missed pays a 1.2 GiB download before it can boot
# anything, and a dropped connection there failed the row with a manual re-run
# as the only remedy. Setup is all that repeats: the assertions run once per
# boot, and a failed check still ends the row.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/emulator-retry-selftest.sh
. "$HERE/lib/emulator-retry-selftest.sh"
# shellcheck source=lib/back-press-selftest.sh
. "$HERE/lib/back-press-selftest.sh"

SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
if [ -z "$SDK" ]; then
  echo "::error::ANDROID_SDK_ROOT or ANDROID_HOME must point at an Android SDK"
  exit 1
fi

API="${API_LEVEL:-34}"
AVD="${AVD_NAME:-sixfold-smoke}"
IMAGE_TAG="${SMOKE_IMAGE_TAG:-default}"
IMAGE="system-images;android-$API;$IMAGE_TAG;x86_64"
# SMOKE_ADB lets a self-test hand in a wrapper around adb (see
# scripts/test-emulator-retry.sh); CI leaves it unset.
ADB="${SMOKE_ADB:-$SDK/platform-tools/adb}"
EMULATOR="$SDK/emulator/emulator"
# SDK layouts differ: some put the tools in cmdline-tools/latest/bin, others in
# a versioned directory that is only on PATH. Accept either.
SDKMANAGER="$SDK/cmdline-tools/latest/bin/sdkmanager"
AVDMANAGER="$SDK/cmdline-tools/latest/bin/avdmanager"
[ -x "$SDKMANAGER" ] || SDKMANAGER="$(command -v sdkmanager || true)"
[ -x "$AVDMANAGER" ] || AVDMANAGER="$(command -v avdmanager || true)"
APK="android/app/build/outputs/apk/debug/app-debug.apk"
# The package the counts below belong to. The event buffer carries every
# component's relaunches — this boot's FallbackHome relaunches too — so a count
# that is not scoped to it reads a clean launch as a recreate.
APP_ID="io.github.moh23rd.sixfold"
OUT="${FAILURE_DIR:-emulator-failure}"
LOG="${OUT}/emulator.log"
ATTEMPTS="${SMOKE_ATTEMPTS:-3}"

mkdir -p "$OUT"
: > "$LOG"

note() { echo "[emulator] $*"; }
die() { FAILURE_REASON="$*"; echo "::error::$*"; exit 1; }

# A red row's exit status says how it failed, never which check did; the
# assertion's own `::error::` line names that. Why the note exists, and where
# it goes: docs/ANDROID.md, "CI verification".
FAILURE_LOG="$OUT/assertion.log"
FAILURE_NOTE="$OUT/failure-summary.md"
FAILURE_REASON=""
: > "$FAILURE_LOG"
rm -f "$FAILURE_NOTE"

failure_meaning() { # <status>
  case "$1" in
    1) echo 'a check failed on an emulator that was still answering' ;;
    3) echo 'the emulator stopped answering, so the row was never asserted' ;;
    4) echo 'the platform removed the app from the screen while it was sampled' ;;
    *) echo 'an exit status this harness does not classify' ;;
  esac
}

report_failure() { # <status>
  local code="${1:-1}" reason
  [ "$code" -eq 0 ] && return 0
  reason="${FAILURE_REASON:-}"
  if [ -z "$reason" ] && [ -s "$FAILURE_LOG" ]; then
    reason=$(grep -a -m1 '^::error::' "$FAILURE_LOG" | sed 's/^::error:://' || true)
  fi
  [ -n "$reason" ] || reason='no reason was recorded'
  # One line: a note is read on a run page, not scrolled through.
  reason=$(printf '%s' "$reason" | tr '\n' ' ' | cut -c1-600)
  {
    echo "## Android emulator API $API smoke"
    echo
    echo "- **Failed with exit $code:** $(failure_meaning "$code")"
    echo "- **Attempt:** ${attempt:-0} of $ATTEMPTS"
    echo "- **Reason:** $reason"
    echo
    echo "Logcat, the failed screen and the devtools listings are in the \`emulator-failure-api-$API\` artifact."
  } > "$FAILURE_NOTE"
}
# The precondition checks below run before cleanup() exists, so they need the
# record too. `trap cleanup EXIT` replaces this one later, and cleanup calls
# report_failure itself, so only one write ever happens.
trap 'report_failure $?' EXIT
# Every adb call is bounded. `adb shell` against a device that is up but not
# answering blocks forever, which turns a slow boot into a job that says
# nothing for twenty minutes. Polls ignore failures: an unready device is the
# expected answer while it boots.
adb_run() { timeout 20 "$ADB" "$@" || true; }

# Counts one launch's evidence inside the log buffer: from the app's first start
# request after this attempt's marker to the next one. The recreate question is
# about that first launch — it is the one that can race the installer — while a
# full-pass row starts the app again for each shortcut step and each font scale.
# A boot-wide count read three bridge starts for three launches and called a
# clean run a recreate, which is how the API 36 row reported three creates, no
# destroys and then failed while assembling a warning about it.
#
# The marker is what makes "this attempt" true even when `logcat -c` is refused
# (the API 26 image refuses it): a second assertion on the same boot would
# otherwise count the first one's launch. A buffer with no marker is counted
# from its start, so a missing marker can only widen the window, never silence
# the count.
MARK_TAG="SIXFOLD_LAUNCH"
first_launch_counts() { # <logfile> <extended regex>
  local marked
  marked=$(grep -c "$MARK_TAG" "$1" || true)
  awk -v pkg="$APP_ID" -v pat="$2" -v unmarked="$(( marked > 0 ? 0 : 1 ))" '
    BEGIN { armed = unmarked }
    index($0, "SIXFOLD_LAUNCH") { armed = 1; next }
    armed && /START u0/ && index($0, pkg) && ++launches == 2 { exit }
    armed && launches == 1 && $0 ~ pat { count++ }
    END { print count + 0 }' "$1"
}

[ -x "$ADB" ] || die "platform-tools are missing from $SDK"
[ -x "$SDKMANAGER" ] || die "sdkmanager is missing (install cmdline-tools)"
[ -x "$AVDMANAGER" ] || die "avdmanager is missing (install cmdline-tools)"
# The assertion installs whatever APK is on disk. A row that installs a build
# from before the change under test decides the wrong code, which is how a
# missing log line here once looked like a working app, so build first and then
# refuse to install anything this build did not write.
if [ "${SMOKE_PREBUILT_APK:-0}" = 1 ]; then
  # CI already built and signed the APK in the Android job and downloaded that
  # artifact. Rebuilding here would need the signing secrets and a JDK the
  # emulator job does not carry, so install the artifact the Android job proved.
  [ -f "$APK" ] || die "SMOKE_PREBUILT_APK is set but $APK is missing; download the Android job's artifact"
  note "using the debug APK built by the Android job"
else
command -v npm >/dev/null 2>&1 || die "npm is missing; this row builds the debug APK before it installs it"
note "building the debug APK from the current sources"
# Remove the last package first. Gradle skips a task whose input snapshot it has
# already seen, and an edit that only touches a comment compiles to the same
# bytes, so the packaging task legitimately leaves the previous APK in place —
# older than the source that was edited, and refused by the comparison below
# even though the installed code is exactly the code under test. Deleting it
# makes whatever ends up on disk this build's own output, so that comparison
# only fires when a source moved *while* the build was running, which is the
# staleness it can still judge.
rm -f "$APK"
build_log=$(mktemp)
if ! npm run --silent native:apk:debug >"$build_log" 2>&1; then
  tail -n 20 "$build_log"
  rm -f "$build_log"
  die "the debug APK build failed (npm run native:apk:debug); this row will not install an older build"
fi
rm -f "$build_log"
[ -f "$APK" ] || die "the build produced no $APK"
# Sources only: `native/www` and the app's assets are regenerated copies, so their
# mtimes move on every build and would flag a fresh APK as stale.
stale=$(find js index.html licenses.html sw.js android/app/src/main/java android/app/src/main/AndroidManifest.xml \
  android/variables.gradle android/app/build.gradle capacitor.config.json package.json \
  -type f -newer "$APK" -print -quit 2>/dev/null)
[ -z "$stale" ] || die "$APK is older than $stale, which changed while the row was building it; this row will not install a build that missed an edit"
note "the debug APK is this build's output, and no source moved while it ran"
fi

# The self-test answers the assertion's own adb calls, so it owns SMOKE_ADB.
# Prepare it before the boot: the wrapper has to be in place for the first
# pixel sample of the first assertion.
RETRY_WORK=""
if [ "${SMOKE_RETRY_SELF_TEST:-0}" = 1 ]; then
  [ -z "${SMOKE_ADB:-}" ] \
    || die "SMOKE_RETRY_SELF_TEST writes its own adb wrapper; do not also set SMOKE_ADB"
  RETRY_WORK="$OUT/retry-selftest"
  retry_selftest_prepare "$RETRY_WORK" "$SDK/platform-tools/adb"
  ADB="${SMOKE_ADB:?}"
fi

# The back-press self-test owns a wrapper of its own, and it may not stack on the
# retry wrapper: the sabotaged pass would arm the fake removal at its first pixel
# sample and exit 4 long before the legal page, so the retry's repeat would never
# reach the step under test. Each wrapper therefore answers for one pass and
# passes everything else through to the real adb. BACK_ADB is handed to that pass
# alone; SMOKE_ADB is never exported for the row itself.
BACK_WORK=""
BACK_ADB=""
if [ "${SMOKE_BACK_SELFTEST:-0}" = 1 ]; then
  BACK_WORK="$OUT/back-selftest"
  back_selftest_prepare "$BACK_WORK" "$SDK/platform-tools/adb"
  BACK_ADB="$BACK_WORK/adb"
fi

# The guest and the assertions together want roughly 3 GiB. A host that is
# already tight boots, then loses the first frame to Android's 5 s
# input-dispatch timeout, which reads exactly like an app ANR. Warn before the
# boot so a starved workstation is not mistaken for a product failure.
available_mib=$(awk '/^MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null || true)
if [ -n "$available_mib" ] && [ "$available_mib" -gt 0 ] && [ "$available_mib" -lt 3000 ]; then
  note "warning: only ${available_mib} MiB RAM is available; the emulator can ANR on its first frame"
fi

# The cold half of a boot is the download. A row whose cache missed fetches the
# emulator and a 1.2 GiB system image here, so this is where a hosted runner's
# network flakes, and a failure used to end the row before it had booted
# anything. Repeat it once: these installs say nothing about the app, and the
# boot below still decides the row.
boot_download() { # <what> <command> [args...]
  local what=$1
  shift
  local tries=2
  while :; do
    if "$@"; then return 0; fi
    tries=$((tries - 1))
    [ "$tries" -gt 0 ] || return 1
    note "$what failed; repeating it once"
    sleep 5
  done
}

download_emulator() { "$SDKMANAGER" "emulator" >/dev/null; }
download_image() { "$SDKMANAGER" "$IMAGE" >/dev/null; }

if [ ! -x "$EMULATOR" ]; then
  note "installing the emulator"
  boot_download "the emulator install" download_emulator || die "could not install the emulator"
fi
if [ ! -d "$SDK/system-images/android-$API/$IMAGE_TAG/x86_64" ]; then
  note "installing $IMAGE"
  yes | "$SDKMANAGER" --licenses >/dev/null 2>&1 || true
  boot_download "$IMAGE" download_image || die "could not install $IMAGE"
fi

# avdmanager (cmdline-tools) writes to ANDROID_USER_HOME/avd, but the emulator
# only searches ANDROID_AVD_HOME, ANDROID_SDK_HOME/avd and $HOME/.android/avd.
# When the host sets only the former, the emulator starts and immediately
# reports "Unknown AVD name". Pin both sides to the same directory.
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
mkdir -p "$ANDROID_AVD_HOME"
if [ ! -d "$ANDROID_AVD_HOME/$AVD.avd" ]; then
  note "creating the $AVD virtual device"
  create_avd() { echo no | "$AVDMANAGER" create avd -n "$AVD" -k "$IMAGE" --force >/dev/null; }
  boot_download "the $AVD virtual device creation" create_avd \
    || die "could not create the $AVD virtual device"
fi
[ -f "$ANDROID_AVD_HOME/$AVD.ini" ] \
  || die "the $AVD virtual device is not in $ANDROID_AVD_HOME, where the emulator looks"

# The AVD remembers the image it was created from. A workstation that already
# has a smoke AVD for another tag would otherwise keep booting the old image
# while the log claims the new one; a hosted runner starts without an AVD, so
# this only catches a stale local one.
AVD_IMAGE=$(sed -n 's/^image\.sysdir\.1=//p' "$ANDROID_AVD_HOME/$AVD.avd/config.ini" 2>/dev/null || true)
if [ -n "$AVD_IMAGE" ] && [[ "$AVD_IMAGE" != *"/$IMAGE_TAG/"* ]]; then
  die "the $AVD virtual device boots $AVD_IMAGE, not $IMAGE_TAG; remove it or choose another AVD_NAME"
fi

# avdmanager's generic profile writes hw.mainKeys=yes, and Android 14 reads that
# as a phone with hardware keys and draws no navigation bar at all — the bottom
# strip the assertions sample is then page content, which can never match the
# surface (#fcfbf8 card over #f6f1e8 page). The API 36 image ignores the flag,
# so only the older rows exposed it. Every row is asserted against an on-screen
# bar, so ask for one explicitly.
AVD_CONFIG="$ANDROID_AVD_HOME/$AVD.avd/config.ini"
if [ -f "$AVD_CONFIG" ] && grep -q '^hw\.mainKeys *= *yes' "$AVD_CONFIG"; then
  note "asking the $AVD virtual device for an on-screen navigation bar"
  sed -i 's/^hw\.mainKeys *=.*/hw.mainKeys = no/' "$AVD_CONFIG"
fi

EMULATOR_PID=""

stop_emulator() {
  if [ -n "$EMULATOR_PID" ]; then
    kill "$EMULATOR_PID" 2>/dev/null || true
    wait "$EMULATOR_PID" 2>/dev/null || true
    EMULATOR_PID=""
  fi
  # A dead emulator leaves its transport in adb. Drop the server so the next
  # boot is seen as a new device rather than a stale offline one.
  timeout 20 "$ADB" kill-server >/dev/null 2>&1 || true
}

cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    note "capturing the emulator's logcat, screen and device state"
    # The whole ring, not a tail. A failing palette check reports itself tens of
    # seconds after the tap that caused it, and this emulator writes about 300
    # lines a second: a 400-line tail covered barely one second, so the run #163
    # artifact could not show what the app did before the failure.
    timeout 120 "$ADB" logcat -d > "$OUT/logcat.txt" 2>&1 || true
    # The main buffer says what the app did; the activity manager's own event
    # buffer says what the platform did to it. A recreate is an
    # am_relaunch_activity, and the configuration_changed event before it carries
    # the configuration that caused it — the cause the app's log cannot name.
    timeout 120 "$ADB" logcat -b events -d > "$OUT/logcat-events.txt" 2>&1 || true
    timeout 120 "$ADB" exec-out screencap -p > "$OUT/screen.png" 2>/dev/null || true
    # A cold start on this image can be torn down and recreated under the
    # launch. When it is, the first instance's page keeps answering devtools
    # while its bridge thread is gone, so the paint hand-off can never arrive.
    # The logcat is in the artifact, but the reader should not have to count
    # bridge starts by eye: write the recreate evidence as its own file.
    if [ -s "$OUT/logcat.txt" ]; then
      created=$(first_launch_counts "$OUT/logcat.txt" 'Starting BridgeActivity')
      destroyed=$(first_launch_counts "$OUT/logcat.txt" 'App destroyed')
      dropped=$(grep -c 'on a dead thread' "$OUT/logcat.txt" || true)
      relaunched=0
      if [ -s "$OUT/logcat-events.txt" ]; then
        relaunched=$(grep -E 'am_relaunch_resume_activity|am_relaunch_activity' "$OUT/logcat-events.txt" \
          | grep -cF "$APP_ID" || true)
      fi
      {
        echo "the app activity was created ${created} time(s) in this launch"
        echo "the log records ${destroyed} activity destroy(s) and ${dropped} plugin call(s) dropped on a dead bridge thread"
        echo "the activity manager recorded ${relaunched} relaunch(es) of a running activity"
        if [ "$created" -gt 1 ] || [ "$relaunched" -gt 0 ]; then
          echo "the launch was recreated: the platform replaced the activity after it started,"
          echo "so the first instance's page can be a leftover that never reaches the native bridge"
        else
          echo "the launch was not recreated in this boot"
        fi
        echo
        echo '--- bridge starts, activity lifecycle and the configuration the platform applied ---'
        grep -E 'Starting BridgeActivity|App destroyed|App resumed|App paused|ResourcesManager: Invalidated|Choreographer|Config changes=|Relaunching' \
          "$OUT/logcat.txt" | tail -n 120 || true
        echo
        echo '--- whoever asked for the recreate (AppCompat and ActivityThread at raised verbosity) ---'
        grep -aE 'Schedule relaunch|Relaunching activity|recreate|Recreate|applyDayNight|updateForNightMode|Config changes|Configuration changed' \
          "$OUT/logcat.txt" | tail -n 60 || true
        if [ -s "$OUT/logcat-events.txt" ]; then
          echo
          echo '--- activity manager events: what the platform did to the activity ---'
          echo 'configuration_changed carries the changed-bits mask; the ActivityManager line'
          echo "with 'Config changes=' above names the same change in the app's own log."
          grep -E 'am_relaunch_resume_activity|am_relaunch_activity|am_create_activity|am_destroy_activity|configuration_changed|am_on_resume_called|am_proc_start|am_kill|am_anr' \
            "$OUT/logcat-events.txt" | tail -n 120 || true
        fi
      } > "$OUT/activity-recreate.txt"
    fi
    # A lost device is the failure this artifact has to explain: record what
    # adb still sees, whether the emulator process survived, and what the
    # kernel said about it. Without these, "device offline" is a guess.
    timeout 20 "$ADB" devices -l > "$OUT/adb-devices.txt" 2>&1 || true
    timeout 20 "$ADB" get-state > "$OUT/adb-state.txt" 2>&1 || true
    if [ -n "$EMULATOR_PID" ] && kill -0 "$EMULATOR_PID" 2>/dev/null; then
      echo "alive" > "$OUT/emulator-alive.txt"
      ps -o pid,stat,etime,pcpu,rss,args -p "$EMULATOR_PID" > "$OUT/emulator-process.txt" 2>&1 || true
    else
      echo "gone" > "$OUT/emulator-alive.txt"
    fi
    { dmesg --ctime 2>/dev/null || sudo -n dmesg --ctime 2>/dev/null; } | tail -n 200 > "$OUT/dmesg.txt" || true
  fi
  report_failure "$status"
  stop_emulator
  exit "$status"
}
trap cleanup EXIT

# Boot one emulator and wait until Android reports the boot broadcast. Returns
# non-zero when the emulator exits on the way up; the caller decides whether to
# spend another attempt on it.
boot_emulator() {
  note "starting the emulator (API $API, attempt $attempt/$ATTEMPTS)"
  echo "=== attempt $attempt ===" >> "$LOG"
  # Every attempt starts with no removal on record, so verification judges the
  # attempt that decides the row instead of a boot that was lost mid-retry.
  if [ -n "$RETRY_WORK" ]; then retry_selftest_reset "$RETRY_WORK"; fi
  if [ -n "$BACK_WORK" ]; then back_selftest_reset "$BACK_WORK"; fi
  # EMULATOR_GPU exists because the renderer is host-dependent: emulator 37's
  # SwiftShader GLES path segfaults in its RenderThread when `screencap` reads
  # the composited window, while ANGLE over SwiftShader Vulkan survives the same
  # read. Default to the renderer the assertion's pixel checks are known to
  # survive; a workstation can override it to compare.
  "$EMULATOR" -avd "$AVD" \
    -no-window -no-audio -no-boot-anim -no-snapshot \
    -gpu "${EMULATOR_GPU:-swangle}" -accel on \
    -camera-back none -camera-front none \
    >> "$LOG" 2>&1 &
  EMULATOR_PID=$!

  # `adb wait-for-device` has no timeout: if the emulator dies on the way up the
  # wait never returns and the job burns its whole timeout saying nothing.
  local appeared=""
  local i
  for i in $(seq 1 90); do
    if ! kill -0 "$EMULATOR_PID" 2>/dev/null; then
      echo "::error::the emulator exited before it reached adb"
      tail -n 40 "$LOG" || true
      EMULATOR_PID=""
      return 1
    fi
    if adb_run devices | grep -qE "^emulator-[0-9]+[[:space:]]+device$"; then
      appeared=1
      break
    fi
    [ $((i % 15)) -eq 0 ] && note "waiting for the emulator to appear in adb ($((i * 2))s)"
    sleep 2
  done
  if [ -z "$appeared" ]; then
    echo "::error::the emulator never appeared in adb"
    tail -n 40 "$LOG" || true
    return 1
  fi

  local booted=""
  for i in $(seq 1 150); do
    booted=$(adb_run shell getprop sys.boot_completed | tr -d '\r')
    [ "$booted" = "1" ] && break
    if ! kill -0 "$EMULATOR_PID" 2>/dev/null; then
      echo "::error::the emulator exited before it booted"
      tail -n 40 "$LOG" || true
      EMULATOR_PID=""
      return 1
    fi
    [ $((i % 15)) -eq 0 ] && note "waiting for the boot to finish ($((i * 2))s)"
    sleep 2
  done
  if [ "$booted" != "1" ]; then
    echo "::error::the emulator did not finish booting"
    tail -n 40 "$LOG" || true
    return 1
  fi
  note "the emulator is booted"
}

attempt=0
status=1
while [ "$attempt" -lt "$ATTEMPTS" ]; do
  attempt=$((attempt + 1))
  booted=""
  if boot_emulator; then
    booted=1
    # Animations change frame timing; the assertion polls the page, not the
    # clock, but a still screen also keeps the logcat readable on failure.
    for setting in window_animation_scale transition_animation_scale animator_duration_scale; do
      adb_run shell settings put global "$setting" 0 >/dev/null 2>&1
    done
    # A startup ANR draws a system dialog over the hub and dims the window
    # behind it, so a pixel check sees the dialog's scrim instead of the app.
    # The assertion still proves the app came up and painted; it does not need
    # the platform's debug dialog on top.
    adb_run shell settings put global hide_error_dialogs 1 >/dev/null 2>&1
    # The AOSP system images ship a WebView built with PartitionAlloc's
    # unretained-dangling-pointer check set to abort. That check is a build-time
    # diagnostic: the Play Store engine never aborts on it, and the app cannot
    # reach the pointer it names. It killed the browser process on the Arabic
    # reload of the API 36 row (Chromium 133), which then looked exactly like
    # "the app never came back on en". Turn it off for this guest only, through
    # the WebView command line the engine reads at process start because this
    # APK is debuggable; the Google APIs rows keep the production engine and are
    # left alone.
    if [ "$IMAGE_TAG" = "default" ]; then
      adb_run shell "printf '%s\\n' --disable-features=PartitionAllocUnretainedDanglingPtr > /data/local/tmp/webview-command-line; chmod 644 /data/local/tmp/webview-command-line" >/dev/null 2>&1 || true
    fi
    # A screen that dims or sleeps between the install and the first sample
    # makes every pixel check read a black window.
    adb_run shell svc power stayon true >/dev/null 2>&1
    export PATH="$SDK/platform-tools:$PATH"
    # A recreate is logged by whoever asked for it, and those callers are silent
    # at the default level: AppCompat's applyDayNight says at DEBUG why it
    # recreated, ActivityThread only says it scheduled a relaunch at VERBOSE,
    # and the platform's own configuration pass (the "Config changes=" line) is
    # a VERBOSE log on the Configuration tag in these userdebug images. Raise
    # them before the app process starts so the next recreate names its caller.
    # The ring grows with them: a verbose launch writes more than the default
    # 256 KiB buffer holds, and the first create would scroll out of the log the
    # warning reads.
    adb_run logcat -G 16M
    for prop in ActivityThread:VERBOSE AppCompatDelegate:DEBUG Configuration:VERBOSE SplashScreen:VERBOSE; do
      adb_run shell setprop "log.tag.${prop%%:*}" "${prop#*:}"
    done
    # Count what this launch does, not what an earlier attempt left in the ring:
    # the recreate this row is watching for is a second activity create inside
    # one launch, and a cleared buffer also keeps an earlier attempt's crash out
    # of the death report the assertion reads.
    adb_run logcat -c
    # Where this attempt's counts start. The ring is per boot, and `-c` is best
    # effort on these images, so a marker in the buffer makes "the first launch"
    # mean this attempt's launch instead of whatever the ring still holds.
    adb_run shell log -t "$MARK_TAG" "the launch under test begins"
    status=0
    : > "$FAILURE_LOG"
    SMOKE_BACK_SELFTEST=0 SMOKE_FAILURE_DIR="$OUT" node scripts/assert-android-shell.mjs 2>&1 | tee -a "$FAILURE_LOG" || status=$?
    # The platform can remove a foreground app when a provider it connects to
    # dies (the API 34 image did this with the GMS fonts provider) or under
    # memory pressure. The assertion reports that as status 4 because the pixels
    # it sampled belonged to the launcher. Repeat the assertion on this boot:
    # it installs, launches and exercises every check again, so a stale surface
    # or an app crash still fails, and only a platform removal can pass here.
    if [ "$status" -eq 4 ]; then
      note "the platform removed the app mid-check (status 4); repeating the assertion on this boot"
      # The self-test's verification reads this marker as the proof that the
      # branch under test ran, rather than inferring it from the install count.
      if [ -n "$RETRY_WORK" ]; then : > "$RETRY_WORK/state/retry-taken"; fi
      # The repeat decides the row: a passing second run must leave status at 0,
      # and a second removal or a real failure must still fail the row.
      adb_run logcat -c
      adb_run shell log -t "$MARK_TAG" "the launch under test begins"
      status=0
      : > "$FAILURE_LOG"
      SMOKE_BACK_SELFTEST=0 SMOKE_FAILURE_DIR="$OUT" node scripts/assert-android-shell.mjs 2>&1 | tee -a "$FAILURE_LOG" || status=$?
    fi
    # The back-press self-test runs last, after the pass that decides the row, and
    # only on a row that passed. Its pass has the press withheld, so it cannot add
    # a way for the row's own run to fail, and the pass that judges the row stays
    # the boot's usual one instead of the third on an emulator that has been
    # driving the app for minutes (a dropped key at the legal page is the flake
    # this job has always had). A green sabotaged pass is the loosening, so it
    # fails the row; a red from any other check is reported as a self-test
    # failure, because it proves nothing about the back press.
    if [ -n "$BACK_WORK" ] && [ "$status" -eq 0 ]; then
      back_try=0
      while :; do
        back_try=$((back_try + 1))
        back_selftest_reset "$BACK_WORK"
        : > "$FAILURE_LOG"
        back_status=0
        SMOKE_BACK_SELFTEST=1 SMOKE_ADB="$BACK_ADB" SMOKE_FAILURE_DIR="$OUT" \
          node scripts/assert-android-shell.mjs 2>&1 | tee -a "$FAILURE_LOG" || back_status=$?
        # A platform removal is the host's, not the proof's: repeat the
        # sabotaged pass once, then report the removal the way every other check
        # does instead of calling the self-test red.
        if [ "$back_status" -eq 4 ] && [ "$back_try" -lt 2 ]; then
          note "the platform removed the app during the back-press self-test (status 4); repeating the sabotaged pass"
          continue
        fi
        break
      done
      if [ "$back_status" -eq 4 ]; then exit 4; fi
      back_selftest_require_red "$BACK_WORK" "$back_status" "$FAILURE_LOG" || exit 1
      note "the system back press was swallowed and the sabotaged pass failed with the input-path message"
    fi
    # Exit 13 is Node's own "the event loop drained with a top-level await
    # pending". The assertion bounds every wait and reports an app failure as
    # exit 1 with a named reason, so 13 means a promise that can never settle:
    # the WebView devtools socket of a renderer (or emulator) that went away.
    # That is the same host loss as exit 3, so it has to reboot and retry
    # instead of failing a row that never reached an assertion.
    if [ "$status" -eq 13 ]; then
      note "the assertion lost its WebView socket (status 13); treating the emulator as gone"
      status=3
    fi
    # The assertion treats a live page's failure as the app's, but a WebView
    # that stops answering because qemu went away looks the same from Node.
    # Ask the device itself; a gone emulator is the retryable case.
    if [ "$status" -ne 0 ] && [ "$status" -ne 3 ]; then
      if ! kill -0 "$EMULATOR_PID" 2>/dev/null \
        || [ "$(timeout 20 "$ADB" get-state 2>/dev/null)" != "device" ]; then
        note "the emulator is gone after a failure (status $status); treating it as lost"
        status=3
      fi
    fi
  else
    status=1
    FAILURE_REASON='the emulator did not finish booting, so no check ran'
  fi

  if [ "$status" -eq 0 ]; then
    # A green row says the paint proof passed, not what the platform did to the
    # activity on the way there. Report the counts from this launch so a run that
    # was recreated is visible even when the attach recovered, which is the only
    # way to tell two green runs apart.
    #
    # Nothing here may decide the row: the paint proof already did. Every read is
    # guarded, because `set -euo pipefail` turns a `grep` that finds nothing into
    # an exit. The API 36 row passed every assertion, then found no `App
    # destroyed` line to quote, and left the script at status 1 before the
    # warning it was assembling was ever printed — a red row with no annotation
    # and no failed check.
    launch_log=$(mktemp)
    adb_run logcat -d > "$launch_log" 2>/dev/null || true
    creates=$(first_launch_counts "$launch_log" 'Starting BridgeActivity')
    destroys=$(first_launch_counts "$launch_log" 'App destroyed')
    starts=$(grep -c 'START u0' "$launch_log" || true)
    # A relaunch of the resumed activity is am_relaunch_resume_activity; plain
    # am_relaunch_activity is the not-resumed case. Counting only the second
    # name reported 0 relaunches for a launch the platform had just relaunched,
    # and counting both without the package picks up the boot's FallbackHome.
    relaunches=$(adb_run logcat -b events -d 2>/dev/null \
      | grep -E 'am_relaunch_resume_activity|am_relaunch_activity' \
      | grep -cF "$APP_ID" || true)
    note "the launch: ${creates} activity create(s), ${destroys} destroy(s), ${starts} start request(s) this boot, ${relaunches} relaunch(es)"
    # The attach can recover from a recreate, which would otherwise leave a green
    # row that looks clean. A warning is the signal that the launch itself was
    # not: it shows on the check run, so the recreate is reported on every row
    # that had one instead of only in a job log nobody reads.
    if [ "${relaunches:-0}" -gt 0 ] || [ "${creates:-0}" -gt 1 ]; then
      # The warning has to name the cause, not just the symptom. The second
      # create's neighbourhood carries the configuration the platform applied in
      # front of it; the start requests show whether anything outside this
      # harness asked for the activity at all. Whoever called recreate() logs
      # just before the destroy, not between it and the replacement, so the
      # window reaches back over the first instance's teardown.
      second=$(grep -n 'Starting BridgeActivity' "$launch_log" | sed -n '2p' | cut -d: -f1 || true)
      nearest="no configuration line in front of it"
      if [ -n "$second" ]; then
        nearest_line=$(head -n "$second" "$launch_log" | grep -E 'Config changes=' | tail -n 1 || true)
        if [ -n "$nearest_line" ]; then
          nearest="${nearest_line#*Config changes=}"
          nearest="Config changes=${nearest:0:180}"
        fi
      fi
      # Nothing in the counts says who asked for the restart, and the lines
      # between the destroy and the second create do: AppCompat, the splash
      # install or the platform names itself there.
      between="nothing logged between them"
      if [ -n "$second" ]; then
        first_destroy=$(grep -n 'App destroyed' "$launch_log" | head -n 1 | cut -d: -f1 || true)
        if [ -n "$first_destroy" ] && [ "$first_destroy" -lt "$second" ]; then
          from=$((first_destroy - 12))
          [ "$from" -lt 1 ] && from=1
          between=$(sed -n "${from},${second}p" "$launch_log" \
            | sed -E 's/^[0-9-]+ [0-9:.]+[ ]+[0-9]+[ ]+[0-9]+[ ]+[A-Z] //' \
            | cut -c1-160 | tail -n 14 | tr '\n' '|' || true)
        fi
      fi
      [ -n "$between" ] || between="nothing logged between them"
      # The caller itself, wherever it landed in the launch: the raised tags are
      # the only lines that can name a recreate that no start request explains.
      caller=$(grep -aE 'Schedule relaunch|Relaunching activity|recreate|Recreate|applyDayNight|updateForNightMode|Config changes|Configuration changed' "$launch_log" \
        | sed -E 's/^[0-9-]+ [0-9:.]+[ ]+[0-9]+[ ]+[0-9]+[ ]+[A-Z] //' \
        | cut -c1-160 | head -n 4 | tr '\n' '|' || true)
      [ -n "$caller" ] || caller="no recreate caller in the log"
      start_list=$(grep 'START u0' "$launch_log" \
        | sed -E 's/^([0-9-]+ [0-9:.]+)[ ]+[0-9]+[ ]+[0-9]+[ ]+[A-Z] /\1 /' \
        | cut -c1-150 | head -n 4 | tr '\n' '|' || true)
      [ -n "$start_list" ] || start_list="none"
      echo "::warning title=Android launch recreated::this launch created the activity ${creates} time(s), destroyed it ${destroys} time(s) and made ${starts} start request(s) (${relaunches} relaunch(es)); nearest before the second create: ${nearest}; around the destroy: ${between}; recreate caller: ${caller}; start requests: ${start_list}"
    fi
    rm -f "$launch_log"
    # The retry self-test is a property of this whole attempt: the removal was
    # armed, the assertion classified it as exit 4, and the repeat passed. A
    # green row that skipped the branch is the failure this catches.
    if [ -n "$BACK_WORK" ]; then
      : > "$FAILURE_LOG"
      if ! back_selftest_verify "$BACK_WORK" 2>&1 | tee -a "$FAILURE_LOG"; then
        exit 1
      fi
      back_selftest_report "$BACK_WORK"
    fi
    if [ -n "$RETRY_WORK" ]; then
      : > "$FAILURE_LOG"
      if ! retry_selftest_verify "$RETRY_WORK" 0 2>&1 | tee -a "$FAILURE_LOG"; then
        exit 1
      fi
      retry_selftest_report "$RETRY_WORK"
    fi
    note "the emulator smoke passed on attempt $attempt"
    exit 0
  fi

  # Exit 3 is the assertion saying the emulator stopped answering (and exit 13
  # has already been mapped onto it above); a boot that never completed is the
  # same class of loss. Both are worth another boot. A colour mismatch (exit 1)
  # on a live emulator is a real failure and is not retried, so a regression
  # cannot be hidden by a second attempt.
  if { [ -z "$booted" ] || [ "$status" -eq 3 ]; } && [ "$attempt" -lt "$ATTEMPTS" ]; then
    note "attempt $attempt lost the emulator (status $status); restarting it"
    stop_emulator
    sleep 2
    continue
  fi

  # A colour mismatch on a live emulator is the app's, not the emulator's:
  # report it now instead of spending another boot on it.
  exit "$status"
done

exit "$status"
