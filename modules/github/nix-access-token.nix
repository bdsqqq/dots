{ config, lib, ... }:
let
  cfg = config.my.github.nixAccessToken;
  template = config.sops.templates."nix-access-tokens.conf";
in
{
  imports = [ ./credential.nix ];

  options.my.github.nixAccessToken.enable =
    lib.mkEnableOption "the GitHub token for root's nix, so it can fetch private flake inputs";

  config = lib.mkIf cfg.enable {
    my.github.credential.required = true;

    # hourly upgrades run nix as root, outside any shell that exports NIX_CONFIG,
    # so the token reaches them through nix.conf. kept in its own root-only file:
    # nix.conf itself is world-readable and lands in the store.
    sops.templates."nix-access-tokens.conf" = {
      content = "access-tokens = github.com=${config.sops.placeholder.gh_token}\n";
      owner = "root";
      mode = "0400";
    };

    # nix skips a missing or unreadable !include, so activating this before the
    # template is rendered (or as a user who can't read it) is harmless.
    nix.extraOptions = ''
      !include ${template.path}
    '';
  };
}
