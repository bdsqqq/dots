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
  initializeVdo = pkgs.writeShellApplication {
    name = "initialize-xfs-vdo";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.lvm2_vdo
      pkgs.util-linux
      pkgs.vdo
      pkgs.xfsprogs
    ];
    text = ''
      if [[ $# -ne 1 || ! $1 =~ ^[0-9]+$ ]]; then
        echo "usage: initialize-xfs-vdo HETZNER_VOLUME_ID" >&2
        exit 2
      fi

      device="/dev/disk/by-id/scsi-0HC_Volume_$1"
      if [[ ! -b "$device" ]]; then
        echo "expected Hetzner volume is not a block device: $device" >&2
        exit 1
      fi

      if pvs --noheadings -o vg_name "$device" 2>/dev/null | grep -q 'xfs_vdo_lab'; then
        echo "xfs_vdo_lab already owns $device"
        exit 0
      fi

      if [[ -n "$(wipefs --noheadings "$device")" ]]; then
        echo "refusing to overwrite a non-empty device: $device" >&2
        exit 1
      fi

      pvcreate "$device"
      vgcreate xfs_vdo_lab "$device"
      lvcreate \
        --type vdo \
        --name data \
        --size 45G \
        --virtualsize 100G \
        xfs_vdo_lab
      mkfs.xfs -K -L xfs-vdo-lab /dev/xfs_vdo_lab/data
      systemctl start mnt-xfs\\x2dvdo.mount
    '';
  };
in
{
  imports = [
    ./working-storage.nix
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
  ];

  nixpkgs.hostPlatform = "x86_64-linux";

  my.primaryUser = "bdsqqq";
  # the name in .sops.yaml of the key this machine decrypts with: one of its own.
  my.secrets.recipient = "host_htz_xfs_lab";
  my.paths.commonplace = "/home/bdsqqq/commonplace";
  my.t3Code.nativeService.enable = true;

  sops = {
    age.sshKeyPaths = [ "/etc/ssh/ssh_host_ed25519_key" ];
    secrets.tailscale_auth_key = {
      sopsFile = ../../modules/tailscale/tailnet/secrets/machines/htz-xfs-lab.yaml;
      key = "authKey";
      mode = "0400";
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

  networking = {
    hostName = "htz-xfs-lab";
    useDHCP = lib.mkDefault true;
  };

  boot = {
    initrd.availableKernelModules = [
      "ata_piix"
      "sd_mod"
      "sr_mod"
      "virtio_pci"
      "virtio_scsi"
    ];
    kernelModules = [ "dm-vdo" ];
  };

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

  fileSystems."/mnt/xfs-vdo" = {
    device = "/dev/disk/by-label/xfs-vdo-lab";
    fsType = "xfs";
    options = [
      "defaults"
      "nofail"
      "x-systemd.device-timeout=10s"
    ];
  };

  # keep memory-pressure spill off the volume used for storage experiments.
  swapDevices = [
    {
      device = "/swapfile";
      size = 4096;
    }
  ];

  services.openssh = {
    enable = true;
    settings = {
      KbdInteractiveAuthentication = false;
      PasswordAuthentication = false;
      PermitRootLogin = "prohibit-password";
    };
  };
  services.tailscale.authKeyFile = config.sops.secrets.tailscale_auth_key.path;
  services.lvm = {
    dmeventd.enable = true;
    boot.vdo.enable = true;
  };

  users.users = {
    root.openssh.authorizedKeys.keys = [ operatorKey ];
    bdsqqq = {
      isNormalUser = true;
      shell = pkgs.zsh;
      extraGroups = [ "wheel" ];
      openssh.authorizedKeys.keys = [ operatorKey ];
    };
  };
  security.sudo.wheelNeedsPassword = false;

  environment.systemPackages = [
    pkgs.fio
    pkgs.lvm2_vdo
    pkgs.vdo
    pkgs.xfsprogs
    initializeVdo
  ];

  # 3.7 GiB and 2 cores: two parallel source builds (otelcol-contrib, wacli) ran
  # the hourly upgrade out of memory, killing it and t3code with it. one build at
  # a time is slow but finishes.
  nix.settings = { max-jobs = 1; cores = 1; };

  # like htz-lab: no syncthing here, so the upgrade moves the checkout that the
  # live-source modules (app-pins, node-pnpm) read. --ff-only keeps local commits.
  systemd.services.nixos-upgrade.serviceConfig.ExecStartPre = [
    "${gitAsUser} fetch origin main"
    "${gitAsUser} -c merge.autoStash=false merge --ff-only origin/main"
  ];
  system.stateVersion = "26.11";

  my.appPins.apps = [ "claude" "codex" ];
}
