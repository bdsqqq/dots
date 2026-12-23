# a touch doesn't wake this handheld from suspend. the kernel's i2c core lets
# the touchscreen's interrupt wake the system each time the driver binds, so
# this is written again before every suspend rather than once at boot.
{
  systemd.services.touch-wakeup = {
    description = "Keep the touchscreen from waking the device";
    wantedBy = [ "sleep.target" ];
    before = [ "sleep.target" ];
    unitConfig.DefaultDependencies = false;
    serviceConfig.Type = "oneshot";
    # a missing touchscreen never holds up the suspend.
    script = ''
      for wakeup in /sys/bus/i2c/devices/i2c-GXTP6933:*/power/wakeup; do
        echo disabled > "$wakeup" || true
      done
    '';
  };
}
