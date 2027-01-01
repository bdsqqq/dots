{ lib, pkgs, inputs, config, modulesPath, ... }:

let
  syncthing = import ../../modules/syncthing/lib.nix { inherit lib; };
  homeManagerBackupCommand = pkgs.writeShellScript "home-manager-unique-backup" ''
    set -eu

    target="$1"
    ext="''${HOME_MANAGER_BACKUP_EXT:-backup}"
    candidate="$target.$ext"

    if [ -e "$candidate" ]; then
      stamp="$(${pkgs.coreutils}/bin/date +%Y%m%d%H%M%S)"
      candidate="$target.$ext.$stamp"
      i=1
      while [ -e "$candidate" ]; do
        candidate="$target.$ext.$stamp.$i"
        i=$((i + 1))
      done
    fi

    ${pkgs.coreutils}/bin/mv "$target" "$candidate"
  '';
in
{
  stylix = {
    enable = true;
    image = ./wallpaper.png;
    base16Scheme = ../../modules/e-ink-glass/e-ink-scheme.yaml;
    polarity = "dark";

    fonts = {
      monospace = {
        package = config.my.fonts.berkeleyMono;
        name = "Berkeley Mono";
      };
      sansSerif = {
        package = config.my.fonts.sfPro;
        name = "SF Pro";
      };
      serif = {
        package = pkgs.dejavu_fonts;
        name = "DejaVu Serif";
      };
      sizes = {
        terminal = 14;
        applications = 12;
        desktop = 12;
      };
    };

    cursor = {
      package = pkgs.apple-cursor;
      name = "macOS";
      size = 24;
    };

    opacity = { terminal = 0.85; };
  };

  imports = [
    ./hardware.nix
    ./acpi.nix
    ./steamos-manager.nix
    ./legion-wmi-fan.nix
    ./legion-metrics.nix
    ./wake.nix

    ../../modules/primary-user.nix
    ../../modules/agent-decoy
    ../../modules/nix
    ../../modules/lnr
    ../../modules/nix/nix-ld.nix
    ../../modules/ssh
    ../../modules/ssh/authorized-keys.nix
    ../../modules/tailscale
    ../../modules/tailscale/private-ingress.nix
    ../../modules/rex
    ../../modules/tailnet-registry
    ../../modules/t3-code
    ../../modules/secrets
    ../../modules/fonts
    ../../modules/nix/auto-upgrade.nix
    ../../modules/syncthing
    ../../modules/bluetooth
    ../../modules/flatpak
    ../../modules/login
    ../../modules/niri
    ../../modules/mpv
    ../../modules/o11y/hwmon.nix
    ../../modules/core-cli
    ../../modules/shell
    ../../modules/btop
    ../../modules/homebrew/environment.nix
    ../../modules/fzf
    ../../modules/zoxide
    ../../modules/nvim
    ../../modules/git
    ../../modules/tealdeer
    ../../modules/trash
    (import ../../modules/zmx).module
    ../../modules/direnv
    ../../modules/tmux
    ../../modules/agents
    ../../modules/gog
    ../../modules/transcription
    ../../modules/wacli
    ../../modules/goplaces
    ../../modules/annas-archive
    ../../modules/openhue
    ../../modules/xurl
    ../../modules/weather
    ../../modules/remindctl
    ../../modules/node-pnpm
    ../../modules/app-pins
    ../../modules/blood
    ../../modules/mise
    ../../modules/syncthing/automerge
    ../../modules/yt-dlp
    ../../modules/gallery-dl
    ../../modules/rust
    ../../modules/go
    ../../modules/fairy-name
    ../../modules/pi
    ../../modules/e-ink-glass
    ../../modules/1password
    ../../modules/helium
    ../../modules/helium/remotes.nix
    ../../modules/ghostty
    ../../modules/vscodium
    ../../modules/obsidian
    ../../modules/gaming
    ../../modules/steam-input
    ../../modules/quickshell
  ];

  my.primaryUser = "bdsqqq";
  my.transcription.enable = true;
  # the name in .sops.yaml of the key this machine decrypts with: it holds the owner's ssh key.
  my.secrets.recipient = "user_bdsqqq";
  my.login.greeter = "quickshell";
  my.tailnetRegistry.hostChecks.syncthing = {
    enable = true;
    configFile = "/home/bdsqqq/.config/syncthing/config.xml";
    folderIds = [ syncthing.folderIds.commonplace ];
  };
  my.tailnetRegistry.services.syncthing = {
    title = "syncthing";
    description = "lgo-z2e synchronization status";
    target = "http://127.0.0.1:8384";
    scheme = "https";
    port = 8385;
    healthPath = "/";
    access.tailnet = "owner";
  };
  services.hwmon-metrics.enable = true;
  # these logs also go to Axiom.
  services.journald.settings.Journal.SystemMaxUse = "512M";
  my.heliumRemotes = {
    enable = true;
    tabsExtension.enable = true;
  };

  networking.hostName = "lgo-z2e";
  networking.networkmanager.enable = true;
  # terraria's "host & play" listens here; the rest of the wifi stays closed.
  networking.firewall.interfaces.wlp193s0.allowedTCPPorts = [ 7777 ];
  # ssh from a machine on the other end of a thunderbolt cable, for transfers
  # wifi is too slow for. a raw rule because `interfaces` can't limit the source.
  networking.firewall.extraCommands = ''
    ip6tables -w -A nixos-fw -i thunderbolt0 -s fe80::/64 -p tcp --dport 22 -j nixos-fw-accept
  '';
  networking.useDHCP = lib.mkDefault true;

  time.timeZone = "America/Sao_Paulo";
  i18n.defaultLocale = "en_US.UTF-8";

  environment.sessionVariables.DISPLAY = ":0";

  # jovian-nixos: steam/gaming support (niri is primary session)
  jovian = {
    steam = {
      enable = true;
      autoStart = false;
      user = "bdsqqq";
    };
    decky-loader.enable = false;
    hardware.has.amd.gpu = true;
  };

  # tailscale auth
  services.tailscale = {
    authKeyFile = lib.mkIf (config.sops.secrets ? tailscale_auth_key)
      config.sops.secrets.tailscale_auth_key.path;
    # the control center's tailscale switch runs `tailscale up/down` as the
    # desktop user (modules/quickshell/docs/CONTROLS-2.md).
    extraSetFlags = [ "--operator=bdsqqq" ];
  };
  my.tailscale.credential.required = true;

  # syncthing mesh
  services.syncthing = {
    settings = {
      options = {
        urAccepted = -1;
        globalAnnounceEnabled = false;
        localAnnounceEnabled = false;
        relaysEnabled = false;
        natEnabled = false;
      };

      devices = syncthing.devicesFor [
        "mbp-m2"
        "mbp-m5"
        "htz-relay"
      ];

      folders = {
        commonplace = syncthing.folderFor "commonplace" "/home/bdsqqq" false [
          "mbp-m2"
          "mbp-m5"
          "htz-relay"
        ]
          { };
        prism-instances =
          syncthing.folderFor "prism-instances" "/home/bdsqqq" false [
            "mbp-m2"
          ]
            {
              rescanIntervalS = 3600;
              versioning = null;
            };
        pi-sessions =
          syncthing.folderFor "pi-sessions" "/home/bdsqqq" false [ "mbp-m2" "mbp-m5" ]
            { };
        helium-remotes =
          syncthing.folderFor "helium-remotes" "/home/bdsqqq" false [
            "mbp-m2"
            "htz-relay"
          ]
            { };
      };
    };
  };

  users.users.bdsqqq = {
    isNormalUser = true;
    openssh.authorizedKeys.keys = [
      ''restrict,from="100.98.252.85" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPq+T2ZdifrUvp9JPCk1yLWLLYj04Y2mxMvs8l7RgEYe htz-lab-to-lgo-z2e''
    ];
    extraGroups = [ "wheel" "networkmanager" "audio" "video" "input" ];
    shell = pkgs.zsh;
  };

  # agents deploy this handheld with `sudo nixos-rebuild switch`; the owner
  # approved running it without a password. this is effectively root for
  # anything running as bdsqqq. only nixos-rebuild, nothing else.
  security.sudo.extraRules = [
    {
      users = [ "bdsqqq" ];
      commands = [
        {
          command = "/run/current-system/sw/bin/nixos-rebuild";
          options = [ "NOPASSWD" ];
        }
      ];
    }
  ];

  programs.zsh.enable = true;

  # steam with handheld-appropriate scaling
  programs.steam = {
    enable = true;
    remotePlay.openFirewall = false;
    dedicatedServer.openFirewall = false;
  };

  hardware.steam-hardware.enable = true;
  # iio-sensor-proxy: accelerometer and ambient light for the control center's
  # auto-rotate and auto-brightness. it reads a sensor only while claimed.
  hardware.sensor.iio.enable = true;

  # Audio with PipeWire
  security.rtkit.enable = true;
  services.pipewire = {
    enable = true;
    alsa.enable = true;
    alsa.support32Bit = true;
    pulse.enable = true;
    jack.enable = true;

    # WirePlumber configuration for default HDMI audio
    wireplumber = {
      enable = true;
      configPackages = [
        (pkgs.writeTextDir
          "share/wireplumber/wireplumber.conf.d/51-hdmi-default.conf" ''
            monitor.alsa.rules = [
              {
                matches = [
                  {
                    device.name = "~alsa_card.pci-0000_*_00.1"
                  }
                ]
                actions = {
                  update-props = {
                    api.alsa.use-acp = true
                    device.profile.switch = true
                    device.profile = "output:hdmi-stereo"
                  }
                }
              }
            ]
          '')
      ];
    };
  };

  # Activation installs live mise/pnpm tools. Wait for networking to recover
  # during a switch and allow cold downloads beyond Home Manager’s five minutes.
  systemd.services.home-manager-bdsqqq = {
    wants = [ "network-online.target" ];
    # The target can already be active during a switch; order directly after
    # the NetworkManager restart/wait jobs as well.
    after = [
      "network-online.target"
      "NetworkManager.service"
      "NetworkManager-wait-online.service"
    ];
    serviceConfig.TimeoutStartSec = lib.mkForce "30min";
  };

  home-manager = {
    useGlobalPkgs = true;
    useUserPackages = true;
    backupFileExtension = "backup";
    backupCommand = homeManagerBackupCommand;
    extraSpecialArgs = {
      inherit inputs;
      isDarwin = false;
      hostSystem = "x86_64-linux";
      headMode = "graphical";
      torchBackend = "cpu";
    };
    users.bdsqqq = {
      home.username = "bdsqqq";
      home.homeDirectory = "/home/bdsqqq";
      home.stateVersion = "25.05";
      programs.home-manager.enable = true;

      # Unconfigured host-selected programs
      home.packages = with pkgs; [
        coreutils
        exiftool
        sops
        age
        pscale
        ripgrep
        ast-grep
        fd
        bat
        eza
        ctop
        lazydocker
        curl
        wget
        jq
        yq
        tree
        p7zip
        cloc
        stow
        yazi
        tmux
        ffmpeg
        httpie
        fastfetch
        mkcert
        tailscale
        nvtopPackages.amd
        radeontop
        rclone
        qpdf
        transmission_4
        dbeaver-bin
        vlc
        imv
        overskride
        superfile
        xwayland-satellite
        fuzzel
        pavucontrol
        playerctl
        brightnessctl
        impala
        bluetuith
        pulsemixer
        lnav
        bandwhich
        iotop
        systemctl-tui
        dust
        procs
        pyprland
        ollama
        lua-language-server
        stylua
        typescript
        typescript-language-server
        nil
        nixfmt
        statix
      ];

      stylix.targets = {
        ghostty.enable = false;
        gtk.extraCss = ''
          menu,
          .context-menu,
          .popup,
          tooltip.background,
          popover.background > contents,
          popover.menu > contents,
          window.messagedialog,
          window.dialog-window.alert,
          dialog-host > dialog.alert sheet,
          dialog-host > dialog.background sheet,
          floating-sheet > sheet {
            padding: 10px;
            border-radius: 15px;
            background-color: rgba(16, 16, 16, 0.72);
          }
        '';
      };

      # the touchscreen is the built-in panel's. unset, niri gives touch to the
      # first output, and sorts outputs by make and model: a monitor can be first.
      # outputs with a position come before those without, so this one is first.
      programs.niri.settings.input.touch.map-to-output = "eDP-1";
      programs.niri.settings.outputs."eDP-1" = {
        scale = 1.5;
        variable-refresh-rate = true;
        position = { x = 0; y = 0; };
      };
      # the volume buttons turn with the screen (modules/niri/volume-key).
      programs.niri.settings.binds =
        let volumeKey = lib.getExe (pkgs.callPackage ../../modules/niri/volume-key/package.nix { });
        in {
          "XF86AudioRaiseVolume".action = lib.mkForce { spawn = [ volumeKey "up" ]; };
          "XF86AudioLowerVolume".action = lib.mkForce { spawn = [ volumeKey "down" ]; };
        };

      fonts.fontconfig = {
        enable = true;
        defaultFonts = {
          monospace = [ "Berkeley Mono" ];
          sansSerif = [ "SF Pro" ];
          serif = [ "DejaVu Serif" ];
        };
      };

      gtk = {
        enable = true;
        theme = {
          name = lib.mkForce "adw-gtk3-dark";
          package = lib.mkForce pkgs.adw-gtk3;
        };
        iconTheme = {
          name = lib.mkForce "Papirus-Dark";
          package = lib.mkForce pkgs.papirus-icon-theme;
        };
        font = {
          name = lib.mkForce "SF Pro";
          size = lib.mkForce 12;
        };
        gtk3.extraConfig = {
          gtk-xft-antialias = 1;
          gtk-xft-hinting = 1;
          gtk-xft-hintstyle = "hintslight";
          gtk-xft-rgba = "rgb";
        };
        gtk4.extraConfig = {
          gtk-xft-antialias = 1;
          gtk-xft-hinting = 1;
          gtk-xft-hintstyle = "hintslight";
        };
      };

      qt = {
        enable = true;
        platformTheme.name = "qtct";
        style.name = "kvantum";
        qt5ctSettings = {
          Appearance = {
            style = lib.mkForce "kvantum";
            icon_theme = lib.mkForce "Papirus-Dark";
            standard_dialogs = lib.mkForce "xdgdesktopportal";
          };
          Fonts = {
            fixed = lib.mkForce ''"Berkeley Mono,12,-1,5,50,0,0,0,0,0"'';
            general = lib.mkForce ''"SF Pro,12,-1,5,50,0,0,0,0,0"'';
          };
        };
        qt6ctSettings = {
          Appearance = {
            style = lib.mkForce "kvantum";
            icon_theme = lib.mkForce "Papirus-Dark";
            standard_dialogs = lib.mkForce "xdgdesktopportal";
          };
          Fonts = {
            fixed = lib.mkForce ''"Berkeley Mono,12,-1,5,50,0,0,0,0,0"'';
            general = lib.mkForce ''"SF Pro,12,-1,5,50,0,0,0,0,0"'';
          };
        };
      };
    };
  };

  services.fprintd.enable = true;

  security.pam.services = {
    greetd.fprintAuth = true;
    login.fprintAuth = true;
  };

  environment.systemPackages = with pkgs; [
    tree
    unzip
    usbutils
    libnotify
    fprintd

    # handheld-specific
    mangohud
    gamemode
  ];

  nixpkgs.config.allowUnfree = true;
  nixpkgs.hostPlatform = lib.mkDefault "x86_64-linux";

  nix.gc = {
    automatic = true;
    # hourly upgrades add a generation each; weekly let dozens pile up.
    dates = "daily";
    options = "--delete-older-than 3d";
  };

  system.stateVersion = "25.05";

  my.appPins.apps = [ "claude" "codex" ];
  # a personal machine (games, builds) that also sleeps: workstation timing.
  my.diskAlerts.profile = "workstation";
}
