# app shortcuts (NSUserKeyEquivalents) are a key inside a defaults domain owned by cfprefsd,
# so they can't be a symlink into the repo. app-shortcuts.json is the tracked, hand-editable
# copy, and `cli.ts sync` keeps it and the live system in step in both directions
# (see README.md). a launchd agent runs it when either side changes; activation runs it too.
{ config, lib, pkgs, hostSystem ? null, ... }:
if !(lib.hasInfix "darwin" hostSystem) then { } else
let
  user = config.my.primaryUser;
  module = "${config.my.paths.commonplace}/01_files/nix/modules/macos-shortcuts";
  # run the live working-tree source, like app-pins: edits take effect without a rebuild.
  cli = "${module}/cli.ts";
  file = "${module}/app-shortcuts.json";
  node = "${pkgs.nodejs_latest}/bin/node";
in
{
  home-manager.users.${user} = { config, lib, ... }:
    let
      home = config.home.homeDirectory;
      log = "${home}/Library/Logs/macos-shortcuts.log";
    in {
      # a failure must not block activation.
      home.activation.syncAppShortcuts = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        if [ -z "''${DRY_RUN:-}" ] && [ -f ${lib.escapeShellArg cli} ]; then
          PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH" MACOS_SHORTCUTS_TRIGGER=activation \
            ${node} ${lib.escapeShellArg cli} sync --file ${lib.escapeShellArg file} >>${lib.escapeShellArg log} 2>&1 \
            || echo >&2 "warning: macos-shortcuts sync failed; see ${log}"
        fi
      '';

      launchd.agents.macos-shortcuts-sync = {
        enable = true;
        config = {
          ProgramArguments = [ node cli "sync" "--file" file "--notify" ];
          WatchPaths = [
            # a UI edit: cfprefsd replaces this plist by rename, and the watch survives that.
            "${home}/Library/Preferences/.GlobalPreferences.plist"
            # a hand edit of the tracked file. sync's own write retriggers it once, and that run is a no-op.
            file
          ];
          RunAtLoad = true;
          ThrottleInterval = 5;
          ProcessType = "Background";
          EnvironmentVariables = { PATH = "/usr/bin:/bin:/usr/sbin:/sbin"; MACOS_SHORTCUTS_TRIGGER = "watchpaths"; };
          StandardOutPath = log;
          StandardErrorPath = log;
        };
      };
    };
}
