# the displays vertical end to end, without a monitor: a NixOS VM booting
# lgo-z2e's kernel, vkms with three connectors whose connection status the
# test flips through configfs (each write is a real drm hotplug uevent),
# lgo-z2e's niri on the tty backend, and the shell from this tree
# (modules/quickshell) under lgo-z2e's quickshell build. ./test.py drives it.
#
# two VM-only patches, both failing the build if the code they patch moves:
# - niri skips software EGL devices (src/backend/tty.rs, "software EGL
#   renderers are skipped"); vkms has no GPU, so mesa's kms_swrast is all
#   there is.
# - the shell decides "built-in" by connector name (verticals/displays.ts
#   isBuiltinName: eDP/LVDS/DSI); Virtual-1 stands in for the panel.
#
# run: nix build -L .#checks.x86_64-linux.quickshell-displays-vm
# $out: results.txt, quickshell.log, niri.log, rec-*.{mp4,gif}.
{ pkgs, lib, self }:
let
  z2e = self.nixosConfigurations.lgo-z2e;
  zpkgs = z2e.pkgs;
  quickshell = zpkgs.quickshellWrapped;
  niri = z2e.config.programs.niri.package.overrideAttrs (old: {
    postPatch = (old.postPatch or "") + ''
      substituteInPlace src/backend/tty.rs \
        --replace-fail '!egl_device.is_software(),' 'true || !egl_device.is_software(),'
    '';
    doCheck = false;
  });

  shellTree = pkgs.runCommand "quickshell-tree-vm" { } ''
    cp -r ${self + "/modules/quickshell"} $out
    chmod -R u+w $out
    substituteInPlace $out/verticals/Logic.js \
      --replace-fail 'const isBuiltinName = (name) => /^(eDP|LVDS|DSI)-/.test(name);' \
                     'const isBuiltinName = (name) => /^(eDP-|LVDS-|DSI-|Virtual-1$)/.test(name);'
  '';

  niriConfig = pkgs.replaceVars ./config.kdl { qs = "${quickshell}/bin/qs"; };

  script = name: pkgs.writeShellScriptBin name (builtins.readFile (./. + "/${name}.sh"));
  tools = map script [ "as-user" "record" "encode" "poll" ];
  setup = script "setup";
  vkmsSetup = ./vkms-setup.sh;
in
pkgs.testers.runNixOSTest {
  name = "quickshell-displays-vm";

  nodes.machine = { config, ... }: {
    virtualisation = {
      cores = 6;
      memorySize = 4096;
      graphics = false;
      # only vkms is a drm device: no bochs card next to it.
      qemu.options = [ "-vga none" ];
    };
    boot.kernelPackages = z2e.config.boot.kernelPackages;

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

    # vkms and the user's files before the session.
    systemd.services.qs-displays-setup = {
      wantedBy = [ "multi-user.target" ];
      before = [ "greetd.service" ];
      requiredBy = [ "greetd.service" ];
      path = [ pkgs.bash pkgs.kmod pkgs.util-linux pkgs.coreutils config.systemd.package ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = "${setup}/bin/setup ${vkmsSetup} ${shellTree} ${./displays.json} ${niriConfig} ${./glass.kdl}";
      };
    };

    # as modules/quickshell/default.nix runs it.
    systemd.user.services.quickshell = {
      description = "Quickshell (displays VM test)";
      after = [ "graphical-session.target" ];
      partOf = [ "graphical-session.target" ];
      wantedBy = [ "graphical-session.target" ];
      path = [ "/run/current-system/sw" ];
      serviceConfig = {
        ExecStart = "${quickshell}/bin/quickshell";
        Restart = "on-failure";
        RestartSec = 2;
      };
    };

    environment.systemPackages = tools ++ [
      quickshell
      pkgs.grim
      pkgs.jq
      pkgs.ffmpeg-headless
      pkgs.procps
    ];
  };

  # STRICT = False: XFAILs aside, a FAIL is reported in results.txt rather
  # than failing the build, so one run reports every scenario.
  skipTypeCheck = true;
  testScript = "STRICT = False\n" + builtins.readFile ./test.py;
}
