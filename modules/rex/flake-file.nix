{
  flake-file.inputs.rex = {
    url = "https://pkgs.superlogical.com/rex/nix/snapshot.tar.gz";
    inputs.nixpkgs.follows = "nixpkgs";
  };
}
