# every machine decrypts sops files with a post-quantum age identity derived
# from the ssh key it already has. ./README.md has the scheme.
{ config, lib, pkgs, hostSystem ? null, ... }:
let
  home = if lib.hasInfix "darwin" hostSystem then "/Users/bdsqqq" else "/home/bdsqqq";
  sshToAgePq = import ./ssh-to-age-pq.nix { inherit pkgs; };
in
{
  options.my.secrets.recipient = lib.mkOption {
    type = lib.types.str;
    example = "host_htz_lab";
    description = ''
      The name under `keys:` in .sops.yaml of the recipient derived from this
      machine's `sops.age.sshKeyPaths`. It has no default: every machine has to
      say which key it is, so that `checks.sops-recipients` can require each
      file the machine installs to be encrypted to it.
    '';
  };

  config = {
    # the ssh key the identity is derived from. sops-nix also converts it to a
    # classical age identity; no file in this repo is encrypted to that one.
    sops.age.sshKeyPaths = lib.mkDefault [ "${home}/.ssh/id_ed25519" ];

    # sops-nix has no option for a derived identity, but sops itself runs this
    # command whenever it decrypts. nothing is written to disk. if a key
    # cannot be read the command fails, and the activation's secret
    # installation fails with that reason instead of a missing-identity error.
    sops.environment.SOPS_AGE_KEY_CMD =
      "${sshToAgePq}/bin/ssh-to-age-pq identity ${lib.concatStringsSep " " (lib.unique config.sops.age.sshKeyPaths)}";

    environment.systemPackages = [ sshToAgePq ];

    # `sops` in a shell uses the user's own ~/.ssh/id_ed25519. the profile
    # path stays valid in a shell that outlives the store path it started with.
    environment.variables.SOPS_AGE_KEY_CMD = "/run/current-system/sw/bin/ssh-to-age-pq identity";
  };
}
