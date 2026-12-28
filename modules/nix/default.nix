{ config, pkgs, lib, ... }:

{
  imports = [ ./auto-upgrade.nix ];

  # Common Nix settings
  nix = {
    package = pkgs.nixVersions.latest;
    settings = {
      experimental-features = [ "nix-command" "flakes" ];
      # keeping these stops gc from collecting build inputs, which piled up to tens of GB.
      keep-outputs = false;
      keep-derivations = false;
      # Binary caches
      substituters =
        [ "https://cache.nixos.org/" "https://nix-community.cachix.org" ];
      trusted-public-keys = [
        "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
        "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
      ];
    };
    optimise.automatic = true;
    gc = {
      automatic = lib.mkDefault true;
      # Macs keep only each scanned profile's current generation; hourly upgrades otherwise pile up.
      options = lib.mkDefault (if pkgs.stdenv.hostPlatform.isDarwin then "--delete-old" else "--delete-older-than 3d");
    } // lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin {
      interval = lib.mkDefault {
        Hour = 3;
        Minute = 15;
      };
    };
  };
}
