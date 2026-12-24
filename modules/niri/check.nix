# niri as lgo-z2e runs it: its own test suite with our patches, and input with
# the monitors off against real logind and real suspends. x86_64-linux only
# (needs kvm).
{ pkgs, system, lib, self, ... }:
let
  vm = name: script: import ../quickshell/tests/displays-vm/test.nix {
    inherit pkgs lib self name;
    script = builtins.readFile ./monitors-off-vm.py + builtins.readFile script;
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
in
lib.optionalAttrs (system == "x86_64-linux") {
  # the package's check phase is niri's `cargo test`.
  niri-package = self.nixosConfigurations.lgo-z2e.config.programs.niri.package;
  niri-power-vm = vm "niri-power-vm" ./power-vm.py;
  niri-wake-vm = vm "niri-wake-vm" ./wake-vm.py;
}
