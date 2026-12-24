# what ./test.py needs beside ../displays-vm/test.nix's machine and
# ../record-vm/machine.nix: niri started as lgo-z2e's session starts it, from
# lgo-z2e's own ../../../niri/lgo-z2e.kdl, here a file the test can change.
{ z2e }:
{ config, pkgs, ... }:
let
  session = pkgs.writeText "session.kdl" (
    builtins.replaceStrings [ "/home/bdsqqq/" ] [ "/home/tester/" ]
      (builtins.readFile ../../../niri/lgo-z2e.kdl)
  );
in
{
  imports = [ ../record-vm/machine.nix ];
  # for ./cast.py.
  environment.etc."gst-plugins".text =
    pkgs.lib.makeSearchPathOutput "lib" "lib/gstreamer-1.0" [ pkgs.gst_all_1.gstreamer.out pkgs.gst_all_1.gst-plugins-base pkgs.gst_all_1.gst-plugins-good pkgs.pipewire ];
  # the unit is the package's, so lgo-z2e's part must stay a drop-in, and an
  # activation must leave the running session alone.
  assertions = [{
    assertion =
      let unit = z2e.config.systemd.user.services.niri; in
      unit.serviceConfig ? ExecStartPre && unit.serviceConfig ? EnvironmentFile
      && !(unit.environment ? PATH) && !unit.restartIfChanged && unit.overrideStrategy == "asDropin";
    message = "lgo-z2e's niri.service doesn't safely start from the self-capture config";
  }];
  systemd.user.services.niri.serviceConfig = import ../../../niri/session-config.nix {
    inherit pkgs;
    niri = config.programs.niri.package;
    config = "/home/tester/.config/niri/session.kdl";
  };
  systemd.services.qs-capture-setup = {
    after = [ "qs-displays-setup.service" ];
    requires = [ "qs-displays-setup.service" ];
    before = [ "greetd.service" ];
    requiredBy = [ "greetd.service" ];
    path = [ pkgs.python3 pkgs.coreutils ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
    script = ''
      cd /home/tester/.config
      # one file, as home.nix writes it: the shell reads no include but the session's.
      sed -i -e '/^include "glass.kdl"$/{r niri/glass.kdl' -e 'd}' niri/config.kdl
      cat ${./secret.kdl} >> niri/config.kdl
      install -m 644 ${session} niri/session.kdl
      python3 ${./mark.py} quickshell/primitives/GlassBackdrop.qml
      cp -r quickshell quickshell-second
      chown -R tester:users .
    '';
  };
}
