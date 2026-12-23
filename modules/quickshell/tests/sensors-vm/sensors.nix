# the sensor daemon and the backlight the VM lacks: ./proxy.py on the system
# bus, and a tmpfs where the kernel keeps backlights.
{ pkgs, ... }:
{
  services.dbus.packages = [
    (pkgs.writeTextDir "share/dbus-1/system.d/net.hadess.SensorProxy.conf" ''
      <!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
      <busconfig>
        <policy user="root"><allow own="net.hadess.SensorProxy"/></policy>
        <policy context="default"><allow send_destination="net.hadess.SensorProxy"/></policy>
      </busconfig>
    '')
  ];
  systemd.services.sensor-proxy = {
    wantedBy = [ "multi-user.target" ];
    before = [ "greetd.service" ];
    serviceConfig = {
      Type = "dbus";
      BusName = "net.hadess.SensorProxy";
      ExecStart = "${pkgs.python3.withPackages (p: [ p.dbus-python p.pygobject3 ])}/bin/python3 ${./proxy.py}";
    };
  };
  systemd.services.test-backlight = {
    wantedBy = [ "multi-user.target" ];
    before = [ "greetd.service" ];
    requiredBy = [ "greetd.service" ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
    path = [ pkgs.util-linux ];
    script = ''
      mount -t tmpfs none /sys/class/backlight
      mkdir /sys/class/backlight/test_bl
      cd /sys/class/backlight/test_bl
      echo 1000 > max_brightness
      echo 700 > brightness
      echo 700 > actual_brightness
      chmod 666 brightness
    '';
  };
  environment.etc."window.qml".source = ../edge-vm/window.qml;
}
