{
  flake-file.inputs.quickshell = {
    url = "github:quickshell-mirror/quickshell";
    inputs.nixpkgs.follows = "nixpkgs";
  };
}
