{ pkgs, ... }:

let
  # steamos-manager reads device configs only from its store directory, so the
  # trimmed copy goes through --device-config. the daemon reads it once at start.
  deviceConfig = ./steamos-manager-legion-go-2.toml;
  steamosManager = "${pkgs.jovianPackages.steamos-manager}/lib/steamos-manager";
in
{
  systemd.services.steamos-manager.serviceConfig.ExecStart = [
    ""
    "${steamosManager} -r --device-config ${deviceConfig}"
  ];
  systemd.user.services.steamos-manager.serviceConfig.ExecStart = [
    ""
    "${steamosManager} --device-config ${deviceConfig}"
  ];
}
