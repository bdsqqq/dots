{ lib, pkgs, config, inputs, hostSystem ? null, ... }:

let
  isLinux = lib.hasInfix "linux" hostSystem;
  quickshellDir = "commonplace/01_files/nix/modules/quickshell";
  edges = import ../niri/edge-session.nix config;
  quickshell = "${pkgs.quickshellWrapped}/bin/quickshell";
  session = pkgs.writeShellScript "quickshell-session" ''
    unset QS_NAVIGATION QS_EDGE_STREAM
    if ${edges.active}; then
      export QS_NAVIGATION=1 QS_EDGE_STREAM=1
    fi
    # colour codes make journald export a line as bytes, which nothing reads.
    exec ${quickshell} --no-color
  '';
in if !isLinux then
  { }
else {
  # the wrapper's `niri msg` is the compositor's own build (package.nix).
  nixpkgs.overlays = [
    (final: prev: { quickshellNiri = config.programs.niri.package or prev.niri; })
  ];

  # external monitors' brightness over DDC/CI (verticals/DisplaysProvider.qml
  # runs ddcutil): /dev/i2c-* through i2c-dev, readable by the i2c group.
  hardware.i2c.enable = true;
  users.users.bdsqqq.extraGroups = [ "i2c" ];

  home-manager.users.bdsqqq = { config, lib, ... }: {
    home.packages = [ pkgs.quickshellWrapped ];

    # no-hop symlink: directly link to working tree for live-reload
    # why: mkOutOfStoreSymlink still creates a store hop; this doesn't.
    home.activation.quickshellLiveReload =
      lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        ln -sfn "${config.home.homeDirectory}/${quickshellDir}" $HOME/.config/quickshell
      '';

    # SF Symbols as Apple ships them (symbols/extract.swift), from the private
    # private-assets repo: licensed like SF Pro, so never in this repo.
    # symbols/Symbol.qml reads them from here.
    xdg.dataFile."sf-symbols".source = "${inputs.private-assets}/sf-symbols";

    # enable sd-switch so home-manager restarts services on config change
    systemd.user.startServices = "sd-switch";

    # systemd user service for quickshell - restarts when nix config changes
    systemd.user.services.quickshell = {
      Unit = {
        Description = "Quickshell status bar and shell components";
        After = [ "graphical-session.target" ];
        PartOf = [ "graphical-session.target" ];
        # restart when nix config changes (quickshell has native live-reload for QML files)
        X-Restart-Triggers =
          [ "${config.home.homeDirectory}/${quickshellDir}" ];
      };
      Service = {
        Type = "simple";
        ExecStart = if edges.enabled then "${session}" else "${quickshell} --no-color";
        Restart = "on-failure";
        RestartSec = 2;
      };
      Install = { WantedBy = [ "graphical-session.target" ]; };
    };
  };
}
