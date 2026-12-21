#!/usr/bin/env bash
# grab the whole layout (every enabled output, half size) with grim until
# $dir/stop exists; frames are named by capture time in ms so encode.sh keeps
# real timing. usage (through as-user): record <dir>
set -uo pipefail
dir=$1
mkdir -p "$dir/frames"
while [ ! -e "$dir/stop" ]; do
  t=$(date +%s%3N)
  grim -s 0.5 -t jpeg -q 80 "$dir/frames/$t.jpg" 2>>"$dir/grim.log" || sleep 0.1
done
