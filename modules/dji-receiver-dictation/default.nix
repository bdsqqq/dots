{
  config,
  options,
  lib,
  pkgs,
  hostSystem ? null,
  ...
}:

let
  cfg = config.my.djiReceiverDictation;
  isDarwin = lib.hasInfix "darwin" hostSystem;
  isLinux = lib.hasInfix "linux" hostSystem;
  user = config.my.primaryUser;

  # The shared contract both adapters implement: a short press of the link
  # button makes this receiver emit HID Consumer Volume Increment (0x0C/0xE9).
  # Each adapter rewrites that usage, for this device only, to F18, then turns
  # F18 into the dictation trigger.
  receiver = {
    vendorId = 11427; # 0x2CA3, DJI
    productId = 16401; # 0x4011, DJI Mic mobile receiver
  };

  # macOS: kanata owns the shortcut because Raycast ignores synthetic events
  # posted from an event tap; the virtual key is defined in kanata.kbd.
  kanataVirtualKey = "dji-dictation";
  kanataConfig = ../kanata/kanata.kbd;

  hidutilMatching = builtins.toJSON {
    VendorID = receiver.vendorId;
    ProductID = receiver.productId;
  };
  hidutilMapping = builtins.toJSON {
    UserKeyMapping = [
      {
        HIDKeyboardModifierMappingSrc = 51539607785; # 0xC000000E9 consumer volume increment
        HIDKeyboardModifierMappingDst = 30064771181; # 0x70000006D keyboard F18
      }
    ];
  };

  darwinAgent = pkgs.stdenv.mkDerivation {
    pname = "dji-receiver-dictation";
    version = "2";
    src = ./dji-receiver-dictation.c;
    dontUnpack = true;

    buildPhase = ''
      runHook preBuild
      $CC -std=c11 -fblocks -Wall -Wextra -Werror \
        "$src" -framework ApplicationServices -framework Carbon \
        -o dji-receiver-dictation
      runHook postBuild
    '';

    doCheck = true;
    checkPhase = ''
      runHook preCheck
      ./dji-receiver-dictation --self-test
      runHook postCheck
    '';

    installPhase = ''
      runHook preInstall
      install -Dm755 dji-receiver-dictation "$out/bin/dji-receiver-dictation"
      runHook postInstall
    '';
  };

  hasKanata = options ? my && options.my ? kanata;
  kanataPort = if hasKanata then config.my.kanata.tcpPort else null;
in
{
  options.my.djiReceiverDictation = {
    enable = lib.mkEnableOption "dictation trigger on the DJI Mic receiver's link button";

    command = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      example = [ "voxtype" "record" "toggle" ];
      description = ''
        Linux only: the command niri spawns when the receiver button is pressed.
        macOS always presses the kanata virtual key bound to Raycast dictation.
      '';
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        assertions = [
          {
            assertion = isDarwin || isLinux;
            message = "my.djiReceiverDictation supports only macOS and Linux";
          }
        ];
      }

      (lib.optionalAttrs isDarwin {
        # The agent drives kanata's virtual key over its loopback control port.
        # Request it here; a host can still choose a different port.
        my = lib.optionalAttrs hasKanata { kanata.tcpPort = lib.mkDefault 5829; };

        assertions = [
          {
            assertion = hasKanata;
            message = "my.djiReceiverDictation on macOS needs modules/kanata imported";
          }
          {
            assertion = kanataPort != null;
            message = "my.djiReceiverDictation on macOS needs kanata's control port; my.kanata.tcpPort is null";
          }
          {
            assertion = lib.hasInfix "${kanataVirtualKey} " (builtins.readFile kanataConfig);
            message = "my.djiReceiverDictation needs the `${kanataVirtualKey}` virtual key in modules/kanata/kanata.kbd";
          }
        ];

        home-manager.users.${user} =
          { config, lib, ... }:
          let
            # TCC approves a path plus signature, so the agent is signed outside
            # the Nix store at a path that survives rebuilds.
            stablePath = "${config.home.homeDirectory}/.local/libexec/dji-receiver-dictation";
            logDir = "${config.home.homeDirectory}/.local/state/log/dji-receiver-dictation";
          in
          {
            home.file.".local/state/log/dji-receiver-dictation/.keep".text = "";

            home.activation.installDjiReceiverDictation =
              lib.hm.dag.entryBetween [ "setupLaunchAgents" ] [ "writeBoundary" ]
                ''
                  if [[ -v DRY_RUN ]]; then
                    echo "would install and sign ${stablePath}"
                  else
                    (
                      # A certificate keeps Accessibility approval across rebuilds;
                      # without one, sign ad hoc and re-approve after changes.
                      identity="$(/usr/bin/security find-identity -v -p codesigning 2>/dev/null \
                        | /usr/bin/awk -F'"' '/Apple Development/ { print $2; exit }')"
                      identity="''${identity:--}"
                      stamp=${lib.escapeShellArg "${darwinAgent}"}" $identity"

                      generation=${lib.escapeShellArg "${stablePath}.generation"}
                      if [[ -x ${lib.escapeShellArg stablePath} ]] \
                        && [[ "$(/bin/cat "$generation" 2>/dev/null || true)" == "$stamp" ]] \
                        && /usr/bin/codesign --verify --strict ${lib.escapeShellArg stablePath} 2>/dev/null; then
                        exit 0
                      fi

                      mkdir -p ${lib.escapeShellArg (builtins.dirOf stablePath)}
                      stage="$(mktemp ${lib.escapeShellArg "${builtins.dirOf stablePath}/.dji-receiver-dictation.XXXXXX"})"
                      cleanup_dji_receiver_dictation() { rm -f "$stage"; }
                      trap cleanup_dji_receiver_dictation EXIT

                      install -m 0755 ${darwinAgent}/bin/dji-receiver-dictation "$stage"
                      /usr/bin/codesign --force --timestamp=none \
                        --sign "$identity" \
                        --identifier com.bdsqqq.dji-receiver-dictation "$stage"
                      /usr/bin/codesign --verify --strict "$stage"
                      mv -f "$stage" ${lib.escapeShellArg stablePath}
                      printf '%s\n' "$stamp" >"$generation"
                    )
                  fi
                '';

            launchd.agents.dji-receiver-dictation = {
              enable = true;
              config = {
                ProgramArguments = [
                  stablePath
                  hidutilMatching
                  hidutilMapping
                  (toString kanataPort)
                  kanataVirtualKey
                ];
                EnvironmentVariables.DJI_RECEIVER_DICTATION_GENERATION = "${darwinAgent}";
                RunAtLoad = true;
                KeepAlive.SuccessfulExit = false;
                ProcessType = "Background";
                ThrottleInterval = 10;

                # Relaunch when the receiver is plugged in so the per-device
                # hidutil mapping is reapplied.
                LaunchEvents."com.apple.iokit.matching" = {
                  "com.bdsqqq.dji-receiver-dictation.connected" = {
                    IOMatchLaunchStream = true;
                    IONotificationType = "IOServicePublish";
                    IOProviderClass = "IOHIDEventService";
                    VendorID = receiver.vendorId;
                    ProductID = receiver.productId;
                  };
                };

                StandardOutPath = "${logDir}/agent.log";
                StandardErrorPath = "${logDir}/agent.log";
              };
            };
          };
      })

      (lib.optionalAttrs isLinux {
        assertions = [
          {
            assertion = cfg.command != [ ];
            message = "my.djiReceiverDictation on Linux needs my.djiReceiverDictation.command";
          }
          {
            assertion = config.programs.niri.enable or false;
            message = "my.djiReceiverDictation on Linux binds the trigger in niri; enable programs.niri";
          }
        ];

        # hwdb scancodes for consumer usages are page<<16 | usage.
        services.udev.extraHwdb = ''
          evdev:input:b0003v${lib.toHexString receiver.vendorId}p${lib.toHexString receiver.productId}*
           KEYBOARD_KEY_c00e9=f18
        '';

        # xkeyboard-config maps evdev KEY_F18 to XF86Launch9.
        home-manager.users.${user}.programs.niri.settings.binds."XF86Launch9".action.spawn = cfg.command;
      })
    ]
  );
}
