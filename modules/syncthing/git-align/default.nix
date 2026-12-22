{ lib, pkgs, hostSystem, ... }:
let
  isDarwin = lib.hasInfix "darwin" hostSystem;
  # a store copy, unlike most helpers here: this fixes the checkout, so it can't depend on it.
  source = pkgs.runCommand "git-align-source" { } ''
    mkdir -p "$out/syncthing/git-align" "$out/service-events" "$out/shell"
    cp ${./git-align.ts} "$out/syncthing/git-align/git-align.ts"
    cp ${../../service-events/events.ts} "$out/service-events/events.ts"
    cp ${../../shell/ignore-common} "$out/shell/ignore-common"
  '';
  package = pkgs.writeShellApplication {
    name = "git-align";
    runtimeInputs = [ pkgs.git pkgs.nodejs_latest pkgs.openssh ];
    text = ''exec node ${source}/syncthing/git-align/git-align.ts "$@"'';
  };
in
{
  home-manager.users.bdsqqq = { config, ... }: {
    home.packages = [ package ];
    launchd.agents.git-align = lib.mkIf isDarwin {
      enable = true;
      config = {
        ProgramArguments = [ "${package}/bin/git-align" "--background" ];
        # hourly, like the auto-upgrade; launchd runs a missed one on wake.
        StartCalendarInterval = [{ Minute = 20; }];
        RunAtLoad = true;
        ProcessType = "Background";
        StandardOutPath = "${config.home.homeDirectory}/Library/Logs/git-align.log";
        StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/git-align.log";
      };
    };
  };
}
// lib.optionalAttrs (!isDarwin) {
  systemd.services.git-align = {
    description = "move synced checkouts to their published commit";
    wants = [ "network-online.target" ];
    after = [ "network-online.target" "syncthing.service" ];
    serviceConfig = {
      Type = "oneshot";
      User = "bdsqqq";
      ExecStart = "${package}/bin/git-align --background";
    };
  };
  systemd.timers.git-align = {
    wantedBy = [ "timers.target" ];
    timerConfig = { OnCalendar = "*:20"; Persistent = true; };
  };
}
