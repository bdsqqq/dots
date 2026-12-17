# a niri + quickshell session on a host without a display or GPU, so agents can
# develop and screenshot the shell there. docs/DEV.md in modules/quickshell has
# the commands. importing this module turns it on.
#
# niri's tty backend refuses software renderers and its headless backend is
# test-only, so niri runs on its winit backend inside a headless weston. weston
# draws with pixman; niri and quickshell draw with mesa llvmpipe.
{ config, lib, pkgs, inputs, ... }:
let
  system = pkgs.stdenv.hostPlatform.system;
  # the session's output, matching lgo-z2e's panel: 1920x1200 at scale 1.5.
  width = 1920;
  height = 1200;
  scale = 1.5;
  hostSocket = "wayland-headless";

  # niri's winit backend offers linux-dmabuf v3 on llvmpipe; quickshell asks
  # for v4 feedback unconditionally and the compositor kills the connection.
  upstream = inputs.quickshell.packages.${system}.default;
  unwrapped = upstream.unwrapped.overrideAttrs (old: {
    patches = (old.patches or [ ]) ++ [ ./quickshell-dmabuf-v3.patch ];
  });
  quickshell = upstream.overrideAttrs {
    installPhase = ''
      mkdir -p $out
      cp -r ${unwrapped}/* $out
    '';
  };
in
{
  imports = [
    inputs.niri.nixosModules.niri
    ../niri
    ../quickshell
    ../fonts
  ];

  # the shared quickshell wrapper, built on the patched package.
  nixpkgs.overlays = [
    (import ../quickshell/package.nix { quickshell.packages.${system}.default = quickshell; })
  ];

  # mesa (llvmpipe) at /run/opengl-driver.
  hardware.graphics.enable = true;

  # the session runs from boot without a login.
  users.users.${config.my.primaryUser}.linger = true;

  # modules/niri/home.nix reads these.
  home-manager.extraSpecialArgs = {
    inherit inputs;
    hostSystem = system;
  };

  home-manager.users.${config.my.primaryUser} = { lib, ... }: {
    # no touchscreen here.
    systemd.user.services.lisgd-niri.Install.WantedBy = lib.mkForce [ ];

    programs.niri.settings = {
      outputs.winit.scale = scale;
      hotkey-overlay.skip-at-startup = true;
      # niri keeps its parent's WAYLAND_DISPLAY in --session mode only when
      # this is set (niri src/main.rs); don't pass it on to spawned clients.
      environment.WSL_DISTRO_NAME = null;
    };

    systemd.user.services.headless-weston = {
      Unit.Description = "headless weston hosting the niri session";
      Service = {
        ExecStart = lib.concatStringsSep " " [
          "${pkgs.weston}/bin/weston"
          "--backend=headless"
          "--renderer=pixman"
          "--width=${toString width}"
          "--height=${toString height}"
          "--shell=kiosk"
          "--idle-time=0"
          "--socket=${hostSocket}"
          # ready only once the socket exists, so niri doesn't race it.
          "--modules=systemd-notify.so"
        ];
        Type = "notify";
        Restart = "on-failure";
      };
    };

    # like niri's own niri.service, but nested: --session imports
    # WAYLAND_DISPLAY and NIRI_SOCKET into the user manager and starts
    # graphical-session.target, which starts quickshell.
    systemd.user.services.niri-headless = {
      Unit = {
        Description = "niri on a headless weston output";
        BindsTo = [ "headless-weston.service" "graphical-session.target" ];
        After = [ "headless-weston.service" ];
        Before = [ "graphical-session.target" ];
        Wants = [ "graphical-session-pre.target" ];
      };
      Service = {
        Type = "notify";
        Environment = [
          "WAYLAND_DISPLAY=${hostSocket}"
          "WSL_DISTRO_NAME=headless"
        ];
        ExecStart = "${config.programs.niri.package}/bin/niri --session";
        Restart = "on-failure";
        RestartSec = 2;
      };
      Install.WantedBy = [ "default.target" ];
    };

    # follow niri across restarts instead of keeping a dead socket.
    systemd.user.services.quickshell.Unit = {
      After = [ "niri-headless.service" ];
      BindsTo = [ "niri-headless.service" ];
    };

    home.packages = [ pkgs.grim ];
  };
}
