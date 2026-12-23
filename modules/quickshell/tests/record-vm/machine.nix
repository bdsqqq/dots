# what ./test.py needs beside ../displays-vm/test.nix's machine.
{ lib, ... }:
{
  # its nodes are made by the test: no sound card, no real microphone.
  services.pipewire = {
    enable = true;
    alsa.enable = true;
    pulse.enable = true;
    wireplumber.enable = true;
  };
  security.rtkit.enable = lib.mkForce false;
  boot.kernelModules = [ "uinput" ];
  # where cleanshot-niri writes, in the VM's own disk.
  systemd.tmpfiles.rules = [
    "d /home/bdsqqq 0755 tester users"
    "d /home/bdsqqq/commonplace 0755 tester users"
    "d /home/bdsqqq/commonplace/01_files 0755 tester users"
    "d /home/bdsqqq/commonplace/01_files/_utilities 0755 tester users"
    "d /home/bdsqqq/commonplace/01_files/_utilities/screenshots 0755 tester users"
  ];
}
