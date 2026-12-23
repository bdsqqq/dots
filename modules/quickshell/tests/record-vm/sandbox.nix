# what ./test.py can't reach, or not soon: `cleanshot-niri record-run` with its
# encoder, a real PipeWire and WirePlumber, and RecordProvider.qml in a real
# quickshell, on a headless sway inside a plain build. no VM and no GPU, so a
# Mac's linux builder runs it in a minute. ./sandbox.ts drives it; any FAIL
# fails the build. systemd isn't there: the units are ./test.py's.
#
# run, for the nixpkgs lgo-z2e uses:
#   nix build -L --no-link --impure --expr 'let z = (builtins.getFlake (toString ./.)).nixosConfigurations.lgo-z2e.pkgs;
#     in (import z.path { system = "aarch64-linux"; }).callPackage ./modules/quickshell/tests/record-vm/sandbox.nix { }'
#
# modules: the directory to test, to run the same cases on another revision.
# strict = false: report a FAIL in $out/results.txt and build.
{ pkgs, modules ? ../../.., strict ? true }:
let
  # focused-window says what the case put in $WINDOW.
  niri = pkgs.writeShellScriptBin "niri" ''
    case "$*" in
      *focused-window) ${pkgs.coreutils}/bin/cat "$WINDOW" ;;
      *) echo '{}' ;;
    esac
  '';
  script = import (modules + "/niri/cleanshot-niri.nix") { inherit pkgs niri; screenshotDir = "/build/shots"; };
  # nothing changes on screen for 2 s, not 10 minutes.
  impatient = script.passthru.wf-recorder.overrideAttrs (old: {
    postPatch = (old.postPatch or "") + ''
      sed -i 's/std::chrono::minutes max_still{10}/std::chrono::seconds max_still{2}/' src/main.cpp
    '';
  });
  # what systemd would be told, into $SAID.
  notify = pkgs.writeShellScript "systemd-notify" ''
    for arg in "$@"; do echo "$arg"; done >> "$SAID"
  '';
  # "the GPU's encoder" is libx264rgb, and it is there: opening works, so what
  # happens next is up to $FAIL_ENCODER.
  edited = pkgs.runCommand "cleanshot-niri-sandbox" { } ''
    mkdir -p $out/bin
    sed -e 's|gpu=/dev/dri/renderD128|gpu=/build/gpu|' \
      -e 's|-c h264_vaapi -b 0 -d "$gpu" -F "$(vaapi_filter "$output")"|-c libx264rgb|' \
      -e 's|/nix/store/[^ ]*/bin/systemd-notify|${notify}|' \
      ${script}/bin/cleanshot-niri > $out/bin/cleanshot-niri
    for what in 'c libx264rgb' /build/gpu ${notify}; do grep -q -e "$what" $out/bin/cleanshot-niri; done
    chmod +x $out/bin/cleanshot-niri
  '';
  # an encoder that opens and then fails: $FAIL_ENCODER names it, between spaces.
  shim = pkgs.runCommandCC "fail-encoder.so" { buildInputs = [ pkgs.ffmpeg.dev ]; } ''
    cat > shim.c <<'C'
    #define _GNU_SOURCE
    #include <dlfcn.h>
    #include <stdio.h>
    #include <stdlib.h>
    #include <string.h>
    #include <libavcodec/avcodec.h>
    int avcodec_receive_packet(AVCodecContext *c, AVPacket *p) {
      const char *name = getenv("FAIL_ENCODER");
      char word[64];
      snprintf(word, sizeof word, " %s ", c->codec->name);
      if (name && strstr(name, word)) return AVERROR(EIO);
      return ((int (*)(AVCodecContext *, AVPacket *))dlsym(RTLD_NEXT, "avcodec_receive_packet"))(c, p);
    }
    C
    $CC -shared -fPIC -I${pkgs.lib.getDev pkgs.ffmpeg}/include shim.c -o $out
  '';
  sway = pkgs.writeText "sway.conf" ''
    output HEADLESS-1 resolution 640x480
    exec touch /build/sway-up
  '';
in
pkgs.runCommand "quickshell-record-sandbox"
{
  nativeBuildInputs = with pkgs; [ nodejs sway-unwrapped pipewire wireplumber dbus ffmpeg procps jq quickshell util-linux ];
  FONTCONFIG_FILE = pkgs.makeFontsConf { fontDirectories = [ ]; };
  SCRIPT = "${edited}/bin/cleanshot-niri";
  IMPATIENT = "${impatient}/bin/wf-recorder";
  SHIM = "${shim}";
  SHELL_TREE = "${modules + "/quickshell"}";
  STRICT = if strict then "1" else "";
} ''
  export HOME=/build/home XDG_RUNTIME_DIR=/build/run WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1
  mkdir -p $out $HOME $XDG_RUNTIME_DIR/cleanshot-niri /build/shots
  chmod 700 $XDG_RUNTIME_DIR
  touch /build/gpu
  sway -c ${sway} > $out/sway.log 2>&1 &
  timeout 60 bash -c 'until [ -e /build/sway-up ]; do sleep 0.2; done' || { cat $out/sway.log; exit 1; }
  export WAYLAND_DISPLAY=wayland-1
  timeout 900 dbus-run-session --config-file=${pkgs.dbus}/share/dbus-1/session.conf -- node --experimental-strip-types ${./sandbox.ts} $out
''
