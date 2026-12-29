{ inputs
, config
, pkgs
, lib
, ...
}:
let
  syncthing = import ../../modules/syncthing/lib.nix { inherit lib; };
  home = "/Users/bdsqqq";
in
{
  imports = [
    inputs.home-manager.darwinModules.home-manager
    ../../modules/primary-user.nix
    ../../modules/agent-decoy
    ../../modules/auto-login
    ../../modules/nix
    ../../modules/secrets
    ../../modules/homebrew/best-effort.nix
    ../../modules/tailscale
    ../../modules/tailnet-registry
    ../../modules/t3-code
    ../../modules/syncthing
    ../../modules/terraria-sync
    ../../modules/sleepless
    ../../modules/fonts
    ../../modules/core-cli
    ../../modules/shell
    ../../modules/ssh/client.nix
    ../../modules/ssh/authorized-keys.nix
    ../../modules/ssh/host-keys.nix
    ../../modules/btop
    ../../modules/homebrew/environment.nix
    ../../modules/depot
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
    ../../modules/transcription
    ../../modules/wacli
    ../../modules/goplaces
    ../../modules/annas-archive
    ../../modules/openhue
    ../../modules/xurl
    ../../modules/weather
    ../../modules/remindctl
    ../../modules/agent-desktop
    ../../modules/browse
    ../../modules/node-pnpm
    ../../modules/pi
    ../../modules/app-pins
    ../../modules/blood
    ../../modules/1password
    ../../modules/orbstack
    ../../modules/ghostty
    ../../modules/rex
    ../../modules/open-display
    ../../modules/obsidian
    ../../modules/mpv
    ../../modules/iina
    ../../modules/html-stuff
    ../../modules/media-feeds
    ../../modules/backup/ssd-01
    ../../modules/backup/terraria
    ../../modules/hue-control
    ../../modules/hue-homekit
  ];

  networking = {
    hostName = "mmn-m4.local";
    localHostName = "mmn-m4";
    computerName = "mmn-m4";
  };

  users.users.bdsqqq.home = "/Users/bdsqqq";
  system.primaryUser = "bdsqqq";
  # this dedicated host intentionally permits passwordless root, over ssh and locally.
  security.sudo.extraConfig = ''
    ${config.system.primaryUser} ALL=(root) NOPASSWD: ALL
  '';
  system.autoUpgrade.supervision.enable = true;
  my.tailnetRegistry.hostChecks.upgrade = {
    enable = true;
    stateFile = "${config.system.autoUpgrade.supervision.stateDir}/status.json";
  };
  my.primaryUser = "bdsqqq";
  # the name in .sops.yaml of the key this machine decrypts with: it holds the owner's ssh key.
  my.secrets.recipient = "user_bdsqqq";
  my.cliProxyApi.hub.enable = true;
  my.cliProxyApi.peering.enable = true;
  my.cliProxyApi.baseUrl = "https://mmn-m4.tail1543a7.ts.net:8317";
  my.openDisplay = {
    launchAtLogin = true;
    wifiServiceName = "iPad";
  };
  power = {
    restartAfterPowerFailure = true;
    sleep = {
      computer = "never";
      display = "never";
    };
  };

  my.transcription.enable = true;
  my.hueControl = {
    enable = true;
    publishService = true;
  };
  my.hueHomekit = {
    enable = true;
    interface = "en1";
    additionalBridges.wife = {
      name = "Desk Light Second Home";
      port = 51827;
    };
  };
  # keep the existing service id; one endpoint exposes every backrest plan.
  my.tailnetRegistry.services.backup-health = {
    title = "backrest";
    description = "ssd-01 and terraria backups";
    target = "http://${config.my.backup.bindAddress}";
    scheme = "https";
    port = 9898;
    healthPath = "/";
    access.tailnet = "owner";
    adoptExisting = true;
  };

  my.terrariaSync = {
    enable = true;
    saveRoot = "/Users/bdsqqq/.local/share/terraria-saves";
    type = "receiveonly";
    devices = [ "mbp-m2" "ipd" ];
  };

  my.backup.terraria.saveRoot = config.my.terrariaSync.saveRoot;

  environment.systemPackages = [ pkgs.git ];

  home-manager = {
    useGlobalPkgs = true;
    useUserPackages = true;
    extraSpecialArgs = {
      inherit inputs;
      isDarwin = true;
      hostSystem = "aarch64-darwin";
      headMode = "graphical";
    };
    users.bdsqqq = {
      home = {
        username = "bdsqqq";
        homeDirectory = "/Users/bdsqqq";
        stateVersion = "25.05";
      };
      programs.home-manager.enable = true;

      services.syncthing = {
        enable = true;
        overrideFolders = true;
        overrideDevices = true;
        guiAddress = "0.0.0.0:8384";
        settings = {
          options = {
            urAccepted = -1;
            globalAnnounceEnabled = false;
            localAnnounceEnabled = false;
            relaysEnabled = false;
            natEnabled = false;
          };
          devices =
            (syncthing.devicesFor [
              "mbp-m2"
              "mbp-m5"
              "htz-relay"
              "lgo-z2e"
              "kindle"
            ])
            // {
              mbp-m2 = syncthing.devices.mbp-m2 // {
                introducer = false;
              };
            };
          folders = {
            commonplace = syncthing.folderForPath "commonplace" "/Users/bdsqqq/commonplace" [
              "mbp-m2"
              "mbp-m5"
              "htz-relay"
              "lgo-z2e"
            ]
              { label = "commonplace"; };
            kindle = syncthing.folderFor "kindle" "/Users/bdsqqq" true [ "mbp-m2" "kindle" ] { };
          };
        };
      };

      # keep launchd agents in the default gui domain. after a power cut, ones with
      # `domain = "user"` stayed down until the next activation; auto-login brings gui ones back.
    };
  };

  homebrew = {
    enable = true;
    casks = [
      "cleanshot"
      "raycast"
      "tableplus"
      "tailscale-app"
      "transmission"
    ];
    onActivation = {
      autoUpdate = false;
      upgrade = true;
    };
  };

  nix.settings = {
    min-free = 10 * 1024 * 1024 * 1024;
    max-free = 20 * 1024 * 1024 * 1024;
  };

  services.o11y = {
    extraLogFiles = [
      "${home}/.local/share/backrest/processlogs/backrest.log"
      "${home}/.config/flexget/flexget.log"
      "${home}/Library/Application Support/rex/servers/*.log"
      "${home}/.codex/app-server-daemon/*.stderr.log"
      "${home}/.local/share/pokemon-showdown/logs/errors.txt"
      # o11y masks the pairing tokens and socket tickets t3 writes here.
      "${home}/.t3/userdata/logs/boot-service.log"
      "${home}/.t3/userdata/logs/server-child.log"
      "${home}/.t3/userdata/logs/relay-client.ndjson"
      "${home}/.t3/userdata/logs/*.trace.ndjson"
    ];
  };

  my.tailnetRegistry.directory = {
    enable = true;
    tailscaleService.enable = true;
  };
  my.tailnetRegistry.hostChecks.syncthing = {
    enable = true;
    configFile = "${home}/Library/Application Support/Syncthing/config.xml";
    folderIds = [ syncthing.folderIds.commonplace ];
  };
  my.tailnetRegistry.darwinSystemDaemon = true;
  my.mediaFeeds = {
    enable = true;
    root = "/Users/bdsqqq/commonplace/03_media/one piece manga";
    polling.enable = true;
  };

  system.stateVersion = 6;
  nixpkgs = {
    hostPlatform = "aarch64-darwin";
    config.allowUnfree = true;
  };

  my.appPins.apps = [ "tailscale" "claude" "codex" ];
}
