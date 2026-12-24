# niri as lgo-z2e runs it: its own test suite with our patches, and the power
# button against real logind and real suspends. x86_64-linux only (needs kvm).
{ pkgs, system, lib, self, ... }:
lib.optionalAttrs (system == "x86_64-linux") {
  # the package's check phase is niri's `cargo test`.
  niri-package = self.nixosConfigurations.lgo-z2e.config.programs.niri.package;

  niri-power-vm = import ../quickshell/tests/displays-vm/test.nix {
    inherit pkgs lib self;
    name = "niri-power-vm";
    script = builtins.readFile ./power-vm.py;
    extraPackages = [ pkgs.python3 ];
    # it suspends, which virtio-fs refuses: no shared directories.
    extraConfig = {
      boot.kernelParams = [ "mem_sleep_default=s2idle" ];
      environment.etc."touchd.py".source = ../quickshell/tests/edge-vm/touchd.py;
      virtualisation = {
        useNixStoreImage = true;
        sharedDirectories = lib.mkForce { };
      };
    };
  };
}
