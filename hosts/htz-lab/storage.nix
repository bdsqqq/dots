{ pkgs, ... }:
let
  volume = "/mnt/projects";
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
in
{
  fileSystems = {
    ${volume} = {
      device = "/dev/disk/by-id/scsi-0HC_Volume_108048878";
      fsType = "ext4";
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
}
