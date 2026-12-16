{ lib
, inputs
, pkgs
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
    ../../modules/t3-code
    ../../modules/app-pins
    ../../modules/secrets
    ../../modules/fonts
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
    ../../modules/node-pnpm
    ../../modules/mise
    ../../modules/syncthing
    ../../modules/syncthing/automerge
    ../../modules/wikiman
    ../../modules/yt-dlp
    ../../modules/gallery-dl
    ../../modules/rust
    ../../modules/go
    ../../modules/fairy-name
    ../../modules/pi
    ../../modules/e-ink-glass
    ../../modules/ghostty
    ../../modules/rex
    ../../modules/open-display
    ../../modules/vscodium
    ../../modules/obsidian
    ../../modules/mpv
    ../../modules/iina
    ../../modules/1password
    ../../modules/obs
    ../../modules/helium/remotes.nix
  ];

  networking = {
    hostName = "mbp-m5.local";
    localHostName = "mbp-m5";
    computerName = "mbp-m5";
  };

  users.users.bdsqqq.home = "/Users/bdsqqq";
  system.primaryUser = "bdsqqq";
  my.primaryUser = "bdsqqq";
  my.transcription.enable = true;
  # the name in .sops.yaml of the key this machine decrypts with: it holds the owner's ssh key.
  my.secrets.recipient = "user_bdsqqq";
  my.cliProxyApi = {
    hub = {
      enable = true;
      publish = false;
    };
    baseUrl = "http://127.0.0.1:8317";
  };
  my.openDisplay = {
    launchAtLogin = false;
    mode = "mirror";
    wifiServiceName = "iPad";
  };
  # self-updating apps record their own updates into tracked pins.
  my.appPins.apps = [ "rex" "helium" "obs" "t3-code" "tailscale" "tldraw" "claude" "codex" ];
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

  nix = {
    linux-builder.enable = false;
    settings.trusted-users = [ "@admin" ];
  };

  homebrew.casks = [
    "cleanshot"
    "tailscale-app"
    "tableplus"
    "figma"
    "obs"
    "transmission"
    "linear"
    "vscodium"
  ];

  home-manager = {
    useGlobalPkgs = true;
    useUserPackages = true;
    extraSpecialArgs = {
      inherit inputs systems pkgsFor;
      isDarwin = true;
      hostSystem = "aarch64-darwin";
      headMode = "graphical";
    };
    users.bdsqqq = {
      home = {
        username = "bdsqqq";
        homeDirectory = "/Users/bdsqqq";
        stateVersion = "25.05";
        packages = with pkgs; [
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
          ollama
          lua-language-server
          stylua
          typescript
          typescript-language-server
          nil
          nixfmt
          statix
        ];
      };
      programs.home-manager.enable = true;

      # depot enforces SAML SSO; only its repos use this host-local, SSO-authorized key.
      # the private half stays on mbp-m5; other github.com remotes keep default routing.
      # https depot remotes are rewritten too so git never needs a token for them;
      # gh and browser auth are separate and unaffected.
      programs.ssh.settings.github-depot = {
        HostName = "github.com";
        User = "git";
        IdentityFile = "~/.ssh/id_ed25519_github_mbp_m5";
        IdentitiesOnly = true;
      };
      programs.git.settings.url."git@github-depot:depot/".insteadOf = [
        "git@github.com:depot/"
        "ssh://git@github.com/depot/"
        "https://github.com/depot/"
      ];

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
          devices = syncthing.devicesFor [
            "mbp-m2"
            "htz-relay"
            "lgo-z2e"
            "mmn-m4"
            "iph16"
            "ipd"
          ];
          folders = {
            commonplace = syncthing.folderFor "commonplace" "/Users/bdsqqq" true [
              "mbp-m2"
              "htz-relay"
              "lgo-z2e"
              "mmn-m4"
              "iph16"
              "ipd"
            ] { label = "commonplace"; };
            pi-sessions = syncthing.folderFor "pi-sessions" "/Users/bdsqqq" true [
              "mbp-m2"
              "lgo-z2e"
            ] { };
          };
        };
      };

      home.file.".local/state/syncthing/.keep".text = "";
      # linkGeneration creates this user-owned directory before launchd bootstrap.
      # only the marker is store-backed; launchd creates the mutable log itself.
      home.file.".local/state/log/helium-tabs-agent/.keep".text = "";
      launchd.agents = {
        helium-tabs-agent.config = {
          StandardOutPath = lib.mkForce "/Users/bdsqqq/.local/state/log/helium-tabs-agent/agent.log";
          StandardErrorPath = lib.mkForce "/Users/bdsqqq/.local/state/log/helium-tabs-agent/agent.log";
        };
        syncthing.config = {
          RunAtLoad = true;
          StandardOutPath = lib.mkForce "/Users/bdsqqq/.local/state/syncthing/stdout.log";
          StandardErrorPath = lib.mkForce "/Users/bdsqqq/.local/state/syncthing/stderr.log";
        };
        syncthing-init.config = {
          RunAtLoad = true;
          StandardOutPath = lib.mkForce "/Users/bdsqqq/.local/state/syncthing/init-stdout.log";
          StandardErrorPath = lib.mkForce "/Users/bdsqqq/.local/state/syncthing/init-stderr.log";
        };
        syncthing-automerge.config = {
          StandardOutPath = lib.mkForce "/Users/bdsqqq/.local/state/syncthing/automerge.log";
          StandardErrorPath = lib.mkForce "/Users/bdsqqq/.local/state/syncthing/automerge.log";
        };
      };
    };
  };

  system.stateVersion = 6;
  nixpkgs = {
    hostPlatform = "aarch64-darwin";
    config.allowUnfree = true;
  };
}
