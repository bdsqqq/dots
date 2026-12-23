# the displays feature end to end in a VM: real niri on vkms connectors,
# real drm hotplug uevents (vkms configfs connector status), the real shell
# from this tree. x86_64-linux only (needs kvm). see ./test.nix.
{ pkgs, system, lib, self, ... }:
lib.optionalAttrs (system == "x86_64-linux") {
  quickshell-displays-vm = import ./test.nix { inherit pkgs lib self; };
  # night shift on the same machine: the ramp the kernel holds (libdrm's
  # modetest) against what the shell says.
  quickshell-night-vm = import ./test.nix {
    inherit pkgs lib self;
    name = "quickshell-night-vm";
    rules = ../night-vm/displays.json;
    # STRICT = False to get the stills and logs of a run that fails.
    script = "STRICT = True\n" + builtins.readFile ../night-vm/test.py;
    extraPackages = [ pkgs.libdrm.bin pkgs.wl-gammarelay-rs pkgs.dbus ];
  };
  # auto-rotate and auto-brightness on the same machine: the real
  # monitor-sensor and brightnessctl, a sensor daemon and a backlight we drive.
  quickshell-sensors-vm = import ./test.nix {
    inherit pkgs lib self;
    name = "quickshell-sensors-vm";
    rules = ../night-vm/displays.json;
    # STRICT = False to get the stills and logs of a run that fails.
    script = "STRICT = True\n" + builtins.readFile ../sensors-vm/test.py;
    extraPackages = [ pkgs.brightnessctl ];
    extraConfig = ../sensors-vm/sensors.nix;
  };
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
