{ config, lib, pkgs, hostSystem ? null, ... }:
let
  isDarwin = lib.hasInfix "darwin" hostSystem;

  sshKeyPath =
    if isDarwin then
      "/Users/bdsqqq/.ssh/id_ed25519"
    else
      "/home/bdsqqq/.ssh/id_ed25519";

  homeDir = if isDarwin then "/Users/bdsqqq" else "/home/bdsqqq";

  cfg = config.my.secrets.postQuantum;
  sshToAgePq = import ./ssh-to-age-pq.nix { inherit pkgs; };
  identityCommand = "${sshToAgePq}/bin/ssh-to-age-pq identity --optional";
in
{
  options.my.secrets.postQuantum = {
    enable = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = ''
        Give sops a post-quantum age identity derived from each ssh key in
        `sops.age.sshKeyPaths`, next to the classical identity sops-nix derives
        from the same keys. It only adds an identity: files without
        post-quantum recipients decrypt as before. See ./README.md.
      '';
    };

    canary = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Install the non-secret, post-quantum-only canary as a sops secret, so an
        activation proves that sops-nix on this host decrypts with the derived
        identity. Enable it only after `ssh-to-age-pq check` passes on the host:
        if the canary cannot be decrypted, the activation installs no secrets.
      '';
    };
  };

  config = lib.mkMerge [
    {
      sops.age = {
        sshKeyPaths = lib.mkDefault [ sshKeyPath ];
        keyFile = if isDarwin then lib.mkDefault "${homeDir}/.config/sops/age/keys.txt" else null;
      };
    }
    (lib.mkIf cfg.enable {
      environment.systemPackages = [ sshToAgePq ];

      # sops-nix has no option for a derived identity, but sops itself runs
      # this command and adds its output to the identities it already has.
      # nothing is written to disk, and a command that fails or prints nothing
      # leaves the other identities usable.
      sops.environment.SOPS_AGE_KEY_CMD = "${identityCommand} ${lib.concatStringsSep " " (lib.unique config.sops.age.sshKeyPaths)}";

      # for `sops` in a shell: the user's own ~/.ssh/id_ed25519.
      environment.variables.SOPS_AGE_KEY_CMD = identityCommand;

      sops.secrets.pq_canary = lib.mkIf cfg.canary { sopsFile = ./pq-canary.sops.yaml; };
    })
  ];
}
