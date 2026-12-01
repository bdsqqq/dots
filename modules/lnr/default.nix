# lnr, the Linear CLI. its flake input is declared in ./flake-file.nix.
{ inputs, hostSystem, ... }:
{
  home-manager.users.bdsqqq.home.packages = [ inputs.lnr.packages.${hostSystem}.default ];
}
