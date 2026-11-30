{
  flake-file.inputs.lnr = {
    url = "github:bdsqqq/lnr";
    inputs.nixpkgs.follows = "nixpkgs";
  };
}
