# keeps a mac's disk from filling with nix build inputs and service logs.
{ config, lib, pkgs, ... }:
let
  home = config.users.users.${config.system.primaryUser}.home;
  trimLogs = pkgs.writeShellScript "trim-logs" ''
    set -euo pipefail
    dir="''${1:-${home}/Library/Logs}"
    settle="''${2:-180}"

    archive() {
      ${pkgs.findutils}/bin/find "$dir" -xdev -type f -name '*.rotated.log' -print0 |
        while IFS= read -r -d "" copy; do
          log="''${copy%.rotated.log}.log"
          ${pkgs.gzip}/bin/gzip -c "$copy" > "$log.1.gz.tmp"
          mv -f "$log.1.gz.tmp" "$log.1.gz"
          rm -f "$copy"
        done
    }

    # finish copies left by an interrupted run.
    archive
    ${pkgs.findutils}/bin/find "$dir" -xdev -type f -name '*.log' ! -name 'otelcol-axiom*' -size +50M -print0 |
      while IFS= read -r -d "" log; do
        # an apfs clone is instant, so almost nothing can be written before the truncate.
        /bin/cp -c "$log" "''${log%.log}.rotated.log"
        : > "$log"
      done
    # otelcol polls every 30s and recognizes the copy, so it ships the unread tail from there.
    sleep "$settle"
    archive
  '';
in
{
  # the shared keep-* defaults hold tens of GB of build inputs that gc would otherwise collect.
  nix.settings = {
    keep-outputs = lib.mkForce false;
    keep-derivations = lib.mkForce false;
    min-free = 10 * 1024 * 1024 * 1024;
    max-free = 20 * 1024 * 1024 * 1024;
  };

  # trimming relies on the collector re-reading truncated files.
  services.o11y.durableLogs.enable = true;

  # launchd holds these logs open in append mode, so copy then truncate; a rename would
  # leave the service writing to the old file. one compressed generation is kept.
  launchd.user.agents.trim-logs.serviceConfig = {
    ProgramArguments = [ "${trimLogs}" ];
    StartCalendarInterval = [ { Hour = 4; Minute = 0; } ];
    ProcessType = "Background";
    StandardErrorPath = "${home}/Library/Logs/trim-logs.log";
  };
}
