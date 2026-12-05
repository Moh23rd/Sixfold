#!/usr/bin/env bash
# Shared by scripts/android-emulator-smoke.sh (CI runs it on the API 34 row's
# own boot) and scripts/test-back-press-selftest.sh (a workstation, on an
# emulator the smoke boots for it). It proves the legal page's back-press proof
# can fail, using the input path that has actually dropped presses here: adb
# accepts the KEYCODE_BACK and nothing reaches the app.
#
# The wrapper answers for the sabotaged pass only. The smoke hands it to that
# one assertion process through SMOKE_ADB and never exports it, so the pass that
# decides the row talks to the real adb and a green row cannot come from a press
# the wrapper withheld.

# back_selftest_prepare <work-dir> <real-adb>
#   Writes <work-dir>/adb. The caller passes it to the sabotaged pass only.
back_selftest_prepare() {
  local work=$1
  local real=$2
  mkdir -p "$work/state"
  export BACK_SELFTEST_STATE="$work/state"
  export BACK_SELFTEST_REAL_ADB="$real"

  cat > "$work/adb" <<'WRAPPER'
#!/usr/bin/env bash
# The real adb, except for the system back key: that command succeeds and sends
# nothing, which is exactly how a dropped press reads to the app.
set -u
state="${BACK_SELFTEST_STATE:?}"
real="${BACK_SELFTEST_REAL_ADB:?}"
args="$*"
log="$state/calls.log"
record() { printf '%s %s\n' "$1" "$(date +%s%3N)" >> "$log"; }

if [ "$args" = "shell input keyevent KEYCODE_BACK" ]; then
  record swallowed-back-key
  : > "$state/swallowed"
  exit 0
fi

if [[ "$args" == install\ * ]]; then
  record install-start
  "$real" "$@"
  status=$?
  record install-done
  exit "$status"
fi

exec "$real" "$@"
WRAPPER
  chmod +x "$work/adb"
  : > "$work/state/calls.log"
}

# back_selftest_reset <work-dir>
#   Forgets a previous attempt's records, so verification judges the boot that
#   actually decided the row.
back_selftest_reset() {
  local state=$1/state
  rm -f "$state/swallowed" "$state/red"
  : > "$state/calls.log"
}

# back_selftest_require_red <work-dir> <status> <failure-log>
#   Non-zero with a CI annotation unless the sabotaged pass failed for the one
#   reason the self-test is about: the press never reached the app. A pass that
#   is green here is the loosening this exists to catch, and a red from another
#   check would prove nothing about this one.
back_selftest_require_red() {
  local state=$1/state
  local code=$2
  local log=$3
  local problem=""

  if [ "$code" -eq 0 ]; then
    problem="the row passed with KEYCODE_BACK swallowed, so the check would accept a return no delivered press asked for"
  elif [ "$code" -ne 1 ]; then
    problem="the sabotaged pass exited $code, not 1, so its red did not come from the back-press check"
  elif ! grep -qF 'the system back press never reached the app' "$log"; then
    problem="the sabotaged pass failed without the input-path message; another check decided it"
  elif [ ! -f "$state/swallowed" ]; then
    problem="the adb wrapper was never asked for KEYCODE_BACK, so the press was not withheld"
  fi

  if [ -n "$problem" ]; then
    printf '::error::back-press self-test failed: %s\n' "$problem"
    return 1
  fi
  : > "$state/red"
}

# back_selftest_verify <work-dir>
#   Non-zero with a CI annotation when the attempt that decided the row did not
#   run the sabotaged pass and see it rejected.
back_selftest_verify() {
  local state=$1/state
  local problem=""

  [ -f "$state/swallowed" ] || problem="the wrapper never swallowed KEYCODE_BACK"
  [ -f "$state/red" ] \
    || problem="${problem:+$problem; }the sabotaged pass never went red with the input-path message"

  if [ -n "$problem" ]; then
    printf '::error::back-press self-test failed: %s\n' "$problem"
    return 1
  fi
}

# back_selftest_report <work-dir>
#   Says what the branch proved, and on CI posts it as a notice: a green row's
#   log is not what a reader sees on the run page.
back_selftest_report() {
  printf 'the adb wrapper accepted KEYCODE_BACK without sending it; that pass failed with the input-path message and the real pass decided the row\n'
  if [ "${GITHUB_ACTIONS:-}" = true ]; then
    printf '::notice title=Back-press self-test::the real KEYCODE_BACK was withheld at the adb input path, the sabotaged pass went red with the input-path message, and the real pass heard the press and passed\n'
  fi
}
