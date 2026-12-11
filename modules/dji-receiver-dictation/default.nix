{ config
, lib
, pkgs
, hostSystem ? null
, ...
}:

let
  cfg = config.my.djiReceiverDictation;
  isDarwin = lib.hasInfix "darwin" hostSystem;
  isLinux = lib.hasInfix "linux" hostSystem;
  user = config.my.primaryUser;

  # The remote shutter press is a consumer-control event, not a keyboard key.
  receiver = {
    vendorId = 11427; # 0x2CA3, DJI
    productId = 16401; # 0x4011, DJI Mic mobile receiver
  };

  hidutilMatching = builtins.toJSON {
    VendorID = receiver.vendorId;
    ProductID = receiver.productId;
  };
  hidutilMapping = builtins.toJSON {
    UserKeyMapping = [
      {
        HIDKeyboardModifierMappingSrc = 51539607785; # 0xC000000E9 consumer volume increment
        HIDKeyboardModifierMappingDst = 30064771181; # 0x70000006D F18
      }
    ];
  };

  darwinAgent = pkgs.stdenv.mkDerivation {
    pname = "dji-receiver-dictation";
    version = "3";
    src = ./dji-receiver-dictation.c;
    dontUnpack = true;

    buildPhase = ''
      runHook preBuild
      $CC -std=c11 -fblocks -Wall -Wextra -Werror "$src" -o dji-receiver-dictation
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      install -Dm755 dji-receiver-dictation "$out/bin/dji-receiver-dictation"
      runHook postInstall
    '';
  };
in
{
  options.my.djiReceiverDictation = {
    command = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      example = [ "voxtype" "record" "toggle" ];
      description = ''
        Linux only: the command niri spawns when the receiver button is pressed.
      '';
    };
  };

  # Importing the module is the opt-in.
  config = lib.mkMerge [
    {
      assertions = [
        {
          assertion = isDarwin || isLinux;
          message = "my.djiReceiverDictation supports only macOS and Linux";
        }
      ];
    }

    (lib.optionalAttrs isDarwin {
      home-manager.users.${user} =
        { config, ... }:
        let
          logDir = "${config.home.homeDirectory}/.local/state/log/dji-receiver-dictation";
        in
        {
          home.file.".local/state/log/dji-receiver-dictation/.keep".text = "";

          launchd.agents.dji-receiver-dictation = {
            enable = true;
            config = {
              ProgramArguments = [
                "${darwinAgent}/bin/dji-receiver-dictation"
                hidutilMatching
                hidutilMapping
              ];
              RunAtLoad = true;
              KeepAlive.SuccessfulExit = false;
              ProcessType = "Background";
              ThrottleInterval = 10;

              # hidutil mappings disappear when the device service is removed.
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
  ];
}
