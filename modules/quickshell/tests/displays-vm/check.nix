# the displays feature end to end in a VM: real niri on vkms connectors,
# real drm hotplug uevents (vkms configfs connector status), the real shell
# from this tree. x86_64-linux only (needs kvm). see ./test.nix.
{ pkgs, system, lib, self, ... }:
lib.optionalAttrs (system == "x86_64-linux") {
  quickshell-displays-vm = import ./test.nix { inherit pkgs lib self; };
  # keep awake on the same machine: real logind, real niri.
  quickshell-awake-vm = import ./test.nix {
    inherit pkgs lib self;
    name = "quickshell-awake-vm";
    script = builtins.readFile ../awake-vm/test.py;
    # it suspends, which virtio-fs refuses: no shared directories.
    extraConfig.virtualisation = {
      useNixStoreImage = true;
      sharedDirectories = lib.mkForce { };
    };
  };
}
