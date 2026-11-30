# modules/nix/unstable.nix overlays this as `pkgs.unstable`.
{
  flake-file.inputs.nixpkgs-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";
}
