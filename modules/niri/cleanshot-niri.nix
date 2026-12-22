# screenshots and screen recording for niri: the keybinds (./home.nix) and the
# shell's record control (../quickshell/package.nix) run this same script.
# `niri` must be the compositor's own build, so `niri msg` matches it.
{
  pkgs,
  niri,
  screenshotDir ? "/home/bdsqqq/commonplace/01_files/_utilities/screenshots",
}:

(pkgs.writeShellScriptBin "cleanshot-niri" ''
  set -euo pipefail

  screenshot_dir="${screenshotDir}"
  state_dir="$HOME/.local/state/cleanshot-niri"
  geom_file="$state_dir/last-area"
  recorder_pid_file="$state_dir/recording.pid"
  recorder_file="$state_dir/recording.path"
  mkdir -p "$screenshot_dir" "$state_dir"

  sanitize() {
    ${pkgs.coreutils}/bin/printf '%s' "$1" \
      | ${pkgs.gnused}/bin/sed 's/[\/\\:*?"<>|]//g; s/[[:space:]]\+/ /g; s/^ //; s/ $//; s/^$/Screen/' \
      | ${pkgs.coreutils}/bin/cut -c 1-120
  }

  focused_label() {
    if window_json="$(${niri}/bin/niri msg --json focused-window 2>/dev/null)"; then
      app="$(${pkgs.jq}/bin/jq -r '.app_id // "Screen"' <<<"$window_json")"
      title="$(${pkgs.jq}/bin/jq -r '.title // ""' <<<"$window_json")"
      app="$(sanitize "$app")"
      title="$(sanitize "$title")"
      if [ -n "$title" ] && [ "$title" != "Screen" ]; then
        ${pkgs.coreutils}/bin/printf '%s_%s' "$app" "$title"
      else
        ${pkgs.coreutils}/bin/printf '%s' "$app"
      fi
    else
      ${pkgs.coreutils}/bin/printf 'Screen'
    fi
  }

  output_path() {
    ext="$1"
    label="$(focused_label)"
    stamp="$(${pkgs.coreutils}/bin/date '+%Y-%m-%dT%H-%M-%S')"
    path="$screenshot_dir/$stamp $label -- source__screenshot.$ext"
    if [ ! -e "$path" ]; then
      ${pkgs.coreutils}/bin/printf '%s' "$path"
      return
    fi
    i=1
    while [ -e "''${path%.$ext}_$i.$ext" ]; do i=$((i + 1)); done
    ${pkgs.coreutils}/bin/printf '%s' "''${path%.$ext}_$i.$ext"
  }

  # record-output / record-stop only. the pid file outlives a reboot, so a live
  # pid isn't enough: it has to be a wf-recorder (nix's wrapper hides the name
  # behind a dot) before anything signals it.
  recording_pid() {
    pid="$(${pkgs.coreutils}/bin/cat "$recorder_pid_file" 2>/dev/null)" || return 1
    [ -n "$pid" ] || return 1
    case "$(${pkgs.coreutils}/bin/cat "/proc/$pid/comm" 2>/dev/null)" in
      wf-recorder*|.wf-recorder*) ${pkgs.coreutils}/bin/printf '%s' "$pid" ;;
      *) return 1 ;;
    esac
  }

  clear_recording() {
    ${pkgs.coreutils}/bin/rm -f "$recorder_pid_file" "$recorder_file"
  }

  # one start or stop at a time: a second start would orphan the first encoder.
  lock_recording() {
    exec 9> "$state_dir/recording.lock"
    ${pkgs.util-linux}/bin/flock -w 15 9 || {
      echo "cleanshot-niri: another start or stop is still running" >&2
      exit 1
    }
  }

  notify_capture() {
    file="$1"
    action="$(${pkgs.libnotify}/bin/notify-send \
      --app-name="CleanShot niri" \
      --icon="$file" \
      --action=copy="Copy" \
      --action=edit="Annotate" \
      --action=delete="Delete" \
      --action=open="Open Folder" \
      "Screenshot captured" "$(${pkgs.coreutils}/bin/basename "$file")" || true)"

    case "$action" in
      copy) ${pkgs.wl-clipboard}/bin/wl-copy < "$file" ;;
      edit)
        tmp="$state_dir/annotated.png"
        ${pkgs.satty}/bin/satty --filename "$file" --fullscreen --output-filename "$tmp" --copy-command "${pkgs.wl-clipboard}/bin/wl-copy" --actions-on-enter save-to-clipboard --actions-on-escape exit
        if [ -s "$tmp" ]; then
          ${pkgs.coreutils}/bin/mv "$tmp" "$file"
          ${pkgs.wl-clipboard}/bin/wl-copy < "$file"
        fi
        ;;
      delete) ${pkgs.coreutils}/bin/rm -f "$file" ;;
      open) ${pkgs.xdg-utils}/bin/xdg-open "$screenshot_dir" >/dev/null 2>&1 & ;;
    esac
  }

  notify_recording() {
    file="$1"
    action="$(${pkgs.libnotify}/bin/notify-send \
      --app-name="CleanShot niri" \
      --icon="$file" \
      --action=copy="Copy" \
      --action=save="Save" \
      --action=delete="Delete" \
      "Recording saved" "$(${pkgs.coreutils}/bin/basename "$file")" || true)"

    case "$action" in
      copy) ${pkgs.wl-clipboard}/bin/wl-copy --type video/mp4 < "$file" ;;
      save) ${pkgs.xdg-utils}/bin/xdg-open "$screenshot_dir" >/dev/null 2>&1 & ;;
      delete) ${pkgs.coreutils}/bin/rm -f "$file" ;;
    esac
  }

  capture_area() {
    geom="$1"
    file="$(output_path png)"
    ${pkgs.grim}/bin/grim -g "$geom" "$file"
    ${pkgs.wl-clipboard}/bin/wl-copy < "$file"
    notify_capture "$file"
  }

  case "''${1:-}" in
    area)
      geom="$(${pkgs.slurp}/bin/slurp)"
      [ -n "$geom" ]
      ${pkgs.coreutils}/bin/printf '%s' "$geom" > "$geom_file"
      capture_area "$geom"
      ;;
    repeat-area)
      [ -s "$geom_file" ] || geom="$(${pkgs.slurp}/bin/slurp)"
      geom="''${geom:-$(${pkgs.coreutils}/bin/cat "$geom_file")}"
      ${pkgs.coreutils}/bin/printf '%s' "$geom" > "$geom_file"
      capture_area "$geom"
      ;;
    window)
      before="$(${pkgs.coreutils}/bin/date +%s)"
      ${niri}/bin/niri msg action screenshot-window show-pointer=true
      file="$(${pkgs.findutils}/bin/find "$screenshot_dir" -maxdepth 1 -type f -newermt "@$before" -name '*source__screenshot*' -printf '%T@ %p\n' | ${pkgs.coreutils}/bin/sort -nr | ${pkgs.coreutils}/bin/head -n1 | ${pkgs.coreutils}/bin/cut -d' ' -f2-)"
      [ -n "$file" ] && notify_capture "$file"
      ;;
    record)
      if [ -s "$recorder_pid_file" ] && ${pkgs.procps}/bin/kill -0 "$(${pkgs.coreutils}/bin/cat "$recorder_pid_file")" 2>/dev/null; then
        recorder_pid="$(${pkgs.coreutils}/bin/cat "$recorder_pid_file")"
        file="$(${pkgs.coreutils}/bin/cat "$recorder_file")"
        ${pkgs.procps}/bin/pkill -INT -P "$recorder_pid" 2>/dev/null || ${pkgs.procps}/bin/kill -INT "$recorder_pid"
        wait "$recorder_pid" 2>/dev/null || true
        ${pkgs.coreutils}/bin/rm -f "$recorder_pid_file" "$recorder_file"
        [ -s "$file" ] && notify_recording "$file"
        exit 0
      fi
      geom="$(${pkgs.slurp}/bin/slurp)"
      [ -n "$geom" ]
      ${pkgs.coreutils}/bin/printf '%s' "$geom" > "$geom_file"
      file="$(output_path mp4)"
      ${pkgs.wf-recorder}/bin/wf-recorder -g "$geom" -f "$file" &
      ${pkgs.coreutils}/bin/printf '%s' "$!" > "$recorder_pid_file"
      ${pkgs.coreutils}/bin/printf '%s' "$file" > "$recorder_file"
      ${pkgs.libnotify}/bin/notify-send --app-name="CleanShot niri" "Recording started" "Press Super+Shift+5 again to stop."
      ;;
    # absolute state for the shell (modules/quickshell): no toggle, no slurp and
    # no notification (its actions would block the caller). both print the path.
    record-output)
      output="''${2:-}"
      if [ -z "$output" ]; then
        echo "usage: cleanshot-niri record-output <name>" >&2
        exit 64
      fi
      lock_recording
      if recording_pid >/dev/null; then
        ${pkgs.coreutils}/bin/cat "$recorder_file"
        exit 0
      fi
      clear_recording
      file="$(output_path mp4)"
      log="$state_dir/recording.log"
      # detached from the caller's pipes and from the lock.
      ${pkgs.wf-recorder}/bin/wf-recorder -o "$output" -f "$file" </dev/null >"$log" 2>&1 9>&- &
      recorder_pid=$!
      # path first: whoever sees the pid file can already read the path.
      ${pkgs.coreutils}/bin/printf '%s' "$file" > "$recorder_file"
      ${pkgs.coreutils}/bin/printf '%s' "$recorder_pid" > "$recorder_pid_file"
      # a wrong output name or a refused capture exits within this second.
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        ${pkgs.coreutils}/bin/sleep 0.1
        if ! kill -0 "$recorder_pid" 2>/dev/null; then
          clear_recording
          echo "cleanshot-niri: the recorder exited at start" >&2
          ${pkgs.coreutils}/bin/tail -n 5 "$log" >&2
          exit 1
        fi
      done
      ${pkgs.coreutils}/bin/printf '%s\n' "$file"
      ;;
    record-stop)
      lock_recording
      if ! recorder_pid="$(recording_pid)"; then
        clear_recording
        exit 0
      fi
      file="$(${pkgs.coreutils}/bin/cat "$recorder_file")"
      kill -INT "$recorder_pid" 2>/dev/null || true
      # not our child, so `wait` can't: the mp4 is only playable once the
      # encoder has written its index and exited.
      if ! ${pkgs.coreutils}/bin/timeout 10 ${pkgs.coreutils}/bin/tail --pid="$recorder_pid" -s 0.1 -f /dev/null; then
        echo "cleanshot-niri: the recorder ($recorder_pid) did not stop" >&2
        exit 1
      fi
      clear_recording
      if [ ! -s "$file" ]; then
        echo "cleanshot-niri: nothing was recorded to $file" >&2
        exit 1
      fi
      ${pkgs.coreutils}/bin/printf '%s\n' "$file"
      ;;
    *)
      echo "usage: cleanshot-niri {window|area|repeat-area|record|record-output <name>|record-stop}" >&2
      exit 64
      ;;
  esac
'').overrideAttrs { passthru = { inherit screenshotDir; }; }
