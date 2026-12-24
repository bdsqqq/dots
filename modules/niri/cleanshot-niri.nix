# screenshots and screen recording for niri: the keybinds (./home.nix) and the
# shell's record control (../quickshell/package.nix) run this same script.
# `niri` must be the compositor's own build, so `niri msg` matches it.
#
# a recording is one transient systemd user unit, screen-recording.service: the
# keybind and the shell both start and stop that. the unit is the lock (systemd
# refuses a second one), the identity (no pid is ever stored, so none can be
# stale) and the state, and it runs outside whatever asked for it, so a shell
# restart doesn't end it. inside runs `record-run`, which owns the encoder:
# starts it, tells systemd once video is in the file, and checks the file after.
{
  pkgs,
  niri,
  screenshotDir ? "/home/bdsqqq/commonplace/01_files/_utilities/screenshots",
}:

let
  # upstream sleeps until the output changes, signals included: on a still
  # screen it neither starts nor stops. the patch takes the first and the last
  # picture without waiting for a change, says on WF_RECORDER_READY_FD when
  # video is in the file, and ends when the compositor, the encoder or the disk
  # fails.
  wf-recorder = pkgs.wf-recorder.overrideAttrs (old: {
    patches = (old.patches or [ ]) ++ [ ./wf-recorder-still-screen.patch ];
  });
in
(pkgs.writeShellScriptBin "cleanshot-niri" ''
  set -euo pipefail

  screenshot_dir="${screenshotDir}"
  state_dir="$HOME/.local/state/cleanshot-niri"
  geom_file="$state_dir/last-area"

  sanitize() {
    ${pkgs.coreutils}/bin/printf '%s' "$1" \
      | ${pkgs.coreutils}/bin/tr '[:cntrl:]' ' ' \
      | ${pkgs.gnused}/bin/sed 's/[\/\\:*?"<>|]//g; s/[[:space:]]\+/ /g; s/^ //; s/ $//; s/^$/Screen/' \
      | ${pkgs.coreutils}/bin/cut -c 1-90 \
      | { ${pkgs.iconv}/bin/iconv -c -f UTF-8 -t UTF-8 || true; }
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
    # a file name holds 255 bytes: 55 go to the rest of this one and to "_$i".
    # a character cut in half goes too.
    label="$(${pkgs.coreutils}/bin/printf '%s' "$label" | ${pkgs.coreutils}/bin/head -c 200 \
      | { ${pkgs.iconv}/bin/iconv -c -f UTF-8 -t UTF-8 2>/dev/null || true; })"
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

  # ---- recording: what every caller uses

  unit=screen-recording.service
  run_dir="''${XDG_RUNTIME_DIR:-/run/user/$(${pkgs.coreutils}/bin/id -u)}/cleanshot-niri"
  # touched whenever the unit's state may have changed: the shell watches it
  # and asks `record-state`. it holds nothing, so it can't be wrong.
  changed="$run_dir/changed"
  # how the last recording ended: { id, path, outcome }.
  ended="$run_dir/ended.json"
  # which start a stop ended before it recorded.
  called_off="$run_dir/called-off"

  sc() { ${pkgs.systemd}/bin/systemctl --user "$@"; }
  jq() { ${pkgs.jq}/bin/jq "$@"; }
  tell_shell() { ${pkgs.coreutils}/bin/touch "$changed"; }

  # off | starting | on | stopping. from stop-post on, the encoder is gone and
  # its file was checked, so that is off: nothing announces the unit's own end.
  # `unknown` if systemd doesn't answer: that is never off.
  phase() {
    local now
    now="$(sc show "$unit" -p ActiveState -p SubState)" || { echo unknown; return 0; }
    case "$now" in
      *SubState=stop-post* | *SubState=final-*) echo off ;;
      *ActiveState=active*) echo on ;;
      *ActiveState=activating*) echo starting ;;
      *ActiveState=deactivating*) echo stopping ;;
      *) echo off ;;
    esac
  }
  # what record-run last said: { path, output, sound, encoder }, or {}.
  unit_info() {
    sc show "$unit" -P StatusText 2>/dev/null | jq -c 'objects' 2>/dev/null | ${pkgs.gnugrep}/bin/grep . || echo '{}'
  }

  # it plays: the index says there are frames, and the end of it decodes. an
  # mp4 cut short has no index at all.
  playable() {
    [ -s "$1" ] || return 1
    local frames
    frames="$(${pkgs.coreutils}/bin/timeout 20 ${pkgs.ffmpeg}/bin/ffprobe -v error -select_streams v:0 \
      -show_entries stream=nb_frames -of csv=p=0 -- "$1" 2>/dev/null | ${pkgs.coreutils}/bin/tr -dc 0-9)" || return 1
    [ "''${frames:-0}" -gt 0 ] || return 1
    ${pkgs.coreutils}/bin/timeout 30 ${pkgs.ffmpeg}/bin/ffmpeg -nostdin -v error -xerror -sseof -1 \
      -i "file:$1" -f null - </dev/null >/dev/null 2>&1
  }

  # start_unit <output> <area> <sound|silent>: back once it records.
  # fails if another recording exists: systemd takes one unit of a name.
  # 75: a stop called it off.
  start_unit() {
    local token="$BASHPID.$RANDOM.$RANDOM"
    if [ "$(sc show "$unit" -P ActiveState)" = deactivating ]; then
      sc stop "$unit" || true
    fi
    ${pkgs.coreutils}/bin/mkdir -p "$run_dir"
    # this caller's session, which the user manager may not have.
    pass=()
    for name in WAYLAND_DISPLAY NIRI_SOCKET DBUS_SESSION_BUS_ADDRESS PIPEWIRE_REMOTE PIPEWIRE_RUNTIME_DIR; do
      [ -z "''${!name:-}" ] || pass+=("--setenv=$name")
    done
    self="$(${pkgs.coreutils}/bin/readlink -f "$0")"
    # stopping writes the mp4's index, which may take its time on a slow disk.
    ${pkgs.systemd}/bin/systemd-run --user --quiet --collect --expand-environment=no \
      --unit="$unit" --description="Screen recording" --service-type=notify \
      --property=NotifyAccess=all --property=KillMode=mixed --property=KillSignal=SIGINT \
      --property=TimeoutStartSec=45 --property=TimeoutStopSec=90 \
      --property=PartOf=graphical-session.target --property=After=graphical-session.target \
      --property=ExecStopPost="$self record-ended" \
      "''${pass[@]}" -- "$self" record-run "$@" "$token" </dev/null && return 0
    [ "$(${pkgs.coreutils}/bin/cat "$called_off" 2>/dev/null)" != "$token" ] || return 75
    return 1
  }

  # prints the path; nothing if nothing was recording, or a start was called
  # off. 1: it didn't stop, or what it left doesn't play.
  stop_unit() {
    local was file
    was="$(phase)"
    [ "$was" != off ] || return 0
    file="$(unit_info | jq -r '.path // ""')"
    if ! sc stop "$unit"; then
      echo "cleanshot-niri: the recording did not stop" >&2
      return 1
    fi
    if [ "$was" = starting ] && [ ! -s "$file" ]; then return 0; fi
    if ! playable "$file"; then
      echo "cleanshot-niri: the recording doesn't play: $file" >&2
      return 1
    fi
    ${pkgs.coreutils}/bin/printf '%s\n' "$file"
  }

  # ---- recording: inside the unit

  # the default sink as "<id> <serial> <monitor ports>", from the graph itself. nothing unless
  # exactly one node has its name and that is an Audio/Sink: any other class
  # may be a microphone. nor for a number: WirePlumber reads it as a serial.
  default_sink() {
    ${pkgs.coreutils}/bin/timeout 2 ${pkgs.pipewire}/bin/pw-dump 2>/dev/null | jq -er '
      ([.[] | select(.type == "PipeWire:Interface:Metadata" and .props["metadata.name"] == "default")
        | .metadata[]? | select(.subject == 0 and .key == "default.audio.sink") | .value.name] | first) as $name
      | if ($name | type) != "string" or ($name | test("^[0-9]+$")) then empty else . end
      | . as $all
      | [.[] | select(.type == "PipeWire:Interface:Node" and .info.props["node.name"] == $name)]
      | if length == 1 and .[0].info.props["media.class"] == "Audio/Sink" then .[0] else empty end
      | .id as $id
      | ([$all[] | select(.type == "PipeWire:Interface:Port") | .info.props
          | select(."node.id" == $id and ."port.direction" == "out" and (."port.monitor" | tostring) == "true")] | length) as $ports
      | "\($id) \(.info.props["object.serial"]) \($ports)"'
  }

  # the encoder's own node, by the pid the kernel gives PipeWire; $sink's
  # monitor ports; and which goes to which ear.
  graph='
    def props: .info.props // {};
    def ports(n): [.[] | select(.type == "PipeWire:Interface:Port" and props["node.id"] == n)];
    ([.[] | select(.type == "PipeWire:Interface:Client" and (props["pipewire.sec.pid"] | tostring) == $pid) | .id]) as $clients
    | ([.[] | select(.type == "PipeWire:Interface:Node" and (props["client.id"] as $c | $clients | index($c)) != null)]) as $mine
    | ([.[] | select(.type == "PipeWire:Interface:Node" and .id == $sink and (props["object.serial"] | tostring) == $serial
        and props["media.class"] == "Audio/Sink")]) as $sinks
  '
  wanted_links() {
    ${pkgs.coreutils}/bin/timeout 2 ${pkgs.pipewire}/bin/pw-dump 2>/dev/null \
      | jq -er --arg pid "$1" --argjson sink "$2" --arg serial "$3" "$graph"'
      | if ($mine | length) != 1 or ($sinks | length) != 1 then empty else . end
      | ([ports($mine[0].id)[] | select(props["port.direction"] == "in")] | sort_by(props["port.id"])) as $in
      | ([ports($sink)[] | select(props["port.direction"] == "out" and (props["port.monitor"] | tostring) == "true")] | sort_by(props["port.id"])) as $out
      | if ($in | length) != 2 or ($out | length) == 0 then empty else . end
      # its two inputs carry no channel names: left, then right.
      | any($out[]; props["audio.channel"] == "FL") as $named
      | range($out | length) as $i | $out[$i].id as $from | ($out[$i] | props["audio.channel"] // "" | tostring) as $c
      | (if ($named | not) and ($out | length) > 1 then (if $i < 2 then $i else empty end)
        elif $c | test("^[FSRT].*L$") then 0
        elif $c | test("^[FSRT].*R$") then 1
        else (0, 1) end)
      | "\($from) \($in[.].id)"'
  }
  # every link into the encoder comes from that sink, and there is one.
  only_sink_heard() {
    ${pkgs.coreutils}/bin/timeout 2 ${pkgs.pipewire}/bin/pw-dump 2>/dev/null \
      | jq -e --arg pid "$1" --argjson sink "$2" --arg serial "$3" "$graph"'
      | ($mine | length) == 1 and ($sinks | length) == 1
        and ([.[] | select(.type == "PipeWire:Interface:Link" and .info["input-node-id"] == $mine[0].id) | .info["output-node-id"]]
          | length > 0 and all(. == $sink))' >/dev/null
  }

  # still running? waits up to $1 s for the encoder's next word. its end of
  # the pipe closes when it dies.
  word=
  hears_from() {
    local rc=0
    word=
    IFS= read -r -t "$1" -u "$ready" word || rc=$?
    [ "$rc" -ne 1 ]
  }

  kill_encoder() {
    [ -n "$encoder_pid" ] || return 0
    # forgotten first: once reaped, the trap could signal whoever has its pid.
    local pid="$encoder_pid"
    encoder_pid=
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    exec {ready}<&-
  }

  # one try. 0: video is in the file. 1: this encoder doesn't work. 2: the
  # sound doesn't.
  start_encoder() {
    local -a args=("''${what[@]}" -y -f "$file") sink=() env=()
    local from to links="" until=$((SECONDS + 3))
    if [ "$encoder" = vaapi ]; then
      # no B-frames: frames come only when the screen changes, and reordered
      # over seconds of stillness they give the file a length of nothing.
      args+=(-c h264_vaapi -b 0 -d "$gpu" -F "$(vaapi_filter "$output")")
    fi
    if [ "$sound" = sound ]; then
      read -ra sink < <(default_sink) || true
      [ "''${#sink[@]}" -eq 3 ] || return 2
      args+=(--audio --audio-backend=pipewire)
      # each input takes one link: while the sink's is there, PipeWire refuses
      # anybody else's. two ways around it are left, both for a program that
      # wires a microphone here on purpose: a surround sink, which needs several
      # links an ear, and a sink that went away mid-recording.
      [ "''${sink[2]}" -gt 2 ] || env+=("PIPEWIRE_PROPS={ node.exclusive = true }")
    fi
    # no autoconnect: WirePlumber never picks what this stream hears, at the
    # start or later. only the links made below exist, and those by id. until
    # they do no sound comes, and without sound no frame is kept.
    env+=(PIPEWIRE_AUTOCONNECT=false WF_RECORDER_READY_FD=8)
    exec {ready}< <(exec ${pkgs.coreutils}/bin/env "''${env[@]}" \
      ${wf-recorder}/bin/wf-recorder "''${args[@]}" </dev/null 8>&1 1>&2)
    encoder_pid=$!
    if [ "$sound" = sound ]; then
      # its stream comes up in a tenth of a second; a stuck PipeWire never says.
      while [ "$SECONDS" -lt "$until" ]; do
        hears_from 0.05 || { kill_encoder; return 1; }
        links="$(wanted_links "$encoder_pid" "''${sink[@]:0:2}")" && break
      done
      while read -r from to; do
        [ -n "$to" ] && ${pkgs.coreutils}/bin/timeout 2 ${pkgs.pipewire}/bin/pw-link "$from" "$to" 2>&1 || { kill_encoder; return 2; }
      done <<<"$links"
    fi
    hears_from 4 || { kill_encoder; return 1; }
    if [ "$word" != frame ]; then
      kill_encoder
      [ "$sound" = silent ] || return 2
      return 1
    fi
    if [ "$sound" = sound ] && ! only_sink_heard "$encoder_pid" "''${sink[@]:0:2}"; then
      kill_encoder
      return 2
    fi
    # nor is one that gives up right after its first packet any good.
    hears_from 0.4 || { kill_encoder; return 1; }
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

  say_status() {
    ${pkgs.systemd}/bin/systemd-notify "$@" --status="$(jq -nc --arg path "$file" --arg output "$output" \
      --arg sound "$sound" --arg encoder "$encoder" '$ARGS.named')"
  }

  # say_ended <saved|early|broken>. early: it plays, but nobody stopped it.
  say_ended() {
    jq -nc --arg id "''${INVOCATION_ID:-}" --arg path "$file" --arg outcome "$1" '$ARGS.named' > "$ended.$$" \
      && ${pkgs.coreutils}/bin/mv -f "$ended.$$" "$ended" || ${pkgs.coreutils}/bin/rm -f "$ended.$$" "$ended"
    case "$1" in
      early) say "Recording stopped early" "$(${pkgs.coreutils}/bin/basename "$file") was saved up to there" ;;
      broken) say "Recording stopped early" "$(${pkgs.coreutils}/bin/basename "$file") doesn't play" ;;
    esac
  }
  say() {
    ${pkgs.coreutils}/bin/timeout 5 ${pkgs.libnotify}/bin/notify-send --app-name="Screen Recording" -- "$1" "$2" || true
  }

  record_run() {
    output="$1"
    area="$2"
    sound="$3"
    token="$4"
    unset PIPEWIRE_NODE PIPEWIRE_PROPS
    gpu=/dev/dri/renderD128
    encoder=x264
    encoder_pid=
    file=
    stopping=
    started=
    # a stop during the start wins: whatever was being tried is dropped.
    on_stop() {
      stopping=1
      [ -z "$encoder_pid" ] || kill "-$([ -n "$started" ] && echo INT || echo KILL)" "$encoder_pid" 2>/dev/null || true
    }
    trap on_stop INT TERM

    if [ -n "$area" ]; then
      what=(-g "$area")
    else
      what=(-o "$output")
      # the GPU's encoder first: at 1920x1200 and 60 fps on lgo-z2e it takes 3%
      # of a core, x264 150%, which a game would feel.
      [ ! -e "$gpu" ] || encoder=vaapi
    fi
    first="$encoder"

    ${pkgs.coreutils}/bin/mkdir -p "$screenshot_dir"
    # the name is ours only if this creates the file.
    for i in 1 2 3 4 5; do
      file="$(output_path mp4)"
      (set -C; : > "$file") 2>/dev/null && break
      file=
    done
    [ -n "$file" ] || { echo "can't create a file in $screenshot_dir" >&2; exit 1; }

    give_up() {
      kill_encoder
      ${pkgs.coreutils}/bin/rm -f "$file"
      if [ -n "$stopping" ]; then
        echo "$token" > "$called_off" || true
        exit 0
      fi
      echo "$1" >&2
      exit 1
    }
    say_status || give_up "can't tell systemd"
    tell_shell || give_up "can't tell the shell"

    while :; do
      [ -z "$stopping" ] || give_up ""
      echo "trying $encoder, $sound"
      rc=0
      start_encoder || rc=$?
      [ "$rc" -ne 0 ] || break
      [ -z "$stopping" ] || give_up ""
      if [ "$rc" -eq 2 ]; then sound=silent
      elif [ "$encoder" = vaapi ]; then encoder=x264
      elif [ "$sound" = sound ]; then sound=silent; encoder="$first"
      else give_up "no encoder works"
      fi
    done
    # up to here a stop drops it all. once anybody was told it records, a stop
    # saves it, however soon.
    started=1
    [ -z "$stopping" ] || give_up ""
    # nothing may record that can't be seen and stopped.
    say_status --ready || give_up "can't tell systemd"
    tell_shell || give_up "can't tell the shell"
    # A stop can already be in progress even if the trap missed it during
    # startup. Check once after READY, before waiting indefinitely for the encoder.
    if [ "$(phase)" = stopping ]; then stopping=1; fi
    [ -z "$stopping" ] || kill -INT "$encoder_pid" 2>/dev/null || true

    # a trapped signal ends `wait` too, so until the encoder is really gone.
    while [ -e "/proc/$encoder_pid" ]; do wait "$encoder_pid" || true; done
    encoder_pid=
    if ! playable "$file"; then
      say_ended broken
      exit 1
    fi
    if [ -n "$stopping" ]; then say_ended saved; else say_ended early; fi
  }

  # ---- notifications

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
    area | repeat-area | window | record) ${pkgs.coreutils}/bin/mkdir -p "$screenshot_dir" "$state_dir" ;;
  esac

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
    # the keybind: stops whatever records, whoever started it; else an area,
    # without sound.
    record)
      if [ "$(phase)" != off ]; then
        if ! file="$(stop_unit)"; then
          ${pkgs.libnotify}/bin/notify-send --app-name="CleanShot niri" "Recording failed" "The file may not play."
          exit 1
        fi
        [ -z "$file" ] || notify_recording "$file"
        exit 0
      fi
      geom="$(${pkgs.slurp}/bin/slurp)"
      [ -n "$geom" ]
      # only repeat-area needs it.
      ${pkgs.coreutils}/bin/printf '%s' "$geom" > "$geom_file" || true
      rc=0
      start_unit "" "$geom" silent || rc=$?
      if [ "$rc" -ne 0 ]; then
        # a stop called it off, or another start won.
        [ "$rc" -ne 75 ] || exit 0
        case "$(phase)" in on | starting) exit 0 ;; esac
        ${pkgs.libnotify}/bin/notify-send --app-name="CleanShot niri" "Recording failed"
        exit 1
      fi
      ${pkgs.libnotify}/bin/notify-send --app-name="CleanShot niri" "Recording started" "Press Super+Shift+5 again to stop."
      ;;
    # absolute state for the shell (modules/quickshell): no toggle, no slurp
    # and no notification of its own; 75: called off by a stop. --sound adds what the default sink
    # plays, never a microphone; without a working sink it records silent.
    record-output)
      output="''${2:-}"
      want="''${3:-}"
      if [ -z "$output" ] || { [ -n "$want" ] && [ "$want" != "--sound" ]; }; then
        echo "usage: cleanshot-niri record-output <name> [--sound]" >&2
        exit 64
      fi
      case "$(phase)" in on | starting) exit 0 ;; esac
      rc=0
      start_unit "$output" "" "$([ "$want" = "--sound" ] && echo sound || echo silent)" || rc=$?
      if [ "$rc" -ne 0 ]; then
        [ "$rc" -ne 75 ] || exit 75
        case "$(phase)" in on | starting) exit 0 ;; esac
        echo "cleanshot-niri: nothing records; see journalctl --user -u $unit" >&2
        exit 1
      fi
      ;;
    record-stop) stop_unit ;;
    # one line of JSON: { phase, since (ms), path, output, sound, encoder, last }.
    record-state)
      ${pkgs.coreutils}/bin/mkdir -p "$run_dir"
      [ -e "$changed" ] || : > "$changed"
      last="$(jq -c 'objects' "$ended" 2>/dev/null || true)"
      now="$(phase)"
      [ "$now" != unknown ] || exit 1
      info='{}'
      since=0
      if [ "$now" != off ]; then
        info="$(unit_info)"
        since="$(sc show "$unit" --timestamp=unix -P ActiveEnterTimestamp | ${pkgs.coreutils}/bin/tr -dc 0-9)"
      fi
      jq -nc --arg phase "$now" --argjson since "''${since:-0}" --argjson info "$info" --argjson last "''${last:-null}" \
        '$info + { phase: $phase, since: ($since * 1000), last: $last }'
      ;;
    # the unit's own two.
    record-run)
      shift
      record_run "$@"
      ;;
    record-ended)
      # record-run says how it ended; if it was killed, this does.
      file="$(unit_info | jq -r '.path // ""')"
      if [ "''${SERVICE_RESULT:-success}" != success ] && [ -s "$file" ] \
        && [ "$(jq -r '.id' "$ended" 2>/dev/null)" != "''${INVOCATION_ID:-}" ]; then
        if playable "$file"; then say_ended early; else say_ended broken; fi
      fi
      tell_shell
      ;;
    *)
      echo "usage: cleanshot-niri {window|area|repeat-area|record|record-output <name> [--sound]|record-stop|record-state}" >&2
      exit 64
      ;;
  esac
'').overrideAttrs { passthru = { inherit screenshotDir wf-recorder; }; }
