# the volume buttons end to end: qemu's PS/2 keyboard sits where lgo-z2e's
# buttons do (i8042), niri has lgo-z2e's two binds, and the volume is a
# PipeWire of the VM's own. ./vm.py turns the output and presses the keys.
#
# not lgo-z2e's: the output is vkms's Virtual-1, so the program is built to
# call that the built-in; and niri takes a software renderer
# (../../quickshell/tests/displays-vm/test.nix has the same patch).
#
# run: nix build -L .#checks.x86_64-linux.niri-volume-key-vm
{ pkgs, lib, self }:
let
  z2e = self.nixosConfigurations.lgo-z2e;
  niri = z2e.config.programs.niri.package.overrideAttrs (old: {
    postPatch = (old.postPatch or "") + ''
      substituteInPlace src/backend/tty.rs \
        --replace-fail '!egl_device.is_software(),' 'true || !egl_device.is_software(),'
    '';
    doCheck = false;
  });
  volumeKey = pkgs.callPackage ./package.nix { builtin = "Virtual-"; };
  hostConfig = z2e.config.home-manager.users.bdsqqq.xdg.configFile.niri-config.source;
  config = pkgs.runCommand "volume-key-vm.kdl" { } ''
    {
      echo 'binds {'
      grep -E '^ *XF86Audio(Raise|Lower)Volume ' ${hostConfig} | sed -E 's|/nix/store/[^"]*/niri-volume-key|${lib.getExe volumeKey}|'
      echo '}'
    } > $out
    test "$(grep -c '${lib.getExe volumeKey}' $out)" = 2
    cat $out
  '';
in
pkgs.testers.runNixOSTest {
  name = "niri-volume-key-vm";

  nodes.machine = {
    virtualisation = {
      cores = 4;
      memorySize = 2048;
      graphics = false;
      qemu.options = [ "-vga none" ];
    };
    boot.kernelPackages = z2e.config.boot.kernelPackages;
    boot.kernelModules = [ "vkms" "uinput" ];
    # qemu types on its virtio keyboard once a driver binds it, else on PS/2.
    boot.blacklistedKernelModules = [ "virtio_input" ];
    hardware.graphics.enable = true;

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
    systemd.tmpfiles.rules = [
      "d /home/tester/.config 0755 tester users"
      "d /home/tester/.config/niri 0755 tester users"
      "C /home/tester/.config/niri/config.kdl 0644 tester users - ${config}"
    ];

    services.pipewire = {
      enable = true;
      wireplumber.enable = true;
      extraConfig.pipewire."10-sink"."context.objects" = [{
        factory = "adapter";
        args = {
          "factory.name" = "support.null-audio-sink";
          "node.name" = "test-sink";
          "media.class" = "Audio/Sink";
          "audio.position" = "FL,FR";
        };
      }];
    };

    environment.systemPackages = [
      volumeKey
      (pkgs.writeShellScriptBin "as-user" (builtins.readFile ../../quickshell/tests/displays-vm/as-user.sh))
      (pkgs.python3.withPackages (p: [ p.evdev ]))
    ];
    environment.etc."keyboard.py".source = ./keyboard.py;
    environment.etc."bench.py".source = ./bench.py;
  };

  skipTypeCheck = true;
  testScript = builtins.readFile ./vm.py;
}
