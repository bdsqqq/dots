{ tailnetApps, ... }:

{
  networking.bridges.br-apps.interfaces = [ ];
  networking.interfaces.br-apps.ipv4.addresses = [
    {
      address = "10.233.1.1";
      prefixLength = 24;
    }
  ];
  networking.nat = {
    enable = true;
    externalInterface = "enp1s0";
    internalInterfaces = [ "br-apps" ];
  };

  containers.apps = {
    autoStart = true;
    privateNetwork = true;
    hostBridge = "br-apps";
    hostAddress = "10.233.1.1";
    localAddress = "10.233.1.2/24";
    enableTun = true;
    specialArgs = {
      hostSystem = "x86_64-linux";
      inherit tailnetApps;
    };
    bindMounts."/srv/html-stuff" = {
      hostPath = "/mnt/storage-01/commonplace/01_files/html_stuff";
      isReadOnly = true;
    };
    bindMounts."/srv/commonplace" = {
      hostPath = "/mnt/storage-01/commonplace";
      isReadOnly = false;
    };

    config =
      { pkgs, ... }:
      let
        htmlStuffServer = import ../../modules/html-stuff/package.nix {
          inherit pkgs;
        };
        companyMoneyPortal = import ../../modules/company-money/portal/package.nix {
          inherit pkgs;
        };
      in
      {
        networking = {
          hostName = "htz-apps";
          useHostResolvConf = false;
          nameservers = [
            "1.1.1.1"
            "1.0.0.1"
          ];
        };

        services.tailscale = {
          enable = true;
          openFirewall = true;
        };

        imports = [ ../../modules/tailnet-registry ];
        my.tailnetRegistry.directory = {
          enable = true;
          tailscaleService.enable = true;
        };
        my.tailnetRegistry.providers.html-stuff = {
          target = "http://127.0.0.1:8766";
          scheme = "http";
          port = 8765;
          healthPath = "/";
          readinessPath = "/_html-stuff/ready";
        };
        my.tailnetRegistry.providers.money = {
          target = "http://127.0.0.1:3929";
          scheme = "https";
          port = 3930;
          healthPath = "/healthz";
        };

        users.users.bdsqqq = {
          isNormalUser = true;
          uid = 1000;
        };

        systemd.services.html-stuff = {
          description = "HTML artifact browser";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            ExecStart = "${htmlStuffServer}/bin/html-stuff-server --directory /srv/html-stuff --port 8766 --state-file /srv/commonplace/01_files/html_stuff/pi-setup-dossier.state.json --state-origin http://htz-apps.tail1543a7.ts.net:8765";
            Restart = "always";
            RestartSec = "5s";
            User = "bdsqqq";
          };
        };

        systemd.services.company-money-portal = {
          description = "Read-only company Nubank tally";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            ExecStart = "${companyMoneyPortal}/bin/company-money-portal --port 3929 --root /srv/commonplace/01_files/money/company-ledger";
            Restart = "always";
            RestartSec = "5s";
            User = "bdsqqq";
            ReadOnlyPaths = [ "/srv/commonplace" ];
            NoNewPrivileges = true;
            PrivateTmp = true;
            ProtectHome = true;
            ProtectSystem = "strict";
          };
        };

        system.stateVersion = "26.05";
      };
  };

  systemd.services."container@apps" = {
    requires = [ "mnt-storage\\x2d01.mount" ];
    after = [ "mnt-storage\\x2d01.mount" ];
  };

}
