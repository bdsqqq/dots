{ system, lib, self, ... }:
let
  pkgs = self.nixosConfigurations.lgo-z2e.pkgs;
  suites = lib.filterAttrs (name: kind:
    kind == "directory" && (
      lib.hasSuffix "-qt" name || name == "strips-sway" ||
      (builtins.pathExists (./. + "/${name}/run.ts") &&
        throw "quickshell/tests/${name}/run.ts has no CI check; use a *-qt directory or wire its runner in tests/check.nix")
    )
  ) (builtins.readDir ./.);

  product = lib.fileset.difference ../. (lib.fileset.unions [ ../docs ./. ]);
  symbols = [ ./edge-qt/shell/Symbol.qml ./edge-qt/shell/PlainSymbol.qml ];
  awake = [ ./awake-qt/run.ts ] ++ symbols;
  helpers = {
    awake-qt = symbols;
    layout-qt = awake;
    light-qt = awake;
    sync-qt = awake;
    blob-qt = [ ./edge-qt/touch.ts ./edge-qt/stubs ];
    login-qt = [ ./edge-qt/touch.ts ];
    dnd-qt = [ ./edge-qt/stubs ./edge-qt/shell/Compositor.qml ] ++ symbols;
    sensors-qt = [ ./edge-qt/shell/Compositor.qml ./edge-qt/shell/GlassBackdrop.qml ];
    wifi-qt = [ ./edge-qt/stubs ./edge-qt/shell/Compositor.qml ./edge-qt/shell/GlassBackdrop.qml ./edge-qt/shell/Symbol.qml ];
  };

  check = name: let
    sway = name == "strips-sway";
    pixels = name == "blob-qt";
    source = lib.fileset.toSource {
      root = ../.;
      fileset = lib.fileset.unions ([ (./. + "/${name}") ]
        ++ lib.optional (!sway) product ++ (helpers.${name} or [ ]));
    };
  in lib.warnIf (name == "backdrop-qt")
    "SKIP backdrop-qt/timing.ts: needs nested niri and a dma-buf renderer"
    (pkgs.runCommand "quickshell-${name}" {
    nativeBuildInputs = with pkgs; [ nodejs ]
      ++ lib.optional (name == "edge-qt") stdenv.cc
      ++ lib.optionals sway [ sway-unwrapped util-linux ]
      ++ lib.optional pixels xvfb-run;
    QMLTESTRUNNER = lib.optionalString (!sway) "${pkgs.qt6.qtdeclarative}/bin/qmltestrunner";
    FONTCONFIG_FILE = pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; };
  } ''
    export HOME="$TMPDIR/home" XDG_RUNTIME_DIR="$TMPDIR/runtime"
    mkdir -m700 "$HOME" "$XDG_RUNTIME_DIR"
    # The fixtures copy then edit QML, preserving the source permissions.
    cp -r ${source} quickshell
    chmod -R u+w quickshell
    ${lib.optionalString (name == "backdrop-qt") ''
      mkdir niri
      ln -s ${../../niri/wallpaper.jpg} niri/wallpaper.jpg
    ''}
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
    set -o pipefail
    time ${lib.optionalString pixels "xvfb-run -a"} node --experimental-strip-types quickshell/tests/${lib.escapeShellArg name}/run.ts 2>&1 | tee test.log
    if grep -Eq '^SKIP([ :]|$)|^Totals: .* [1-9][0-9]* skipped,' test.log; then
      echo 'unexpected skipped UI test' >&2
      exit 1
    fi
    ${lib.optionalString (!sway) ''
      grep -Eq '^Totals: [1-9][0-9]* passed, 0 failed, 0 skipped,' test.log || {
        echo 'missing successful Qt test summary' >&2
        exit 1
      }
    ''}
    touch "$out"
  '');
in lib.optionalAttrs (system == "x86_64-linux") (
  lib.mapAttrs' (name: _: lib.nameValuePair "quickshell-${name}" (check name)) suites
)
