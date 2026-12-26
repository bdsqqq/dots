# platform inputs: the ones several hosts or the flake wiring itself need.
# a feature or host owns its other inputs in its own flake-file.nix (modules/*/, hosts/*/).
# `nix run .#write-flake` regenerates flake.nix from every flake-file.nix.
{
  flake-file.description = "Multi-system nix configuration with enhanced foundation";

  flake-file.inputs = {
    flake-file.url = "github:denful/flake-file";

    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    nixpkgs-node.url = "github:NixOS/nixpkgs/d1902e13fdb141e98181f6c361e7f193620777e9";

    flake-parts.url = "github:hercules-ci/flake-parts";

    nix-darwin.url = "github:nix-darwin/nix-darwin/master";
    nix-darwin.inputs.nixpkgs.follows = "nixpkgs";

    home-manager.url = "github:nix-community/home-manager";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";

    sops-nix.url = "github:Mic92/sops-nix";
    sops-nix.inputs.nixpkgs.follows = "nixpkgs";

    # lgo-z2e and htz-relay
    stylix = {
      url = "github:danth/stylix";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # htz-lab and htz-xfs-lab
    disko.url = "github:nix-community/disko";
    disko.inputs.nixpkgs.follows = "nixpkgs";
  };
}
