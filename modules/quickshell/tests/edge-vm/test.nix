# the shell's right edge strip (../../EdgeStrips.qml) under real touches: a
# uinput touchscreen inside a VM, read by lgo-z2e's niri on the tty backend
# and by its lisgd at once, as on the device. a nested niri can't be touched,
# and a uinput device on a real host would touch its live session.
#
# what it pins: niri and Qt keep a touch with the 8px surface it landed on
# after it leaves, in every rotation; one finger opens the center once though
# lisgd reports it too; vertical edge swipes stay lisgd's.
#
# the VM and its niri patch (software EGL) are ../displays-vm's.
#
# run: nix build -L .#checks.x86_64-linux.quickshell-edge-vm
{ pkgs, lib, self }:
let
  z2e = self.nixosConfigurations.lgo-z2e;
  quickshell = z2e.pkgs.quickshellWrapped;
  niri = z2e.config.programs.niri.package.overrideAttrs (old: {
    postPatch = (old.postPatch or "") + ''
      substituteInPlace src/backend/tty.rs \
        --replace-fail '!egl_device.is_software(),' 'true || !egl_device.is_software(),'
    '';
    doCheck = false;
  });
  # the gestures as lgo-z2e runs them.
  lisgd = lib.findFirst (p: lib.getName p == "lisgd-niri") (throw "no lisgd-niri in lgo-z2e's home")
    z2e.config.home-manager.users.bdsqqq.home.packages;
  asUser = pkgs.writeShellScriptBin "as-user" (builtins.readFile ../displays-vm/as-user.sh);
  setup = pkgs.writeShellScript "setup" (builtins.readFile ../displays-vm/setup.sh);
in
pkgs.testers.runNixOSTest {
  name = "quickshell-edge-vm";

  nodes.machine = { config, ... }: {
    virtualisation = {
      cores = 6;
      memorySize = 4096;
      graphics = false;
      qemu.options = [ "-vga none" ];
    };
    boot.kernelPackages = z2e.config.boot.kernelPackages;
    boot.kernelModules = [ "uinput" ];
    hardware.graphics.enable = true;
    fonts.enableDefaultPackages = true;

    users.users.tester = {
      isNormalUser = true;
      uid = 1000;
      extraGroups = [ "video" "input" ];
    };
    programs.niri = {
      enable = true;
      package = niri;
    };
    services.greetd = {
      enable = true;
      settings = {
        default_session.command = "${pkgs.greetd}/bin/agreety --cmd niri-session";
        initial_session = {
          user = "tester";
          command = "niri-session";
        };
      };
    };

    systemd.services.qs-edge-setup = {
      wantedBy = [ "multi-user.target" ];
      before = [ "greetd.service" ];
      requiredBy = [ "greetd.service" ];
      path = [ pkgs.bash pkgs.kmod pkgs.util-linux pkgs.coreutils config.systemd.package ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = "${setup} ${../displays-vm/vkms-setup.sh} ${self + "/modules/quickshell"} ${../displays-vm/displays.json} ${./config.kdl} ${../displays-vm/glass.kdl}";
      };
    };
    systemd.services.touchd = {
      wantedBy = [ "multi-user.target" ];
      serviceConfig.ExecStart = "${pkgs.python3}/bin/python3 ${./touchd.py} /run/touch";
    };
    systemd.user.services.quickshell = {
      after = [ "graphical-session.target" ];
      partOf = [ "graphical-session.target" ];
      wantedBy = [ "graphical-session.target" ];
      path = [ "/run/current-system/sw" ];
      serviceConfig.ExecStart = "${quickshell}/bin/quickshell";
    };

    environment.systemPackages = [ asUser quickshell lisgd ];
    environment.etc."edge-window.qml".source = ./window.qml;
  };

  skipTypeCheck = true;
  testScript = builtins.readFile ./test.py;
}
