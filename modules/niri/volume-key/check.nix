# lgo-z2e's volume buttons (./volume-key.c): the program alone, then real key
# presses through niri in a VM. x86_64-linux only.
{ pkgs, system, lib, self, ... }:
lib.optionalAttrs (system == "x86_64-linux") {
  niri-volume-key = pkgs.runCommand "niri-volume-key-check"
    {
      nativeBuildInputs = [ pkgs.nodejs_latest self.nixosConfigurations.lgo-z2e.config.programs.niri.package ];
      VOLUME_KEY = lib.getExe (pkgs.callPackage ./package.nix { });
    } ''
    # the config lgo-z2e gets.
    niri validate -c ${self.nixosConfigurations.lgo-z2e.config.home-manager.users.bdsqqq.xdg.configFile.niri-config.source}
    node --experimental-strip-types --test ${./volume-key.test.ts}
    touch $out
  '';
  niri-volume-key-vm = import ./vm.nix { inherit pkgs lib self; };
}
