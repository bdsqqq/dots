{ lib, hostSystem ? null, ... }:

{
  imports = [ ./client.nix ./host-keys.nix ];
}
// lib.optionalAttrs (lib.hasInfix "linux" hostSystem) {
  services.openssh = {
    enable = true;
    settings = {
      PermitRootLogin = "no";
      PasswordAuthentication = lib.mkDefault false;
      Macs = [
        "hmac-sha2-512-etm@openssh.com"
        "hmac-sha2-256-etm@openssh.com"
        "umac-128-etm@openssh.com"
        "hmac-sha2-512"
        "hmac-sha2-256"
      ];
    };
  };
}

