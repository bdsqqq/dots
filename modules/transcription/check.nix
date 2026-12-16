# packages/transcriber's vitest suite (library, engine, server, every interface)
# with real ffmpeg and stand-in whisper tools: no model is loaded. the WebKit
# page tests and the built-app test need a GUI session and run locally only.
{ pkgs }:
let
  inherit (pkgs) lib;
  root = ../../packages/transcriber;
  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/package.json")
      (root + "/pnpm-lock.yaml")
      (root + "/tsconfig.json")
      (root + "/vitest.config.ts")
      (root + "/src")
      (root + "/desktop/core")
      (root + "/desktop/tsconfig.json")
      # the boundary test reads the page's imports (it never builds or runs the page).
      (root + "/desktop/web/src")
    ];
  };
  pnpm = pkgs.pnpm_12;
in
pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "transcriber-tests";
  version = (lib.importJSON (root + "/package.json")).version;
  inherit src;
  pnpmDeps = pkgs.fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    inherit pnpm;
    fetcherVersion = 4;
    # fetchPnpmDeps output differs per platform (optional native deps), so each has its own hash.
    hash = {
      aarch64-darwin = "sha256-ZjnpXDz9HyLKWzRulgM1MaHEPBVBhb1pZIxcMKr1S5s=";
      aarch64-linux = "sha256-0vAHhbxBEMWyFjZ80/WkJuYcxw7CmV1p48MshcUjqSY=";
    }.${pkgs.stdenv.hostPlatform.system} or lib.fakeHash;
  };
  nativeBuildInputs = [ pkgs.nodejs_latest pnpm pkgs.pnpmConfigHook pkgs.ffmpeg ]
    # process-group and listening-socket assertions use pgrep/ps (procps) and lsof.
    ++ [ pkgs.procps pkgs.lsof ];
  # the server tests bind 127.0.0.1.
  __darwinAllowLocalNetworking = true;
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    node_modules/.bin/tsc -p tsconfig.json
    node_modules/.bin/tsc -p desktop/tsconfig.json
    node_modules/.bin/vitest run
    runHook postBuild
  '';
  installPhase = "touch $out";
})
