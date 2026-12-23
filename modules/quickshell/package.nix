# quickshell wrapped with runtime deps for QML Process calls.
#
# QML files use bare binary names for hot-reload during development.
# spawn-at-startup runs before home-manager sets up PATH, so we bake
# the deps into the wrapper.
#
# contract: if a QML file calls a binary via Process, add it here.
#
# niri: `niri msg` (DisplaysProvider, NiriState, NiriWorkspacesLoader) must
# match the running compositor's IPC, so it's `quickshellNiri`, which
# ./default.nix sets to the host's programs.niri.package (modules/niri:
# built from niri-unstable); without it, nixpkgs's niri.
# qs: the launcher's commands run `qs ipc call …`. the wrapper's own bin and
# the deps are prepended, so this qs and the compositor-matched niri win over
# whatever PATH the session inherited.
#
# quickshell-screencopy-output.patch, quickshell-icc-buffer-constraints.patch,
# quickshell-screencopy-frame-interval.patch and
# quickshell-ipc-subcommand-fallthrough.patch apply everywhere; hosts can add more
# through inputs.quickshellPatches (modules/headless-desktop does), and leave
# out the wake gate with inputs.quickshellWakeGate = false.
inputs: final: prev: {
  quickshellWrapped = let
    upstream =
      inputs.quickshell.packages.${final.stdenv.hostPlatform.system}.default;
    unwrapped = upstream.unwrapped.overrideAttrs (old: {
      patches = (old.patches or [ ])
        ++ [
          ./quickshell-screencopy-output.patch
          ./quickshell-icc-buffer-constraints.patch
          ./quickshell-screencopy-frame-interval.patch
          ./quickshell-ipc-subcommand-fallthrough.patch
        ]
        ++ (inputs.quickshellPatches or [ ]);
    });
    # the upstream wrapper copies its unwrapped build; point it at ours.
    quickshellPkg = upstream.overrideAttrs {
      installPhase = ''
        mkdir -p $out
        cp -r ${unwrapped}/* $out
      '';
    };
    niriPkg = final.quickshellNiri or final.niri;
    # the same script the keybinds run (../niri/home.nix).
    cleanshot-niri = final.callPackage ../niri/cleanshot-niri.nix { niri = niriPkg; };
    # one process, small: it runs all the time keep awake is on.
    quickshell-awake = final.runCommandCC "quickshell-awake" { buildInputs = [ final.systemd ]; } ''
      mkdir -p $out/bin
      $CC -std=gnu17 -O2 -Wall -Wextra -Werror ${./verticals/awake-hold.c} -lsystemd -o $out/bin/quickshell-awake
    '';
    # one blocked process while the shell runs: it holds logind's delay lock,
    # and draws the black itself around a suspend.
    quickshell-wake = final.runCommandCC "quickshell-wake" {
      nativeBuildInputs = [ final.pkg-config final.wayland-scanner ];
      buildInputs = [ final.systemd final.wayland final.pango final.cairo ];
    } ''
      cp ${./verticals/wake-gate.c} wake-gate.c
      cp ${./verticals/wake-screen.c} wake-screen.c
      cp ${./verticals/wake-gate.h} wake-gate.h
      cp ${./verticals/wake-rules.h} wake-rules.h
      protocol() {
        wayland-scanner client-header "$2" "$1.h"
        wayland-scanner private-code "$2" "$1.c"
      }
      p=${final.wayland-protocols}/share/wayland-protocols
      protocol xdg-shell $p/stable/xdg-shell/xdg-shell.xml
      protocol presentation $p/stable/presentation-time/presentation-time.xml
      protocol shortcuts-inhibit $p/unstable/keyboard-shortcuts-inhibit/keyboard-shortcuts-inhibit-unstable-v1.xml
      protocol layer-shell ${final.wlr-protocols}/share/wlr-protocols/unstable/wlr-layer-shell-unstable-v1.xml
      mkdir -p $out/bin
      $CC -std=gnu17 -D_GNU_SOURCE -O2 -Wall -Wextra -Werror -Wno-unused-parameter -Wno-sign-compare -Wno-missing-field-initializers *.c \
        $(pkg-config --cflags --libs libsystemd wayland-client pangocairo) -o $out/bin/quickshell-wake
    '';
    runtimeDeps = with final; [
      bluez # bluetoothctl (BluetoothModule.qml)
      networkmanager # nmcli (NetworkModule.qml)
      brightnessctl # brightnessctl (BrightnessModule.qml)
      systemd # busctl, udevadm (NetworkModule, BluetoothModule, Bar, BatteryModule)
      bash # sh (NetworkModule.qml runs its busctl scripts through sh -c)
      coreutils # cut, sleep, tr, stdbuf (NetworkModule, Bar)
      wireplumber # wpctl (verticals/SoundProvider.qml)
      niriPkg # niri msg (DisplaysProvider, NiriState)
      libnotify # notify-send (DisplaysProvider: the failsafe keeps failing)
      evtest # evtest --grab (verticals/wake-touch.sh: tap-to-wake the built-in)
      gnugrep # grep (wake-touch.sh)
      gnused # sed (wake-touch.sh)
      ddcutil # ddcutil detect/getvcp/setvcp (DisplaysProvider: external brightness)
      wl-mirror # wl-mirror (DisplaysProvider: "mirror built-in" connect mode)
      # the ten controls of docs/CONTROLS-2.md:
      iio-sensor-proxy # monitor-sensor (auto-rotate, auto-brightness)
      wl-gammarelay-rs # wl-gammarelay-rs (night shift)
      tailscale # tailscale up/down (tailscale)
      curl # the tailscaled socket's event stream (tailscale)
      cleanshot-niri # cleanshot-niri record-output/record-stop/record-state, with its own encoder (record)
      quickshell-awake # quickshell-awake (keep awake)
    ] ++ final.lib.optionals (inputs.quickshellWakeGate or true) [
      quickshell-wake # quickshell-wake (overlays/WakeGate.qml)
    ];
  in final.symlinkJoin {
    name = "quickshell-wrapped";
    paths = [ quickshellPkg ];
    buildInputs = [ final.makeWrapper ];
    postBuild = ''
      wrapProgram $out/bin/quickshell \
        --prefix PATH : ${final.lib.makeBinPath runtimeDeps} \
        --prefix PATH : $out/bin
    '';
  };
}
