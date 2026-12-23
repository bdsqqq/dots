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
  # record-output only: "<pid> <sound|silent> <encoder>", what it really got.
  recorder_info="$state_dir/recording.info"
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
    ${pkgs.coreutils}/bin/rm -f "$recorder_pid_file" "$recorder_file" "$recorder_info"
  }

  # the default sink's name, once its monitor is known to deliver: with audio
  # on, wf-recorder drops every video frame until the first sound buffer, so a
  # sink that never delivers would record nothing at all. "Audio/Sink" exactly:
  # wf-recorder captures any other class as a source, which could be a mic.
  sounding_sink() {
    info="$(${pkgs.coreutils}/bin/timeout 2 ${pkgs.wireplumber}/bin/wpctl inspect @DEFAULT_AUDIO_SINK@ 2>/dev/null)" || return 1
    ${pkgs.gnugrep}/bin/grep -q 'media\.class = "Audio/Sink"' <<<"$info" || return 1
    sink="$(${pkgs.gnused}/bin/sed -n 's/.*node\.name = "\(.*\)"$/\1/p' <<<"$info" | ${pkgs.coreutils}/bin/head -n 1)"
    [ -n "$sink" ] || return 1
    heard="$( (${pkgs.coreutils}/bin/timeout 2 ${pkgs.pipewire}/bin/pw-cat --record --raw \
      -P '{ stream.capture.sink=true }' --target "$sink" - 2>/dev/null || true) \
      | ${pkgs.coreutils}/bin/head -c 1024 | ${pkgs.coreutils}/bin/wc -c)"
    [ "$heard" -eq 1024 ] || return 1
    ${pkgs.coreutils}/bin/printf '%s' "$sink"
  }

  # wf-recorder turns a rotated output upright with software filters, which do
  # nothing to frames on the GPU: the same turns, as VAAPI's.
  vaapi_filter() {
    transform="$(${niri}/bin/niri msg --json outputs 2>/dev/null \
      | ${pkgs.jq}/bin/jq -r --arg o "$1" '.[$o].logical.transform // "Normal"')" || transform=Normal
    turn=""
    case "$transform" in
      90) turn=clock ;;
      180) turn=reversal ;;
      270) turn=cclock ;;
      Flipped) turn=hflip ;;
      Flipped90) turn=cclock_flip ;;
      Flipped180) turn=vflip ;;
      Flipped270) turn=clock_flip ;;
    esac
    ${pkgs.coreutils}/bin/printf 'scale_vaapi=format=nv12:out_range=full%s' "''${turn:+,transpose_vaapi=dir=$turn}"
  }

  # wf-recorder sleeps until the output changes, signals included: on a still
  # screen it neither writes a first frame nor stops. a transition between two
  # equal pictures is a change nobody sees; niri starts it at its next redraw,
  # which a capture (thrown away) asks for.
  nudge_screen() {
    ${niri}/bin/niri msg action do-screen-transition --delay-ms 0 >/dev/null 2>&1 || true
    ${pkgs.coreutils}/bin/timeout 2 ${pkgs.grim}/bin/grim -t ppm - >/dev/null 2>&1 || true
  }

  # start_recorder <encoder> <wf-recorder args…>: true once a first frame has
  # opened the file and the recorder has outlived the next half second; a wrong
  # output, a refused capture or a refused encoder exits before that.
  start_recorder() {
    encoder="$1"
    shift
    # detached from the caller's pipes and from the lock.
    ${pkgs.wf-recorder}/bin/wf-recorder "$@" </dev/null >"$log" 2>&1 9>&- &
    recorder_pid=$!
    # pid last: whoever sees the pid file can already read the others.
    ${pkgs.coreutils}/bin/printf '%s' "$file" > "$recorder_file"
    ${pkgs.coreutils}/bin/printf '%s %s %s' "$recorder_pid" "$sound" "$encoder" > "$recorder_info"
    ${pkgs.coreutils}/bin/printf '%s' "$recorder_pid" > "$recorder_pid_file"
    outlived=0
    for tick in $(${pkgs.coreutils}/bin/seq 30); do
      ${pkgs.coreutils}/bin/sleep 0.1
      kill -0 "$recorder_pid" 2>/dev/null || break
      if [ -e "$file" ]; then
        outlived=$((outlived + 1))
        [ "$outlived" -lt 5 ] || return 0
      elif [ $((tick % 5)) -eq 3 ]; then
        nudge_screen
      fi
    done
    # gone, or never got a frame: nothing in the file is worth keeping.
    kill -KILL "$recorder_pid" 2>/dev/null || true
    clear_recording
    ${pkgs.coreutils}/bin/rm -f "$file"
    return 1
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
    # --sound adds what the default sink plays, never a microphone; without a
    # working sink the video is recorded anyway, silent.
    record-output)
      output="''${2:-}"
      want="''${3:-}"
      if [ -z "$output" ] || { [ -n "$want" ] && [ "$want" != "--sound" ]; }; then
        echo "usage: cleanshot-niri record-output <name> [--sound]" >&2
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
      args=(-o "$output" -f "$file")
      sound=silent
      if [ "$want" = "--sound" ] && sink="$(sounding_sink)"; then
        sound=sound
        args+=(--audio="$sink" --audio-backend=pipewire)
      fi
      # the GPU's encoder first: at 1920x1200 and 60 fps on lgo-z2e it takes 3%
      # of a core, x264 150%, which a game would feel.
      gpu=/dev/dri/renderD128
      if ! { [ -e "$gpu" ] && start_recorder vaapi "''${args[@]}" -c h264_vaapi -d "$gpu" -F "$(vaapi_filter "$output")"; } \
        && ! start_recorder x264 "''${args[@]}"; then
        echo "cleanshot-niri: the recorder exited at start" >&2
        ${pkgs.coreutils}/bin/tail -n 5 "$log" >&2
        exit 1
      fi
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
      stopped() {
        ${pkgs.coreutils}/bin/timeout "$1" ${pkgs.coreutils}/bin/tail --pid="$recorder_pid" -s 0.1 -f /dev/null
      }
      if ! stopped 0.5 && ! { nudge_screen; stopped 10; }; then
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
      echo "usage: cleanshot-niri {window|area|repeat-area|record|record-output <name> [--sound]|record-stop}" >&2
      exit 64
      ;;
  esac
'').overrideAttrs { passthru = { inherit screenshotDir; }; }
