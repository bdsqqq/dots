{ lib, options, hostSystem, ... }:
{
  # sshd offers every default host key except RSA. the old key file stays on
  # disk, unused.
  services.openssh.hostKeys =
    lib.filter (key: key.type != "rsa") options.services.openssh.hostKeys.default;
}
// lib.optionalAttrs (lib.hasInfix "linux" hostSystem) {
  # NixOS: every user's ssh client, including hosts without the home-manager
  # client config, refuses RSA host keys.
  programs.ssh.hostKeyAlgorithms = [ "-ssh-rsa*" "rsa-sha2-*" ];
}
