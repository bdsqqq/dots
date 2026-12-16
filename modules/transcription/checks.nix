# flake checks for the transcriber, darwin only: its test suite and the app
# bundle. the macOS CI job builds every darwin check, so a broken app shows up
# there instead of at a host's activation (which never builds the app).
#
# no linux check yet: fetchPnpmDeps' hash differs per platform (optional native
# deps) and x86_64-linux can't be computed from these macs. add it with the hash
# CI reports, or run the suite on lgo-z2e.
{ pkgs, system, lib, ... }:
lib.optionalAttrs (lib.hasSuffix "-darwin" system) {
  transcriber = import ./check.nix { inherit pkgs; };
  transcriber-app = pkgs.callPackage ./app.nix {
    nodejs = pkgs.nodejs_latest;
    # only matters at run time on a host, where it is that host's wrapper.
    engine = "/run/current-system/sw/bin/transcriber";
  };
}
