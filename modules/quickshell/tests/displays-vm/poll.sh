#!/usr/bin/env bash
# every 100 ms, one JSON line: { t: ms, on: [enabled outputs], all: [connected] }
# until $1/stop-poll exists. the test reads it for invariants across
# transitions (e.g. the panel never goes off before an external is on).
# usage (through as-user): poll <dir>
set -uo pipefail
dir=$1
while [ ! -e "$dir/stop-poll" ]; do
  t=$(date +%s%3N)
  niri msg --json outputs 2>/dev/null \
    | jq -c --argjson t "$t" '{t: $t, all: (keys), on: [to_entries[] | select(.value.logical != null) | .key]}' >> "$dir/poll.jsonl" \
    || true
  sleep 0.1
done
