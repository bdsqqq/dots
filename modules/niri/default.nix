{ lib, config, pkgs, inputs ? { }, ... }: {
  programs.niri.enable = true;
  # nixpkgs's niri recipe, rebuilt from the pinned `niri-unstable` source: the
  # niri-flake builder still requires removed libdisplay-info 0.2 packaging, and
  # main carries `block-out-from "screen-capture" kind="hide"` (niri-wm/niri#4800),
  # which quickshell's live glass needs (modules/quickshell/docs/DESIGN.md).
  # main builds against libdisplay-info 0.4. drop the override once a release
  # with #4800 lands in nixpkgs. without the input (package.test.ts), plain pkgs.niri.
  programs.niri.package =
    if inputs ? niri-unstable then
      let src = inputs.niri-unstable; in
      (pkgs.niri.override { libdisplay-info_0_3 = pkgs.libdisplay-info; }).overrideAttrs (old: {
        version = "26.04-unstable-${src.shortRev}";
        inherit src;
        cargoDeps = pkgs.rustPlatform.importCargoLock {
          lockFile = "${src}/Cargo.lock";
          allowBuiltinFetchGit = true;
          # upstream dropped this commit from main, and builtin fetchGit only finds
          # commits reachable from a ref. fetchgit can still get it by sha. niri uses
          # the crates.io release since 533214c03; drop this when the pin passes it.
          outputHashes."libdisplay-info-0.3.0" = "sha256-aP/ZTATArRJDxAf8vXTVBh+UFQTVungUYXk5ifr70rI=";
        };
        env = old.env // { NIRI_BUILD_COMMIT = src.shortRev; };
        # `niri --version` prints "26.04 (<rev>)", not the nix version.
        preVersionCheck = ''version="26.04 (${src.shortRev})"'';
      } // lib.optionalAttrs (config.networking.hostName == "lgo-z2e") {
        # only here: another niri is another ExecStart, and htz-lab's activation
        # restarts niri-headless, and its session, for one.
        patches = (old.patches or [ ]) ++ [ ./niri-self-capture.patch ];
      })
    else pkgs.niri;

  # the shell's panels in recordings and screenshots: hidden only from its own
  # captures, which its glass refracts. a niri without ./niri-self-capture.patch
  # rejects a config with that rule, and the one running during an activation is
  # that niri, watching ~/.config/niri/config.kdl. so the rule is in a file of its
  # own, which only a niri started by this generation's niri.service reads: the
  # panels appear from the next login on. notifications are then recorded too.
  environment.etc."niri/self-capture.kdl" = lib.mkIf (config.networking.hostName == "lgo-z2e") {
    text = ''
      include "/home/bdsqqq/.config/niri/config.kdl"

      // after home.nix's rule, so it wins.
      layer-rule {
          match namespace="^quickshell-(bar|notifications|notification-center|overlay-host|control-center|launcher)$"

          block-out-from "self-capture" kind="hide"
      }
    '';
  };
  systemd.user.services.niri = lib.mkIf (config.networking.hostName == "lgo-z2e") {
    environment.NIRI_CONFIG = "/etc/niri/self-capture.kdl";
    # as nixpkgs's niri module, which niri-flake's replaces: an activation must
    # not restart the session, nor NixOS's default PATH replace niri-session's.
    restartIfChanged = false;
    enableDefaultPath = false;
    # the unit itself is the package's, from the system profile: without this,
    # NixOS writes a whole niri.service with no ExecStart, and it wins.
    overrideStrategy = "asDropin";
  };
  programs.dconf.enable = true;

  boot.kernelModules = lib.mkIf (config.networking.hostName == "lgo-z2e") [ "uinput" ];
  services.udev.extraRules = lib.mkIf (config.networking.hostName == "lgo-z2e") ''
    KERNEL=="uinput", MODE="0660", GROUP="input", OPTIONS+="static_node=uinput"
  '';

  # portal setup for niri session (config is per-desktop, not global)
  xdg.portal = {
    enable = true;
    xdgOpenUsePortal = true;
    extraPortals = [
      pkgs.xdg-desktop-portal-gnome
      pkgs.xdg-desktop-portal-gtk
      pkgs.xdg-desktop-portal-termfilechooser
    ];
    config = {
      niri = {
        default = [ "gnome" "gtk" ];
        "org.freedesktop.impl.portal.FileChooser" = [ "termfilechooser" ];
        "org.freedesktop.impl.portal.Settings" = [ "gtk" ];
      };
    };
  };

  # XDG_CURRENT_DESKTOP is set by the session desktop file when niri starts

  environment.etc."wallpaper.jpg".source = ./wallpaper.jpg;

  home-manager.users.bdsqqq = { config, pkgs, lib, ... }:
    let
      yaziFileChooser = pkgs.writeShellScript "yazi-file-chooser" ''
        set -eu

        multiple="$1"
        directory="$2"
        save="$3"
        path="$4"
        out="$5"

        if [ "$save" = "1" ]; then
          set -- --chooser-file="$out" "$path"
        elif [ "$directory" = "1" ]; then
          set -- --chooser-file="$out" --cwd-file="$out.1" "$path"
        elif [ "$multiple" = "1" ]; then
          set -- --chooser-file="$out" "$path"
        else
          set -- --chooser-file="$out" "$path"
        fi

        ${pkgs.ghostty}/bin/ghostty --title=termfilechooser -e ${pkgs.yazi}/bin/yazi "$@"

        if [ "$directory" = "1" ]; then
          if [ ! -s "$out" ] && [ -s "$out.1" ]; then
            cat "$out.1" > "$out"
          fi
          rm -f "$out.1"
        fi
      '';
    in
    {
      imports = [ ./home.nix ];

      xdg.configFile."xdg-desktop-portal-termfilechooser/config".text = ''
        [filechooser]
        cmd=${yaziFileChooser}
        default_dir=$HOME
        open_mode=suggested
        save_mode=suggested
      '';
    };
}
