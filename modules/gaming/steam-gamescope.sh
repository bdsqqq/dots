#!/usr/bin/env bash
# run steam big picture nested in gamescope: niri sees one window, and gamescope
# stacks steam's overlay above the game, which niri cannot do for x11 clients.
# --steam enables that integration. no -steamos3: it makes steam act as the
# system perf manager (governor, tdp, profiles), which the legion services own.
# gamescope defaults to a 1280x720 surface, so size it to the panel's native
# mode; refresh is left to niri's current mode.
set -euo pipefail

size=()
if mode="$(niri msg --json focused-output 2>/dev/null \
  | jq -er '.modes[.current_mode] | "\(.width) \(.height)"')"; then
  read -r width height <<< "$mode"
  size=(-W "$width" -H "$height" -w "$width" -h "$height")
fi

exec gamescope \
  "${size[@]}" \
  --steam \
  -f \
  --adaptive-sync \
  --expose-wayland \
  -- steam -gamepadui "$@"
