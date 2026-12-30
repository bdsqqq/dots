{ system, lib, self, ... }:
let
  pkgs = self.nixosConfigurations.lgo-z2e.pkgs;
  suites = lib.filterAttrs (name: kind:
    kind == "directory" && (lib.hasSuffix "-qt" name || name == "strips-sway")
  ) (builtins.readDir ./.);

  check = name: let
    sway = name == "strips-sway";
    pixels = name == "blob-qt";
  in lib.warnIf (name == "backdrop-qt")
    "SKIP backdrop-qt/timing.ts: needs nested niri and a dma-buf renderer"
    (pkgs.runCommand "quickshell-${name}" {
    nativeBuildInputs = with pkgs; [ nodejs ]
      ++ lib.optional (name == "edge-qt") stdenv.cc
      ++ lib.optionals sway [ sway-unwrapped util-linux ]
      ++ lib.optional pixels xvfb-run;
    QMLTESTRUNNER = "${pkgs.qt6.qtdeclarative}/bin/qmltestrunner";
    FONTCONFIG_FILE = pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; };
  } ''
    export HOME="$TMPDIR/home" XDG_RUNTIME_DIR="$TMPDIR/runtime"
    mkdir -m700 "$HOME" "$XDG_RUNTIME_DIR"
    # The fixtures copy then edit QML, preserving the source permissions.
    cp -r ${../.} quickshell
    chmod -R u+w quickshell
    mkdir niri
    ln -s ${../../niri/wallpaper.jpg} niri/wallpaper.jpg
    ${lib.optionalString pixels ''
      # Exercise shaders too, with Mesa software OpenGL rather than Qt Quick software.
      export LD_LIBRARY_PATH=${pkgs.mesa}/lib
      export QT_QPA_PLATFORM=xcb LIBGL_ALWAYS_SOFTWARE=1 LIBGL_DRIVERS_PATH=${pkgs.mesa}/lib/dri
    ''}
    ${lib.optionalString sway ''
      # Use the patched build inside the host's PATH wrapper, not its niri and drivers.
      export QUICKSHELL=${lib.head pkgs.quickshellWrapped.paths}/bin/quickshell
      export QT_QPA_PLATFORM=wayland QT_QUICK_BACKEND=software
      trap 'tail -n 60 "$TMPDIR"/strips-sway-*/*/*.log' ERR
    ''}
    time ${lib.optionalString pixels "xvfb-run -a"} node --experimental-strip-types quickshell/tests/${lib.escapeShellArg name}/run.ts
    touch "$out"
  '');
in lib.optionalAttrs (system == "x86_64-linux") (
  lib.mapAttrs' (name: _: lib.nameValuePair "quickshell-${name}" (check name)) suites
)
