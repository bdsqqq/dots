#!/bin/sh
# wake-touch.sh
# tap-to-wake for the built-in panel: DisplaysProvider.qml runs this only
# while the built-in is off. it grabs the built-in's touchscreen (EVIOCGRAB,
# `evtest --grab`), so touches on the dark panel reach neither niri (which
# would map them onto the first output, the TV) nor lisgd. it prints
# evtest's event lines. the provider turns the panel on at the first
# `down` and lets go of the device once that finger lifts.
#
# the device is picked like modules/niri/home.nix `lisgd-niri`: the largest
# touchscreen (a handheld controller's small touchpad can pose as one).
#
# exit 3: no touchscreen. needs read access to /dev/input (the input group).
set -eu

best=""
best_area=-1
for dev in /dev/input/event*; do
  [ -e "$dev" ] || continue
  props=$(udevadm info --query=property --name="$dev" 2>/dev/null || true)
  printf '%s\n' "$props" | grep -q '^ID_INPUT_TOUCHSCREEN=1$' || continue
  w=$(printf '%s\n' "$props" | sed -n 's/^ID_INPUT_WIDTH_MM=//p')
  h=$(printf '%s\n' "$props" | sed -n 's/^ID_INPUT_HEIGHT_MM=//p')
  area=$(( ${w:-0} * ${h:-0} ))
  if [ "$area" -gt "$best_area" ]; then
    best="$dev"
    best_area="$area"
  fi
done
[ -n "$best" ] || exit 3

# one process, exec'd: stopping it (SIGTERM) releases the grab, nothing is
# left holding it. line-buffered so the first touch lands at once; the
# provider reads evtest's "(BTN_TOUCH), value 1|0" lines.
exec stdbuf -oL evtest --grab "$best"
