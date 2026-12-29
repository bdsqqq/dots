# blood (https://blood-lang.org). app-pins installs the version in app-pin.json, and
# `blood update` on any host moves that pin for all of them.
{ config, lib, pkgs, hostSystem ? null, ... }: {
  my.appPins.apps = [ "blood" ];

  # blood compiles through clang 16+, which macs get from apple's command line tools.
  # only the one command: the whole package's `cc` would collide with gcc's.
  home-manager.users.${config.my.primaryUser} = { config, ... }: {
    home.packages = lib.optional (lib.hasSuffix "-linux" hostSystem) (pkgs.runCommand "clang-command" { } ''
      mkdir -p "$out/bin"
      ln -s ${pkgs.clang}/bin/clang "$out/bin/clang"
    '');
    # already on PATH everywhere, T3's daemon included; blood's own ~/.blood/bin is not.
    home.file.".local/bin/blood".source =
      config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/.blood/bin/blood";
  };
}
