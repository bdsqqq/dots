# local transcription: the `transcriber` CLI/server from packages/transcriber.
#
# - the CLI runs node on the live checkout, so edits to the TypeScript apply
#   at the next server start; nothing about the engine is snapshotted.
# - nix supplies the tools: whisper.cpp (Metal on darwin, CPU on linux),
#   ffmpeg, and node. they go on PATH, ahead of any Homebrew copy.
# - models are NOT fetched here. `transcriber models fetch` downloads the
#   pinned files explicitly, so activation never moves gigabytes.
# - activation installs the package's node_modules from its lockfile and
#   builds the web page. a failure is reported, never fatal.
{ config, lib, pkgs, ... }:
let
  cfg = config.my.transcription;
  directory = cfg.sourceDirectory;
  nodejs = pkgs.nodejs_latest;
  pnpm = pkgs.pnpm_12;
  tools = [ pkgs.whisper-cpp pkgs.ffmpeg ];

  transcriber = pkgs.writeShellScriptBin "transcriber" ''
    export PATH=${lib.escapeShellArg (lib.makeBinPath tools)}:"$PATH"
    exec ${nodejs}/bin/node ${lib.escapeShellArg "${directory}/desktop/core/cli.ts"} "$@"
  '';
in
{
  options.my.transcription = {
    enable = lib.mkEnableOption "the transcriber CLI, server, and web page";
    sourceDirectory = lib.mkOption {
      type = lib.types.str;
      default = "${config.my.paths.commonplace}/01_files/nix/packages/transcriber";
      description = "Editable package source that both installation and runtime use.";
    };
  };

  config = lib.mkIf cfg.enable {
    home-manager.users.${config.my.primaryUser} = { lib, ... }: {
      home.packages = [ transcriber ] ++ tools;

      home.activation.installTranscriber = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
        if [ -z "''${DRY_RUN_CMD:-}" ]; then
          (
            set -euo pipefail
            export CI=true NODE_NO_WARNINGS=1
            export PATH=${lib.escapeShellArg (lib.makeBinPath [ nodejs pnpm ])}:"$PATH"
            pnpm install --dir ${lib.escapeShellArg directory} --frozen-lockfile --reporter=append-only
            pnpm --dir ${lib.escapeShellArg directory} run build:web
          ) || echo "transcriber: install failed; run 'pnpm install --dir ${directory} --frozen-lockfile && pnpm --dir ${directory} run build:web'" >&2
        fi
      '';
    };
  };
}
