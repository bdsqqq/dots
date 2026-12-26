# Transcriber.app: the Swift shell, its icons, and a launcher that runs node on
# the LIVE ./app checkout. only the shell is a snapshot; engine
# and page edits apply at the next server start without rebuilding this.
#
# built with nixpkgs swift + the macOS 26 SDK (no Xcode) and signed ad hoc with
# rcodesign, so it builds in a sandbox. activation never depends on it: hosts
# install it on demand with `transcriber-app install`.
{
  lib,
  stdenv,
  swift,
  apple-sdk_26,
  nodejs,
  rcodesign,
  # what the app's launcher runs: the host's `transcriber` wrapper
  engine,
}:
stdenv.mkDerivation {
  pname = "transcriber-app";
  version = (lib.importJSON ./app/package.json).version;
  src = lib.fileset.toSource {
    root = ./app;
    fileset = lib.fileset.unions [
      ./app/package.json
      ./app/desktop/native
      ./app/desktop/icon
      ./app/desktop/scripts/bundle.ts
      ./app/desktop/scripts/icons.ts
      ./app/desktop/scripts/build-native.ts
      ./app/desktop/core/version.ts
    ];
  };
  nativeBuildInputs = [ swift nodejs rcodesign ];
  buildInputs = [ apple-sdk_26 ];
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    # the icon rasterizer and the shell target the same macOS floor, not the build machine's.
    export SWIFT_TARGET=arm64-apple-macos26.0
    node desktop/scripts/build-native.ts --out "$TMPDIR/app" --engine ${lib.escapeShellArg engine} --no-sign
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p $out/Applications
    cp -R "$TMPDIR/app/Transcriber.app" $out/Applications/
    rcodesign sign $out/Applications/Transcriber.app
    runHook postInstall
  '';
  dontFixup = true;
  meta.platforms = lib.platforms.darwin;
}
