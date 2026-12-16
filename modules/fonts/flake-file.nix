# licensed fonts live in the private bdsqqq/private-assets repo, read as a
# plain (non-flake) input. root's nix and ci fetch it with a github token
# (../github/nix-access-token.nix, PRIVATE_ASSETS_TOKEN in depot ci).
{
  flake-file.inputs.private-assets = {
    url = "github:bdsqqq/private-assets";
    flake = false;
  };
}
