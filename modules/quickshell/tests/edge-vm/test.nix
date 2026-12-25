# the shell's edge strips (../../EdgeStrips.qml) under real touches: a
# uinput touchscreen inside a VM, read by lgo-z2e's niri on the tty backend
# and by lisgd at once. a nested niri can't be touched,
# and a uinput device on a real host would touch its live session.
#
# what it pins: niri and Qt keep a touch with the 8px surface it landed on
# after it leaves (legacy center in every rotation). test.py opts in to shell
# navigation in normal orientation, alongside the four lisgd fallbacks and
# a three-finger move. we sample the center's slide, mapped layers and niri
# state, not pixels, continuous animation or pop vs retract (../edge-qt).
# the VM pairs the two modes itself; this doesn't test host activation.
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
  # pair the opt-in in test.py with the host's real wrapper minus its one-finger
  # niri commands. otherwise lisgd alone could make a broken shell pass.
  hostLisgd = lib.findFirst (p: lib.getName p == "lisgd-niri") (throw "no lisgd-niri in lgo-z2e's home")
    z2e.config.home-manager.users.bdsqqq.home.packages;
  lisgd = hostLisgd.overrideAttrs (old: {
    text = lib.concatStringsSep "\n" (lib.filter
      (line: !(lib.hasInfix "-g '1," line && lib.hasInfix "niri msg action" line))
      (lib.splitString "\n" old.text));
  });
  # niri can report the mapped window but not whether the center inside
  # actually follows the finger. add a read-only probe to the VM's shell only.
  shellTree = pkgs.runCommand "quickshell-edge-tree-vm" { } ''
    cp -r ${self + "/modules/quickshell"} "$out"
    chmod -R u+w "$out"
    substituteInPlace "$out/shell.qml" --replace-fail 'target: "edge"' 'target: "edge"
        function heldCenter(): int {
            const slide = root.centerOn(Quickshell.screens[0]).slide
            return slide.holder === "strip" ? Math.round(1000 * slide.position) : -1
        }'
  '';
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
        ExecStart = "${setup} ${../displays-vm/vkms-setup.sh} ${shellTree} ${../displays-vm/displays.json} ${./config.kdl} ${../displays-vm/glass.kdl}";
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

    environment.systemPackages = [ asUser quickshell hostLisgd ];
    environment.etc."edge-lisgd".source = "${lisgd}/bin/lisgd-niri";
    environment.etc."edge-window.qml".source = ./window.qml;
  };

  skipTypeCheck = true;
  testScript = builtins.readFile ./test.py;
}
