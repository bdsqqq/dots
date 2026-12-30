{
  config,
  inputs,
  lib,
  modulesPath,
  pkgs,
  ...
}:
let
  operatorKey = lib.removeSuffix "\n" (builtins.readFile ../../modules/ssh/keys/mbp-m2.pub);
  checkout = "${config.my.paths.commonplace}/01_files/nix";
  gitAsUser = "${pkgs.util-linux}/bin/runuser -u bdsqqq -- ${pkgs.git}/bin/git -C ${checkout}";
in
{
  # Independent agent host: no VDO volume, mounts, or identities inherited from
  # htz-xfs-lab. Its existing workloads must remain independently usable.
  imports = [
    ./storage.nix
    (modulesPath + "/profiles/qemu-guest.nix")
    ../../modules/primary-user.nix
    ../../modules/agent-decoy
    ../../modules/nix
    ../../modules/lnr
    ../../modules/nix/nix-ld.nix
    ../../modules/ssh/host-keys.nix
    ../../modules/tailscale
    ../../modules/tailscale/private-ingress.nix
    ../../modules/rex
    ../../modules/secrets
    ../../modules/tailnet-registry
    ../../modules/core-cli
    ../../modules/shell
    ../../modules/btop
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
    ../../modules/wacli
    ../../modules/goplaces
    ../../modules/openhue
    ../../modules/xurl
    ../../modules/weather
    ../../modules/remindctl
    ../../modules/node-pnpm
    ../../modules/app-pins
    ../../modules/blood
    ../../modules/mise
    ../../modules/rust
    ../../modules/go
    ../../modules/fairy-name
    ../../modules/pi
    ../../modules/t3-code
    ../../modules/t3-code/server.nix
    ../../modules/headless-desktop
  ];

  nixpkgs.hostPlatform = "x86_64-linux";
  my.primaryUser = "bdsqqq";
  # the name in .sops.yaml of the key this machine decrypts with: one of its own.
  my.secrets.recipient = "host_htz_lab";
  my.paths.commonplace = "/home/bdsqqq/commonplace";
  my.t3Code.nativeService.enable = true;

  # Install the CLI, but don't transfer the old runner's Google authorization.
  my.gog.enable = false;

  networking = {
    hostName = "htz-lab";
    useDHCP = lib.mkDefault true;
  };

  sops = {
    age.sshKeyPaths = [ "/etc/ssh/ssh_host_ed25519_key" ];
    secrets.tailscale_auth_key = {
      sopsFile = ../../modules/tailscale/tailnet/secrets/machines/htz-lab.yaml;
      key = "authKey";
      mode = "0400";
    };
  };
  services.tailscale = {
    authKeyFile = config.sops.secrets.tailscale_auth_key.path;
    extraUpFlags = [
      "--ssh=false"
      "--operator=bdsqqq"
    ];
    extraSetFlags = [ "--operator=bdsqqq" ];
  };

  users.groups.users.gid = 100;
  users.users = {
    root.openssh.authorizedKeys.keys = [ operatorKey ];
    bdsqqq = {
      uid = 1000;
      isNormalUser = true;
      shell = pkgs.zsh;
      extraGroups = [ "wheel" ];
      openssh.authorizedKeys.keys = [ operatorKey ];
    };
  };
  security.sudo.wheelNeedsPassword = false;
  programs.ssh.extraConfig = ''
    Match originalhost lgo-z2e localuser bdsqqq
      IdentityFile ~/.ssh/htz-lab-to-lgo-z2e
      IdentitiesOnly yes
    Host *
  '';
  services.openssh = {
    enable = true;
    settings = {
      KbdInteractiveAuthentication = false;
      PasswordAuthentication = false;
      PermitRootLogin = "prohibit-password";
    };
  };

  home-manager = {
    useGlobalPkgs = true;
    useUserPackages = true;
    users.bdsqqq = {
      home = {
        stateVersion = "26.11";
        packages = with pkgs; [
          age
          hcloud
          lua-language-server
          nil
          nixfmt
          opentofu
          pscale
          sops
          statix
          stylua
          typescript
          typescript-language-server
        ];
      };
      programs.home-manager.enable = true;
    };
  };

  boot.initrd.availableKernelModules = [
    "ata_piix"
    "sd_mod"
    "sr_mod"
    "virtio_pci"
    "virtio_scsi"
  ];
  disko.devices.disk.root = {
    type = "disk";
    device = "/dev/sda";
    content = {
      type = "gpt";
      partitions = {
        bios = {
          size = "1M";
          type = "EF02";
        };
        root = {
          size = "100%";
          content = {
            type = "filesystem";
            format = "ext4";
            mountpoint = "/";
          };
        };
      };
    };
  };
  swapDevices = [
    {
      device = "/swapfile";
      size = 4096;
    }
  ];

  nix.settings = {
    min-free = 4 * 1024 * 1024 * 1024;
    max-free = 8 * 1024 * 1024 * 1024;
  };
  # the root disk is small, and these logs also go to Axiom.
  services.journald.settings.Journal.SystemMaxUse = "512M";

  nix.gc.options = "--delete-old";
  system.autoUpgrade.runGarbageCollection = true;

  # min-free only acts during builds and can't collect what the build still uses.
  # an lgo-z2e closure left root full this way until the next nightly gc, so also
  # check between builds. dead store paths only; profiles stay.
  systemd.services.nix-gc-pressure = {
    description = "Collect dead store paths when root is below 4 GiB";
    path = [
      pkgs.coreutils
      config.nix.package
    ];
    serviceConfig = {
      Type = "oneshot";
      Nice = 10;
      IOSchedulingClass = "idle";
    };
    script = ''
      available=$(df --output=avail -B1 / | tail -n 1)
      if (( available < ${toString config.nix.settings.min-free} )); then
        nix-store --gc --max-freed "$(( ${toString config.nix.settings.max-free} - available ))"
      fi
    '';
  };
  systemd.timers.nix-gc-pressure = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "5min";
      OnUnitActiveSec = "5min";
    };
  };

  # The OS updater alone doesn't refresh editable, out-of-store program sources.
  # Git refuses conflicting/diverged work; Home Manager reapplies dependency
  # installation/builds even when only live source, not its derivation, changed.
  # A fresh home must download mise/pnpm tools; cached homes hide this boot race.
  systemd.services.home-manager-bdsqqq = {
    wants = [ "network-online.target" ];
    after = [
      "network-online.target"
      "tailscaled-autoconnect.service"
    ];
  };
  systemd.services.nixos-upgrade.after = [ "home-manager-bdsqqq.service" ];
  systemd.services.nixos-upgrade.serviceConfig = {
    ExecStartPre = [
      "${gitAsUser} fetch origin main"
      "${gitAsUser} -c merge.autoStash=false merge --ff-only origin/main"
    ];
    ExecStartPost = [ "${pkgs.systemd}/bin/systemctl restart home-manager-bdsqqq.service" ];
  };
  system.stateVersion = "26.11";

  my.appPins.apps = [ "claude" "codex" ];
}
