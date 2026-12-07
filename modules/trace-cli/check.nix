{ pkgs }:

let
  source = pkgs.lib.fileset.toSource {
    root = ../..;
    fileset = pkgs.lib.fileset.unions [
      ../service-events/events.ts
      ./baseline.json
      # the workflow contract test reads these (the export job must be the only place the token is mapped).
      ../../.depot/workflows/module-tests.yml
      ../../.depot/workflows/module-tests-macos.yml
      ../../.depot/workflows/repo-checks.yml
      (pkgs.lib.fileset.fileFilter (file: pkgs.lib.hasSuffix ".ts" file.name) ./.)
    ];
  };
in
pkgs.runCommand "trace-cli-tests" {
  nativeBuildInputs = [ pkgs.nodejs_latest ];
  __darwinAllowLocalNetworking = true;
} ''
  cp -R ${source}/. source
  chmod -R u+w source
  cd source
  node --experimental-strip-types --test modules/trace-cli/trace-cli.test.ts
  touch "$out"
''
