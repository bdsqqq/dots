{ lib, pkgs, hostSystem ? null, ... }:

if !(lib.hasInfix "linux" hostSystem) then
  { }
else {
  hardware.bluetooth = {
    enable = true;
    powerOnBoot = true;
    settings = {
      General = {
        Experimental = true;
        ClassicBondedOnly = false;
      };
    };
  };

  boot.kernelModules = [ "hid_playstation" ];

  # bluetooth input devices (gamepads, mice, keyboards) can wake the system.
  services.udev.packages = [
    (pkgs.writeTextDir "lib/udev/rules.d/90-bluetooth-wake.rules"
      (builtins.replaceStrings [ "/bin/sh" ] [ "${pkgs.bash}/bin/sh" ]
        (builtins.readFile ./wake.rules)))
  ];
}

