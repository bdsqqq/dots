{ ... }:
{
  programs.ssh = {
    enable = true;
    enableDefaultConfig = false;
    settings."*" = {
      ForwardAgent = false;
      ServerAliveInterval = 0;
      ServerAliveCountMax = 3;
      Compression = false;
      AddKeysToAgent = "no";
      HashKnownHosts = false;
      UserKnownHostsFile = "~/.ssh/known_hosts";
      # never accept an RSA host key, pinned or offered.
      HostKeyAlgorithms = "-ssh-rsa*,rsa-sha2-*";
      ControlMaster = "no";
      ControlPath = "~/.ssh/master-%r@%n:%p";
      ControlPersist = "no";
    };
  };
}
