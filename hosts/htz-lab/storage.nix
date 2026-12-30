{ pkgs, ... }:
let
  volume = "/mnt/projects";
  label = "projects";
  # nofail lets the host boot and stay reachable without the volume. it also
  # drops the ordering that keeps services from starting before a mount, so put
  # that back; the device timeout bounds how long a missing volume delays boot.
  optional = [
    "nofail"
    "x-systemd.before=local-fs.target"
  ];
  bind = name: {
    device = "${volume}/${name}";
    fsType = "none";
    depends = [ volume ];
    options = [
      "bind"
      "x-systemd.requires=projects-volume-seeded.service"
    ]
    ++ optional;
  };
  healthConfig = pkgs.writeText "projects-volume.json" (
    builtins.toJSON {
      inherit volume label;
      home = "/home/bdsqqq";
      device = "projects-vpool0-vpool";
      # required by the parser, unused by the health check.
      directories = [ "commonplace" ];
    }
  );
in
{
  # XFS on VDO, as on htz-xfs-lab: VDO deduplicates and compresses blocks, which
  # roughly halves what agents' worktrees and package stores take.
  boot.kernelModules = [ "dm-vdo" ];
  services.lvm = {
    dmeventd.enable = true;
    boot.vdo.enable = true;
  };
  environment.systemPackages = [
    pkgs.vdo
    pkgs.xfsprogs
  ];

  fileSystems = {
    ${volume} = {
      device = "/dev/disk/by-label/${label}";
      fsType = "xfs";
      options = [ "x-systemd.device-timeout=30s" ] ++ optional;
    };
    # all of home, not one bind per project directory: hardlinks can't cross
    # mounts even on one filesystem, and pnpm links its store into worktrees.
    "/home/bdsqqq" = bind "home";
    "/tmp" = bind "tmp";
  };

  # systemd creates missing bind sources, which would hide the live home behind
  # an empty one. the marker is only written once the final copy is complete.
  systemd.services.projects-volume-seeded = {
    description = "Check that the projects volume holds a complete copy";
    unitConfig = {
      # the default dependencies wait for local-fs.target, which waits for this.
      DefaultDependencies = false;
      RequiresMountsFor = [ volume ];
    };
    # no RemainAfterExit: stopping a changed unit would unmount home with it.
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${pkgs.coreutils}/bin/test -e ${volume}/.seeded";
    };
  };

  # the filesystem is larger than the disk under it, so df can show free space
  # while VDO is full and writes fail. this unit fails from 80% physical use.
  systemd.services.projects-volume-health = {
    description = "Check VDO physical capacity and root headroom";
    path = [
      # vdostats reads the volume through dmsetup.
      pkgs.lvm2_vdo
      pkgs.util-linux
      pkgs.vdo
    ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${pkgs.nodejs_latest}/bin/node ${../htz-xfs-lab/working-storage.ts} --config ${healthConfig} health";
    };
  };
  systemd.timers.projects-volume-health = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "6min";
      OnUnitActiveSec = "5min";
    };
  };
}
