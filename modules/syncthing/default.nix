{
  lib,
  pkgs,
  config,
  hostSystem ? null,
  ...
}:
let
  system = hostSystem;
  isLinux = lib.hasInfix "linux" system;
  isDarwin = lib.hasInfix "darwin" system;
  syncthing = import ./lib.nix { inherit lib; };
  sharedIgnores = pkgs.writeText "commonplace-stignore-common" (
    syncthing.mkStignore (builtins.readFile ../shell/ignore-common)
  );
  stignore = pkgs.writeText "commonplace-stignore" ''
    #include .stignore-common
  '';

  linuxCommonplacePath = lib.attrByPath [
    "services"
    "syncthing"
    "settings"
    "folders"
    "commonplace"
    "path"
  ] "/home/bdsqqq/commonplace" config;

  linuxStignoreConfig = {
    systemd.tmpfiles.rules = [
      "d ${linuxCommonplacePath} 0700 bdsqqq users -"
    ];

    system.activationScripts.commonplaceStignore = lib.stringAfter [ "users" ] ''
      install -m 0644 -o bdsqqq -g users ${sharedIgnores} ${lib.escapeShellArg "${linuxCommonplacePath}/.stignore-common"}
      install -m 0644 -o bdsqqq -g users ${stignore} ${lib.escapeShellArg "${linuxCommonplacePath}/.stignore"}
    '';
  };

  darwinStignoreConfig = {
    home-manager.users.bdsqqq =
      { lib, config, ... }:
      let
        commonplacePath = lib.attrByPath [
          "services"
          "syncthing"
          "settings"
          "folders"
          "commonplace"
          "path"
        ] "${config.home.homeDirectory}/commonplace" config;
      in
      {
        home.activation.commonplaceStignore = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
          mkdir -p ${lib.escapeShellArg commonplacePath}
          install -m 0644 ${sharedIgnores} ${lib.escapeShellArg "${commonplacePath}/.stignore-common"}
          rm -f ${lib.escapeShellArg "${commonplacePath}/.stignore"}
          install -m 0644 ${stignore} ${lib.escapeShellArg "${commonplacePath}/.stignore"}
        '';
      };
  };
in
{
  imports = [ ./credential.nix ./git-align ];

  config = lib.mkMerge [
    { my.syncthing.credential.required = true; }
    (
      if isLinux then
        lib.recursiveUpdate linuxStignoreConfig {
          # NixOS uses system service; declarative folder/device config in host files
          services.syncthing = {
            enable = true;
            user = "bdsqqq";
            dataDir = "/home/bdsqqq";
            configDir = "/home/bdsqqq/.config/syncthing";
            guiAddress = "0.0.0.0:8384";
          };

          networking.firewall.interfaces."tailscale0".allowedTCPPorts = [
            8384
            22000
          ];
          networking.firewall.interfaces."tailscale0".allowedUDPPorts = [
            22000
            21027
          ];
        }
      else if isDarwin then
        darwinStignoreConfig
        // {
          # darwin: syncthing managed entirely by home-manager's services.syncthing
          # (creates launchd agents for both daemon and config init)
        }
      else
        { }
    )
  ];
}
