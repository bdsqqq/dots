# hosts/mbp14.local/default.nix
# Enhanced host configuration with improved input handling
{ lib
, pkgs
, inputs
, systems ? [ ]
, pkgsFor ? null
, ...
}:
let
  syncthing = import ../../modules/syncthing/lib.nix { inherit lib; };
in
{
  imports = [
    inputs.home-manager.darwinModules.home-manager

    ../../modules/primary-user.nix
    ../../modules/agent-decoy
    ../../modules/nix
    ../../modules/lnr
    ../../modules/nix/nix-ld.nix
    ../../modules/ssh
    ../../modules/ssh/authorized-keys.nix
    ../../modules/tailscale
    ../../modules/tailnet-registry
    ../../modules/hue-control
    ../../modules/cloudflare/credential.nix
    ../../modules/mymind/credential.nix
    ../../modules/secrets
    ../../modules/fonts
    ../../modules/nix/auto-upgrade.nix
    ../../modules/syncthing
    ../../modules/terraria-sync
    ../../modules/backup/ssd-01
    ../../modules/bluetooth
    ../../modules/flatpak
    ../../modules/homebrew
    ../../modules/homebrew/environment.nix
    ../../modules/depot
    ../../modules/homebrew/best-effort.nix
    ../../modules/macos-defaults
    ../../modules/macos-shortcuts
    ../../modules/sleepless
    ../../modules/kanata
    ../../modules/dji-receiver-dictation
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
    ../../modules/company-money
    ../../modules/node-pnpm
    ../../modules/mise
    ../../modules/syncthing/automerge
    ../../modules/yt-dlp
    ../../modules/gallery-dl
    ../../modules/rust
    ../../modules/go
    ../../modules/fairy-name
    ../../modules/pi
    ../../modules/pi-roam
    ../../modules/rea
    ../../modules/t3-code/native-credentials.nix
    ../../modules/t3-code
    ../../modules/app-pins
    ../../modules/blood
    ../../modules/e-ink-glass
    ../../modules/ghostty
    ../../modules/rex
    ../../modules/open-display
    ../../modules/vscodium
    ../../modules/zed
    ../../modules/obsidian
    ../../modules/mpv
    ../../modules/1password
    ../../modules/orbstack
    ../../modules/obs
    ../../modules/helium/remotes.nix
    ../../modules/gaming
  ];

  my.cliProxyApi = {
    peering.enable = true;
    hub = {
      enable = true;
      publish = false;
    };
    baseUrl = "http://127.0.0.1:8317";
  };
  my.t3Code.credentialSync.enable = true;
  my.cloudflare.credential.required = true;
  # its secrets file is encrypted only to the key mbp-m2 shares with the user;
  # other hosts keep the pi extension's decrypt-on-demand fallback.
  my.mymind.credential.required = true;
  my.annasArchive.enable = true;
  nix.settings = {
    min-free = 10 * 1024 * 1024 * 1024;
    max-free = 20 * 1024 * 1024 * 1024;
  };

  my.transcription.enable = true;
  # the wrapper pins account and client, so plain `gog ...` works without flags.
  # secrets.yaml is encrypted to the key mbp-m2 shares with the user.
  my.gog = {
    enable = true;
    account = "igorbedesqui@gmail.com";
    client = "amp-gcloud-cli";
  };
  my.depot = {
    organizationId = "jh98292fq5";
    credential.required = true;
  };
  my.terrariaSync = {
    enable = true;
    devices = [ "ipd" "mmn-m4" ];
  };

  homebrew = {
    casks = [
      # System utilities
      "cleanshot"
      "tailscale-app"

      # Development tools
      "tableplus"

      # Creative/Media tools
      "figma"
      "obs"
      "transmission"

      # Productivity applications
      "linear"
      "vscodium"

      # Entertainment/Gaming
      "steam"
    ];
  };

  # Home Manager module is enabled at flake level.
  home-manager = {
    useGlobalPkgs = true;
    useUserPackages = true;
    extraSpecialArgs = {
      inherit inputs systems pkgsFor;
      isDarwin = true;
      hostSystem = "aarch64-darwin";
      headMode = "graphical";
    };
    users.bdsqqq =
      { lib
      , pkgs
      , config
      , ...
      }:
      {
        home.username = "bdsqqq";
        home.homeDirectory = "/Users/bdsqqq";
        home.stateVersion = "25.05";
        programs.home-manager.enable = true;

        # Unconfigured host-selected programs
        home.packages = with pkgs; [
          coreutils
          exiftool
          sops
          age
          pscale
          ripgrep
          ast-grep
          fd
          bat
          eza
          ctop
          lazydocker
          curl
          wget
          jq
          yq
          tree
          p7zip
          cloc
          stow
          yazi
          tmux
          ffmpeg
          httpie
          fastfetch
          mkcert
          libimobiledevice
          ifuse
          rclone
          qpdf
          axiom-cli
          hcloud
          opentofu
          ollama
          lua-language-server
          stylua
          typescript
          typescript-language-server
          nil
          nixfmt
          statix
        ];

        home.activation.kindleLibrary = lib.hm.dag.entryBetween [ "linkGeneration" ] [ "writeBoundary" ] ''
          mkdir -p ${lib.escapeShellArg "${config.home.homeDirectory}/kindle/one piece"}
        '';
        home.file."commonplace/01_files/kindle".source =
          config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/kindle";

        # declarative syncthing settings; the feature module owns the daemon.
        services.syncthing = {
          enable = true;
          overrideFolders = true;
          overrideDevices = true;
          # use guiAddress (not settings.gui.address) - home-manager's init script
          # PATCHes guiAddress after PUTting settings.gui, so settings.gui.address gets overwritten
          guiAddress = "0.0.0.0:8384";

          settings = {
            options = {
              urAccepted = -1;
              globalAnnounceEnabled = false;
              localAnnounceEnabled = false;
              relaysEnabled = false;
              natEnabled = false;
            };

            devices = syncthing.devicesFor [
              "mbp-m5"
              "htz-relay"
              "lgo-z2e"
              "mmn-m4"
              "iph16"
              "ipd"
              "kindle"
            ];

            folders = {
              commonplace = syncthing.folderFor "commonplace" config.home.homeDirectory true [
                "mbp-m5"
                "htz-relay"
                "lgo-z2e"
                "mmn-m4"
                "iph16"
                "ipd"
              ]
                { label = "commonplace"; };
              pi-sessions = syncthing.folderFor "pi-sessions" config.home.homeDirectory true [
                "mbp-m5"
                "lgo-z2e"
              ] { };
              helium-remotes = syncthing.folderFor "helium-remotes" config.home.homeDirectory true [
                "htz-relay"
                "lgo-z2e"
              ]
                { };
              kindle = syncthing.folderFor "kindle" config.home.homeDirectory true [
                "kindle"
                "mmn-m4"
                "iph16"
              ]
                { };
            };
          };
        };

        # fix: home-manager syncthing doesn't set RunAtLoad, so manually override
        launchd.agents.syncthing.config.RunAtLoad = true;
        launchd.agents.syncthing-init.config.RunAtLoad = true;
      };
  };

  # Host-specific settings
  # System identification for multi-host setups
  networking = {
    hostName = "mbp-m2.local";
    localHostName = "mbp-m2";
    computerName = "mbp-m2";
  };

  users.users.bdsqqq.home = "/Users/bdsqqq";
  system.primaryUser = "bdsqqq";
  my.primaryUser = "bdsqqq";
  # the name in .sops.yaml of the key this machine decrypts with: it holds the owner's ssh key.
  my.secrets.recipient = "user_bdsqqq";
  my.hueControl = {
    enable = true;
    runDaemon = false;
  };
  my.openDisplay = {
    launchAtLogin = false;
    mode = "mirror";
    wifiServiceName = "iPad";
  };
  # Bootstrap aarch64-linux guest builds without making the 16 GB storage host
  # carry a second build VM alongside the household appliance.
  nix = {
    linux-builder.enable = true;
    settings.trusted-users = [ "@admin" ];
  };
  my.tailnetRegistry.hostChecks.syncthing = {
    enable = true;
    configFile = "/Users/bdsqqq/Library/Application Support/Syncthing/config.xml";
    folderIds = [ syncthing.folderIds.commonplace ];
  };
  my.tailnetRegistry.services.syncthing = {
    title = "syncthing";
    description = "mbp-m2 synchronization status";
    target = "http://127.0.0.1:8384";
    scheme = "https";
    port = 8385;
    healthPath = "/";
    access.tailnet = "owner";
  };
  # self-updating apps record their own updates into tracked pins.
  my.appPins.apps = [ "rex" "helium" "obs" "t3-code" "tailscale" "tldraw" "claude" "codex" "pi-roam" ];
  my.piRoam.server.enable = true;
  # tldraw office rewrites its bundled skill through the live skills link; publish it,
  # but only from a tldraw at or above its pin, so an older app can't downgrade it.
  my.appPins.files = [{ name = "tldraw-skill"; path = "modules/agents/skills/tldraw-offline/SKILL.md"; app = "tldraw"; }];
  # Helium ships with Sparkle checks off; update it like the other pinned apps.
  system.defaults.CustomUserPreferences."net.imput.helium" = {
    SUEnableAutomaticChecks = true;
    SUAutomaticallyUpdate = true;
  };

  my.heliumRemotes = {
    enable = true;
    tabsExtension.enable = true;
  };

  system.stateVersion = 6;
  nixpkgs = {
    hostPlatform = "aarch64-darwin";
    config.allowUnfree = true;
  };
}
