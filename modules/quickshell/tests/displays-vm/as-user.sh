#!/usr/bin/env bash
# run a command as the session user with the session's wayland/niri env.
# usage (as root): as-user <cmd…>
set -euo pipefail
run=/run/user/$(id -u tester)
env=(HOME=/home/tester XDG_RUNTIME_DIR="$run")
sock=$(ls "$run"/niri.wayland-*.sock 2>/dev/null | head -1 || true)
[ -n "$sock" ] && env+=(NIRI_SOCKET="$sock")
wl=$(cd "$run" 2>/dev/null && ls wayland-[0-9] 2>/dev/null | head -1 || true)
[ -n "$wl" ] && env+=(WAYLAND_DISPLAY="$wl")
exec runuser -u tester -- env "${env[@]}" "$@"
