{ config, lib, ... }:
let
  cfg = config.my.piRoam;
  repo = "${config.my.paths.commonplace}/01_files/nix";
in
{
  options.my.piRoam.server.enable =
    lib.mkEnableOption "publishing this host's Pi Roam server to the tailnet";

  config = {
    # the mac app owns the server's lifecycle and listens on loopback only.
    # Pi Roam refuses this route until its Public address lists the host; see README.md.
    my.tailnetRegistry.services.pi-roam = lib.mkIf cfg.server.enable {
      title = "pi roam";
      description = "shared agent workspace";
      target = "http://127.0.0.1:8799";
      scheme = "https";
      port = 8799;
      access.tailnet = "owner";
    };

    # roam doesn't read ~/.pi/agent. it already finds skills through ~/.agents/skills.
    home-manager.users.bdsqqq = { config, ... }: {
      home.file.".config/pi/AGENTS.md".source =
        config.lib.file.mkOutOfStoreSymlink "${repo}/config/global-agents.md";
      home.file.".config/pi/mcp.json".source =
        config.lib.file.mkOutOfStoreSymlink "${repo}/modules/pi/mcp.json";
    };
  };
}
