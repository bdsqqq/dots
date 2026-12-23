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
  # what the shell asks about recordings (../../verticals/RecordProvider.qml);
  # `record-fake <phase>` is the test's. a real one: ../record-vm.
  environment.systemPackages = [
    (pkgs.writeShellScriptBin "cleanshot-niri" ''
      dir="$XDG_RUNTIME_DIR/cleanshot-niri"
      mkdir -p "$dir"
      [ -e "$dir/changed" ] || : > "$dir/changed"
      [ "$1" = record-state ] || exit 1
      printf '{"phase":"%s","since":1,"path":"/tmp/a.mp4","output":"Virtual-1","sound":"silent","last":null}\n' "$(cat "$dir/phase" 2>/dev/null || echo off)"
    '')
    (pkgs.writeShellScriptBin "record-fake" ''
      dir="$XDG_RUNTIME_DIR/cleanshot-niri"
      echo "$1" > "$dir/phase"
      echo >> "$dir/changed"
    '')
  ];
  environment.etc."window.qml".source = ../edge-vm/window.qml;
}
