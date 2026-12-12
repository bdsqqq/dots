/*
  Pure Nix module for syncthing device and folder definitions.

  Design rationale:
  - Pure Nix (not NixOS module) to work in both system-level and home-manager contexts
  - Single source of truth for device IDs and addresses
  - Composable functions for building host-specific configs
  - Platform-aware folder paths (darwin vs linux)

  Usage:
    let syncthing = import ./modules/syncthing/lib.nix;
    in {
      services.syncthing.settings.devices = syncthing.devicesFor [ "mbp-m2" "htz-relay" ];
    }
*/
{ lib }:

rec {
  /*
    All device definitions. `introducer` flag marks trusted devices that can
    introduce new devices to the mesh.
  */
  devices = {
    mbp-m5 = {
      id = "MJSGAAL-5HSLF5A-MWDQKMP-7TYXAEU-JREH45K-EN7FZ32-YATBON3-ZNGNWAK";
      addresses = [
        "tcp://mbp-m5:22000"
        "quic://mbp-m5:22000"
      ];
    };
    mbp-m2 = {
      id = "6QPGO5Z-ZBZZVDW-MCYFBKB-MGZQO47-GITV6C5-5YGBXLT-VWHNAQ4-5XMKDAG";
      addresses = [
        "tcp://mbp-m2:22000"
        "quic://mbp-m2:22000"
      ];
      introducer = true;
    };
    lgo-z2e = {
      id = "4B7Q2Z5-SNAOQJO-S4L4FSG-IBBV5XH-67DUXTW-L3Z3JT7-CUQCWP6-TKHP5AG";
      addresses = [
        "tcp://lgo-z2e:22000"
        "quic://lgo-z2e:22000"
      ];
    };
    htz-relay = {
      id = "HPMO7GH-P5UX4LC-OYSWWVP-XTMOUWL-QXUDAYH-ZJXXQDJ-QN677MY-QNQACQH";
      addresses = [
        "tcp://htz-relay:22000"
        "quic://htz-relay:22000"
      ];
    };
    mmn-m4 = {
      id = "V4DUGAF-IQ4VWXJ-SG34D6W-GQVAV2M-MLYN5N4-SP3EGGY-UM54TID-4U5PGQF";
      addresses = [
        "tcp://mmn-m4:22000"
        "quic://mmn-m4:22000"
      ];
    };
    iph16 = {
      id = "UQWK7BY-G5QIBW6-HVQ6LLN-QPO7EOS-YB55SW2-O5DJEXO-YF4IGZC-5ZCN3A3";
      addresses = [ "dynamic" ];
    };
    ipd = {
      id = "YORN2Q5-DWT444V-65WLF77-JHDHP5X-HHZEEFO-NKTLTYZ-M777AXS-X2KX6AF";
      addresses = [
        "tcp://ipd:22000"
        "quic://ipd:22000"
      ];
    };
    kindle = {
      id = "IOE3UB4-G5GKJ4C-BO5HWG3-HFY7TYZ-P6C5EVT-Q46ZJ4U-N2XEFRH-2LRAVQS";
      addresses = [
        "tcp://kindle:22000"
        "quic://kindle:22000"
      ];
    };
  };

  /*
    `devicesFor :: [String] -> AttrSet`
    Returns subset of devices for a host.
    Example: devicesFor [ "mbp-m2" "htz-relay" ] => { mbp-m2 = {...}; htz-relay = {...}; }
  */
  devicesFor =
    names:
    builtins.listToAttrs (
      builtins.map (name: {
        inherit name;
        value = devices.${name};
      }) names
    );

  /*
    pi's global settings. `sessionDir` there decides where pi (and SDK callers
    patched to honor it) store sessions, so the synced folder must follow it
    instead of repeating the path.
  */
  piSettings = builtins.fromJSON (builtins.readFile ../pi/settings.json);

  /*
    `piSessionsPath :: AttrSet -> String -> String`
    Resolves the session store for a home directory from pi settings. `~/` means
    `${home}/`. Unset or empty means pi's default. Relative values depend on the
    process cwd, and home or root would share far more than transcripts, so
    both fail evaluation.
  */
  piSessionsPath =
    settings: home:
    let
      configured = settings.sessionDir or "";
      # drop empty and `.` segments so `~/.` and `/.` cannot spell home or root
      normalize =
        path:
        let
          segments = lib.filter (s: s != "" && s != ".") (lib.splitString "/" path);
        in
        if lib.elem ".." segments then
          throw "pi sessionDir must not contain `..`, got: ${path}"
        else
          "/" + lib.concatStringsSep "/" segments;
      expanded =
        if configured == "" then
          "${home}/.pi/agent/sessions"
        else if configured == "~" then
          home
        else if lib.hasPrefix "~/" configured then
          "${home}/${lib.removePrefix "~/" configured}"
        else if lib.hasPrefix "/" configured then
          configured
        else
          throw "pi sessionDir must be absolute or start with ~/ to name a synced folder, got: ${configured}";
      resolved = normalize expanded;
    in
    # the store must sit below home: home itself, its ancestors and root would share far more than transcripts.
    # compared case-folded because macOS filesystems are usually case-insensitive; the original case is returned.
    if resolved == "/" || lib.hasPrefix (lib.toLower resolved + "/") (lib.toLower (normalize home) + "/") then
      throw "pi sessionDir must be a dedicated directory below home: syncing ${resolved} would share home or root"
    else
      resolved;

  /*
    `folderPaths :: String -> String -> Bool -> String`
    Returns the correct path for a folder given a host's home directory and
    whether the host is darwin.

    This is for home-relative folders. Hosts that sync a folder outside home
    should use `folderForPath`, otherwise folder names get appended twice
    (for example `/mnt/storage-01/commonplace/commonplace`).

    Folder path mapping:
    - commonplace: `${home}/commonplace`
    - prism-instances: darwin: `${home}/Library/Application Support/PrismLauncher/instances`
                        linux: `${home}/.local/share/PrismLauncher/instances`
      - pi-sessions: pi's `sessionDir` setting (modules/pi/settings.json), with
                     `~/` taken as `${home}/`; `${home}/.pi/agent/sessions` when unset
      - helium-remotes: `${home}/.local/share/helium-remotes`
      - kindle: `${home}/kindle`
  */
  folderPaths =
    name: home: isDarwin:
    let
      paths = {
        commonplace = "${home}/commonplace";
        prism-instances =
          if isDarwin then
            "${home}/Library/Application Support/PrismLauncher/instances"
          else
            "${home}/.local/share/PrismLauncher/instances";
        pi-sessions = piSessionsPath piSettings home;
        helium-remotes = "${home}/.local/share/helium-remotes";
        kindle = "${home}/kindle";
      };
    in
    paths.${name};

  stignoreDeletePatterns = [
    "**/node_modules"
    "**/.pnpm"
    "**/.pnpm-store"
    "**/.yarn"
    "**/.npm"
    "**/.bun"
    "**/go/pkg"
    "**/go/bin"
    "**/.cargo"
    "**/.stack"
    "**/dist"
    "**/build"
    "**/out"
    "**/coverage"
    "**/target"
    "**/generated"
    "**/.next"
    "**/.nuxt"
    "**/.astro"
    "**/.vite"
    "**/.parcel-cache"
    "**/.cache"
    "**/cache"
    "**/.output"
    "**/.turbo"
    "**/.vercel"
    "**/.netlify"
    "**/.million"
    "**/.svelte-kit"
    "**/.pytest_cache"
    "**/.mypy_cache"
    "**/.tox"
    "**/.venv"
    "**/.direnv"
    "**/.expo"
    "**/.angular"
    "**/.gradle"
    "**/.DS_Store"
    "**/Thumbs.db"
    "**/desktop.ini"
    "**/.Trashes"
    "**/tmp"
    "**/temp"
    "**/*.tmp"
    "**/*.temp"
    "**/*.log"
    "*.log"
    "**/*.swp"
    "**/*.swo"
    "**/*~"
    "**/result"
    "**/result-*"
    "01_files/nix/result"
    "01_files/nix/result-*"
  ];

  mkStignore =
    commonIgnore:
    let
      lines = lib.splitString "\n" commonIgnore;
      deletePatternSet = lib.genAttrs stignoreDeletePatterns (_: true);
      transformLine = line: if builtins.hasAttr line deletePatternSet then "(?d)(?i)${line}" else line;
    in
    lib.concatStringsSep "\n" (
      (builtins.map transformLine lines)
      ++ [
        ""
        "(?d)(?i).Trash"
        "(?d)(?i)**/.Trash/**"
        "(?d)(?i).Trashes"
        "(?d)(?i)**/.Trashes/**"
        "(?d)(?i)**/.DS_Store"
        "(?d)(?i)**/Thumbs.db"
        "(?d)(?i)**/desktop.ini"
        "(?d)(?i)/01_files/kindle"
        "**/.keep"
        ""
      ]
    );

  # Folder ID mapping for syncthing internal use.
  folderIds = {
    commonplace = "sqz7z-a6tfg";
    prism-instances = "prism-instances";
    pi-sessions = "pi-sessions";
    helium-remotes = "helium-remotes";
    kindle = "kindle";
    terraria-players = "terraria-players";
    terraria-worlds = "terraria-worlds";
  };

  /*
    `mkFolder :: String -> String -> [String] -> AttrSet -> AttrSet`
    Returns a full folder config for an explicit Syncthing folder path.

    Prefer this when the folder is not rooted at the user's home directory.
  */
  mkFolder =
    name: path: deviceNames: extraConfig:
    let
      baseConfig = {
        enable = true;
        id = folderIds.${name};
        label = name;
        inherit path;
        type = "sendreceive";
        rescanIntervalS = 3600;
        devices = deviceNames;
        versioning = {
          type = "trashcan";
          params.cleanoutDays = "30";
        };
      };
    in
    lib.recursiveUpdate baseConfig extraConfig;

  /*
    `folderFor :: String -> String -> Bool -> [String] -> AttrSet -> AttrSet`
    Returns a full folder config for a home-relative Syncthing folder.

    Parameters:
    - name: folder name (commonplace, prism-instances, pi-sessions, helium-remotes)
    - home: home directory path
    - isDarwin: whether the host is darwin
    - deviceNames: list of device names to share with
    - extraConfig: additional folder config to merge (optional, default {})

    Example:
      folderFor "commonplace" "/home/user" false [ "mbp-m2" "htz-relay" ] { type = "sendonly"; }
  */
  folderFor =
    name: home: isDarwin: deviceNames: extraConfig:
    mkFolder name (folderPaths name home isDarwin) deviceNames extraConfig;

  /*
    `folderForPath :: String -> String -> [String] -> AttrSet -> AttrSet`
    Backwards-compatible alias for explicit-path folder configs.
  */
  folderForPath = mkFolder;
}
