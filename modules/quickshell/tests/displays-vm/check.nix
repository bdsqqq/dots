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
  # the wake gate on the same machine: real suspends, ended by qemu's own
  # keyboard and power button.
  quickshell-wake-vm = import ./test.nix {
    inherit pkgs lib self;
    name = "quickshell-wake-vm";
    # STRICT = False to get the stills and logs of a run that fails.
    script = "STRICT = True\n" + builtins.readFile ../wake-vm/test.py;
    extraPackages = [ pkgs.python3 pkgs.libnotify ];
    # virtio-fs refuses to suspend, and niri owns the power button as on lgo-z2e.
    extraConfig = {
      # the kernel lets a ps/2 keyboard wake it only where s2idle is the
      # default, as on lgo-z2e; a virtio one never does.
      boot.kernelParams = [ "mem_sleep_default=s2idle" ];
      virtualisation.qemu.virtioKeyboard = false;
      services.logind.settings.Login.HandlePowerKey = "ignore";
      environment.etc."touchd.py".source = ../edge-vm/touchd.py;
      environment.etc."plug.py".source = ../wake-vm/plug.py;
      virtualisation = {
        useNixStoreImage = true;
        sharedDirectories = lib.mkForce { };
      };
    };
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
