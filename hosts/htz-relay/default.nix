{
  config,
  pkgs,
  lib,
  modulesPath,
  inputs,
  ...
}:

let
  mbpPubKey = lib.removeSuffix "\n" (builtins.readFile ../../modules/ssh/keys/mbp-m2.pub);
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
  imports = ([
    ../../modules/primary-user.nix
    ../../modules/agent-decoy
    ../../modules/nix
    ../../modules/ssh
    ../../modules/ssh/authorized-keys.nix
    ../../modules/samba/credential.nix
    ../../modules/tailscale
    ../../modules/tailscale/private-ingress.nix
    ../../modules/rex
    ../../modules/tailnet-registry
    ../../modules/cloudflare-ingress
    ../../modules/secrets
    ../../modules/nix/auto-upgrade.nix
    ../../modules/syncthing
    ../../modules/o11y/hwmon.nix
    ../../modules/o11y/incidents
    # Service modules own their runtimes; the relay has no agent/developer setup.
    ../../modules/syncthing/automerge
    ./apps-container.nix
  ])
  ++ lib.optionals (builtins.pathExists ./hardware-configuration.nix) [
    ./hardware-configuration.nix
  ];

  networking.hostName = "htz-relay";
  networking.useDHCP = lib.mkDefault true;
  networking.networkmanager.enable = false;

  my.primaryUser = "bdsqqq";
  # the name in .sops.yaml of the key this machine decrypts with: one of its own.
  my.secrets.recipient = "host_htz_relay";
  my.paths.commonplace = "/mnt/storage-01/commonplace";
  # the volume holds what's offloaded from other hosts and grows on purpose:
  # the useful page is "time to grow the volume", well before it's tight.
  my.diskAlerts.mounts."/mnt/storage-01" = {
    low = null;
    capacity = { };
  };
  my.cloudflareIngress = {
    enable = true;
    externalInterface = "enp1s0";
    connectors = {
      files = {
        connectorName = "cf-files-ingress-htz";
        networkId = 3;
      };
      shared = {
        connectorName = "cf-ingress-htz";
        networkId = 2;
      };
      t3 = {
        connectorName = "cf-t3-ingress-htz";
        networkId = 4;
      };
    };
  };
  my.tailnetRegistry.hostChecks.syncthing = {
    enable = true;
    configFile = "/home/bdsqqq/.config/syncthing/config.xml";
    folderIds = [ syncthing.folderIds.commonplace ];
  };
  my.tailnetRegistry.services = {
    commonplace = {
      title = "commonplace";
      description = "read-only commonplace file browser";
      target = "http://127.0.0.1:3923";
      scheme = "https";
      port = 3924;
      path = "/commonplace/";
      healthPath = "/commonplace/";
      access.tailnet = "owner";
    };

    syncthing = {
      title = "syncthing";
      description = "htz-relay synchronization status";
      target = "http://127.0.0.1:8384";
      scheme = "https";
      port = 8385;
      healthPath = "/";
      access.tailnet = "owner";
    };
  };
  services.hwmon-metrics.enable = true;
  services.axiom-incidents = {
    enable = true;
    maintenance = [{
      host = "mmn-m4";
      metricsHost = "mmn-m4.local";
      reason = "mini offline by operator request";
    }];
    externalExpectations = [{
      host = "mmn-m4";
      metricsHost = "mmn-m4.local";
      enabledAt = "2026-11-07T05:00:00Z";
      manifestUrl = "http://mmn-m4:5252/manifest.json";
      services = [ "hue" "html-stuff" "files" ];
    }];
  };

  boot.kernelPackages = pkgs.unstable.linuxPackages_latest;

  nix.settings = {
    keep-outputs = lib.mkForce false;
    keep-derivations = lib.mkForce false;
    min-free = 4 * 1024 * 1024 * 1024;
    max-free = 8 * 1024 * 1024 * 1024;
  };
  nix.gc = {
    dates = "daily";
    # keep the current profile generation; running/booted closures stay rooted.
    options = "--delete-old";
  };
  system.autoUpgrade.runGarbageCollection = true;

  services.journald.settings.Journal.SystemMaxUse = "512M";
  # each container keeps its own journal on the boot disk, outside the host's cap.
  containers = lib.genAttrs [
    "apps"
    "cloudflare-ingress"
    "cloudflare-ingress-files"
    "cloudflare-ingress-t3"
  ] (_: {
    config.services.journald.settings.Journal.SystemMaxUse = "256M";
  });

  systemd.services.home-manager-bdsqqq = {
    requires = [ "mnt-storage\\x2d01.mount" ];
    after = [ "mnt-storage\\x2d01.mount" ];
  };

  networking.firewall = {
    interfaces.tailscale0.allowedTCPPorts = [
      22
      22000
      8384
      3923
    ];
    interfaces.tailscale0.allowedUDPPorts = [ 22000 ];
  };

  my.samba.credential.required = true;
  services.samba = {
    enable = true;
    openFirewall = false;
    nmbd.enable = false;
    winbindd.enable = false;
    settings = {
      global = {
        # smbd skips point-to-point interfaces by name; bind the tailnet addresses directly.
        interfaces = "lo 100.67.59.10/24 fd7a:115c:a1e0::af35:3b0a/64";
        "bind interfaces only" = "yes";
        "smb ports" = "445";
        "multicast dns register" = "no";
        "map to guest" = "Never";
        "load printers" = "no";
        "disable spoolss" = "yes";
      };
      exchange = {
        path = "/mnt/storage-01/exchange";
        "read only" = "yes";
        "guest ok" = "no";
        "valid users" = config.my.primaryUser;
        "follow symlinks" = "no";
      };
    };
  };

  systemd.services.samba-smbd = {
    after = [ "tailscaled-autoconnect.service" ];
    unitConfig.RequiresMountsFor = [ "/mnt/storage-01" ];
    serviceConfig.LoadCredential = [ "smb-password:${config.sops.secrets.relay_smb_password.path}" ];
    preStart = ''
      password=$(<"$CREDENTIALS_DIRECTORY/smb-password")
      test -n "$password"
      printf '%s\n%s\n' "$password" "$password" | ${lib.getExe' config.services.samba.package "smbpasswd"} -s -a ${lib.escapeShellArg config.my.primaryUser}
    '';
  };

  services.openssh = {
    enable = true;
    settings = {
      PasswordAuthentication = false;
      PermitRootLogin = "no";
    };
  };

  services.tailscale = {
    enable = true;
    useRoutingFeatures = "client";
    extraSetFlags = [ "--operator=bdsqqq" ];
    # Up flags apply only at first enrollment, so a tag advertised here never
    # reached the already-enrolled node. tag:service-host comes from the
    # per-machine bootstrap key declared in tailscale/machines.json instead.
    extraUpFlags = [
      "--operator=bdsqqq"
      "--ssh=false"
      "--accept-dns=false"
      "--shields-up=false"
    ];
    authKeyFile = lib.mkIf (
      config.sops.secrets ? tailscale_auth_key
    ) config.sops.secrets.tailscale_auth_key.path;
  };
  my.tailscale.credential.required = true;

  # copyparty file server
  services.copyparty = {
    enable = true;
    user = "bdsqqq";
    group = "users";
    settings = {
      i = "0.0.0.0";
      p = [ 3923 ];
      v = [
        "/mnt/storage-01/commonplace:/commonplace:r"
      ]; # read-only for everyone (on tailscale)
      q = true; # quiet mode
    };
  };

  systemd.services.copyparty.serviceConfig.BindPaths = [ "/mnt/storage-01/commonplace" ];
  systemd.services.copyparty.requires = [ "mnt-storage\\x2d01.mount" ];
  systemd.services.copyparty.after = [ "mnt-storage\\x2d01.mount" ];

  services.syncthing = {
    openDefaultPorts = false;
    guiAddress = "0.0.0.0:8384";
    settings = {
      options = {
        urAccepted = -1;
        listenAddress = [
          "tcp://0.0.0.0:22000"
          "quic://0.0.0.0:22000"
        ];
        globalAnnounceEnabled = false;
        localAnnounceEnabled = false;
        relaysEnabled = false;
        natEnabled = false;
        maxSendKbps = 0;
        maxRecvKbps = 0;
        connectionLimitEnough = 0;
        connectionLimitMax = 0;
      };

      devices = syncthing.devicesFor [
        "mbp-m2"
        "mbp-m5"
        "mmn-m4"
        "ipd"
        "iph16"
        "lgo-z2e"
      ];

      folders = {
        commonplace = syncthing.folderForPath "commonplace" "/mnt/storage-01/commonplace" [
          "mbp-m2"
          "mbp-m5"
          "mmn-m4"
          "ipd"
          "iph16"
        ] { rescanIntervalS = 3600; };
        helium-remotes =
          syncthing.folderForPath "helium-remotes" "/mnt/storage-01/helium-remotes" [ "mbp-m2" "lgo-z2e" ]
            {
              rescanIntervalS = 3600;
            };
      };
    };
  };

  systemd.tmpfiles.rules = [
    "d /mnt/storage-01/commonplace 0700 bdsqqq users -"
    "d /mnt/storage-01/helium-remotes 0700 bdsqqq users -"
    "d /mnt/storage-01/exchange 0700 ${config.my.primaryUser} users -"
  ];

  systemd.services.syncthing = {
    requires = [ "mnt-storage\\x2d01.mount" ];
    after = [ "mnt-storage\\x2d01.mount" ];
  };

  users.users.bdsqqq = {
    isNormalUser = true;
    extraGroups = [ "wheel" ];
    shell = pkgs.zsh;
    openssh.authorizedKeys.keys = [ mbpPubKey ];
    hashedPassword = "$6$LeozgmV9I6N0QYNf$3BeytD3X/gFNzBJAeWYqFPqD7m9Qz4gn8vORyFtrJopplmZ/pgLZzcktymHLU9CVbR.SkFPg9MAbYNKWLzvaT0";
  };

  security.sudo = {
    enable = true;
    wheelNeedsPassword = false;
  };

  programs.zsh.enable = true;

  # home-manager configuration
  home-manager = {
    useGlobalPkgs = true;
    useUserPackages = true;
    backupFileExtension = "backup";
    backupCommand = homeManagerBackupCommand;
    extraSpecialArgs = {
      inherit inputs;
      isDarwin = false;
      hostSystem = "x86_64-linux";
      headMode = "headless";
    };
    users.bdsqqq = { lib, ... }: {
      home.username = "bdsqqq";
      home.homeDirectory = "/home/bdsqqq";
      home.stateVersion = "25.05";
      programs.home-manager.enable = true;
      home.file."commonplace" = {
        force = true;
        source = config.hm.lib.file.mkOutOfStoreSymlink config.my.paths.commonplace;
      };
    };
  };

  time.timeZone = "Europe/London";
  i18n.defaultLocale = "en_US.UTF-8";

  boot.loader.grub = {
    enable = true;
    device = "/dev/sda";
  };

  environment.systemPackages = with pkgs; [
    curl
    git
    ghostty.terminfo
    htop
    jq
    ripgrep
    tmux
    tree
  ];

  services.qemuGuest.enable = true;

  nixpkgs.config.allowUnfree = true;
  nixpkgs.hostPlatform = lib.mkDefault "x86_64-linux";

  system.stateVersion = "25.05";
}
