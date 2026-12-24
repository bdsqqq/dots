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
  # screen recording on the same machine, with its own PipeWire, user manager
  # and microphone: whatever is recorded, the microphone's tone is never in it.
  quickshell-record-vm = import ./test.nix {
    inherit pkgs lib self;
    name = "quickshell-record-vm";
    rules = ../night-vm/displays.json;
    script = "STRICT = True\nHELPERS = \"${../record-vm}\"\n" + builtins.readFile ../record-vm/test.py;
    extraPackages =
      let z2e = self.nixosConfigurations.lgo-z2e;
      in [
        # what the keybind runs.
        (z2e.pkgs.callPackage ../../../niri/cleanshot-niri.nix { niri = z2e.config.programs.niri.package; })
        pkgs.pipewire
        pkgs.wireplumber
        (pkgs.python3.withPackages (p: [ p.evdev ]))
      ];
    extraConfig = ../record-vm/machine.nix;
  };
  # the shell's panels in recordings and screenshots, and never in their own glass.
  quickshell-capture-vm =
    let z2e = self.nixosConfigurations.lgo-z2e; in
    import ./test.nix {
      inherit pkgs lib self;
      name = "quickshell-capture-vm";
      rules = ../night-vm/displays.json;
      # STRICT = False to get the stills and logs of a run that fails.
      script = "STRICT = True\nHELPERS = \"${../capture-vm}\"\n" + builtins.readFile ../capture-vm/test.py;
      extraPackages = [
        (z2e.pkgs.callPackage ../../../niri/cleanshot-niri.nix { niri = z2e.config.programs.niri.package; })
        pkgs.foot
        pkgs.libnotify
        (pkgs.python3.withPackages (p: [ p.numpy p.pillow p.dbus-python p.pygobject3 ]))
        pkgs.gst_all_1.gstreamer
      ];
      extraConfig = import ../capture-vm/machine.nix { inherit z2e; };
    };
  # tailscale and syncthing on the same machine: real daemons, no network.
  quickshell-sync-vm = import ./test.nix {
    inherit pkgs lib self;
    name = "quickshell-sync-vm";
    script = builtins.readFile ../sync-vm/test.py;
    extraPackages = [ pkgs.curl pkgs.syncthing pkgs.socat ];
    extraConfig.services.tailscale.enable = true;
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
