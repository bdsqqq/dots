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
# - darwin: Transcriber.app (./app.nix) is never part of the system closure.
#   `transcriber-app install` builds it from the live checkout and links it
#   into ~/Applications; a failed build leaves the previous app in place.
{ config, lib, pkgs, ... }:
let
  cfg = config.my.transcription;
  directory = cfg.sourceDirectory;
  nodejs = pkgs.nodejs_latest;
  pnpm = pkgs.pnpm_12;
  tools = [ pkgs.whisper-cpp pkgs.ffmpeg ];
  isDarwin = pkgs.stdenv.hostPlatform.isDarwin;
  cli = "${directory}/desktop/core/cli.ts";

  archive = import ./archive.nix {
    inherit pkgs lib;
    sourceDirectory = directory;
    inherit (cfg.archive) defaultProfiles;
  };

  # `transcriber archive …` goes to the Python pipeline where a host has it;
  # everything else is the node engine.
  transcriber = pkgs.writeShellScriptBin "transcriber" ''
    if [ "''${1:-}" = archive ]; then
      shift
      ${if cfg.archive.enable
        then ''exec ${archive}/bin/transcriber-archive "$@"''
        else ''echo "transcriber archive: not enabled on this host (my.transcription.archive.enable)" >&2; exit 1''}
    fi
    export PATH=${lib.escapeShellArg (lib.makeBinPath tools)}:"$PATH"
    exec ${nodejs}/bin/node ${lib.escapeShellArg cli} "$@"
  '';

  # the app's launcher runs `transcriber` (this wrapper), so the app gets the
  # same tools on PATH as the terminal does.
  app = pkgs.callPackage ./app.nix { inherit nodejs; engine = "${transcriber}/bin/transcriber"; };

  appInstaller = pkgs.writeShellScriptBin "transcriber-app" ''
    set -euo pipefail
    flake=${lib.escapeShellArg "${config.my.paths.commonplace}/01_files/nix"}
    target=${lib.escapeShellArg "darwinConfigurations.${config.networking.localHostName}.config.my.transcription.app"}
    link="$HOME/Applications/Transcriber.app"
    case "''${1:-}" in
      install)
        echo "building Transcriber.app from $flake" >&2
        if ! out=$(nix build --no-link --print-out-paths "$flake#$target"); then
          echo "transcriber-app: build failed; the installed app (if any) is unchanged" >&2
          exit 1
        fi
        mkdir -p "$HOME/Applications"
        ln -sfn "$out/Applications/Transcriber.app" "$link"
        /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$link"
        echo "$link -> $out/Applications/Transcriber.app"
        ;;
      uninstall) rm -f "$link"; echo "removed $link" ;;
      *) echo "usage: transcriber-app install|uninstall" >&2; exit 2 ;;
    esac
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
    archive = {
      enable = lib.mkEnableOption "`transcriber archive`: ECAPA speaker identification for mono recordings (pulls in torch)";
      defaultProfiles = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        example = [ "name=/path/to/speaker-profiles/name.ecapa.json" ];
        description = "alias=profile.json entries included in every mono archive run.";
      };
    };
    app = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      internal = true;
      default = app;
      description = "Transcriber.app for this host, built on demand by `transcriber-app install`; never in the system closure.";
    };
  };

  config = lib.mkIf cfg.enable {
    home-manager.users.${config.my.primaryUser} = { lib, ... }: {
      home.packages = [ transcriber ] ++ tools ++ lib.optional isDarwin appInstaller;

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
