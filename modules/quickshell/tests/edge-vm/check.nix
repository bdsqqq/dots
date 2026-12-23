# the right edge strip with a real touchscreen: x86_64-linux only (needs kvm).
# see ./test.nix.
{ pkgs, system, lib, self, ... }:
lib.optionalAttrs (system == "x86_64-linux") {
  quickshell-edge-vm = import ./test.nix { inherit pkgs lib self; };
}
