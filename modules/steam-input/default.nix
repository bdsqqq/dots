{ config, lib, pkgs, ... }:

let
  home = config.home-manager.users.bdsqqq.home.homeDirectory;
  # the working tree, not the store: steam writes to these files.
  live = "${config.my.paths.commonplace}/01_files/nix/modules/steam-input";
in
{
  home-manager.users.bdsqqq = { lib, ... }: {
    home.activation.linkSteamInput = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
      run env PATH=${lib.makeBinPath [ pkgs.coreutils pkgs.diffutils ]} \
        ${pkgs.runtimeShell} ${./link.sh} \
        ${lib.escapeShellArg live} ${lib.escapeShellArg "${home}/.local/share/Steam"}
    '';
  };
}
