# a touch doesn't wake this handheld from suspend. the kernel's i2c core lets
# the touchscreen's interrupt wake the system each time the driver binds, so
# this is written again before every suspend rather than once at boot.
{ config, lib, ... }:
{
  options.my.wakeOnTouch = lib.mkOption {
    type = lib.types.bool;
    default = false;
    description = "whether the built-in touchscreen wakes the device; quickshell's wake gate then asks for three taps";
  };

  config.systemd.services.touch-wakeup = {
    description = "Let the touchscreen wake the device, or not";
    wantedBy = [ "sleep.target" ];
    before = [ "sleep.target" ];
    unitConfig.DefaultDependencies = false;
    serviceConfig.Type = "oneshot";
    # a missing touchscreen never holds up the suspend.
    script = ''
      for wakeup in /sys/bus/i2c/devices/i2c-GXTP6933:*/power/wakeup; do
        echo ${if config.my.wakeOnTouch then "enabled" else "disabled"} > "$wakeup" || true
      done
    '';
  };
}
