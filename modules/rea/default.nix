# REA (reverse engineer anything): an MCP server and CLI that drives
# decompilers and inspection tools. See ./README.md.
#
# - pnpm installs rea-agents from ./package.json into ./node_modules on
#   activation; bump it there, not in nix.
# - nix supplies the engines. the `rea` launcher selects each one through
#   REA's own settings, so the MCP server sees them regardless of how pi was
#   started.
# - ./pi.ts registers the MCP server and ./package.json exposes the bundled
#   skill; pi loads both because this directory is in pi's `packages`.
{ config, lib, ... }:
let
  reaDir = "${config.my.paths.commonplace}/01_files/nix/modules/rea";
in
{
  # REA finds it at /Applications/Hopper Disassembler.app; the free demo mode
  # is enough. nixpkgs' hopper is linux-only.
  homebrew.casks = [ "hopper-disassembler" ];

  home-manager.users.bdsqqq =
    { pkgs, lib, ... }:
    let
      nodejs = pkgs.nodejs_latest;
      pnpm = pkgs.pnpm_12;

      # REA accepts WABT >=1.0.42 <1.1.0; nixpkgs is still on 1.0.41.
      wabt = pkgs.wabt.overrideAttrs (finalAttrs: _: {
        version = "1.0.42";
        src = pkgs.fetchFromGitHub {
          owner = "WebAssembly";
          repo = "wabt";
          tag = finalAttrs.version;
          hash = "sha256-33XpYt42Jw2xfwBR64jVI3VYVIKD1YjND9SSI6CdkaM=";
          fetchSubmodules = true;
        };
      });

      # not in nixpkgs. REA pins this exact release and checksum.
      jadxMcpJar = pkgs.fetchurl {
        url = "https://github.com/1013503897/jadx-headless-mcp/releases/download/v0.8.0/jadx-headless-mcp-0.8.0-all.jar";
        hash = "sha256-S5oBwjhFwSPCF4QBgtK18sJqfKIN7D0IgQsxD8gKI3I=";
      };

      jdk = pkgs.jdk25;

      # REA settings, all absolute. engines left out here: sigrok (REA wants
      # exactly 0.7.2, nixpkgs ships a 0.8 snapshot), unblob/wakaru/pwntools
      # (REA gates them to linux), IDA/JEB (paid).
      engineEnv = {
        JAVA_HOME = jdk.home;
        GHIDRA_INSTALL_DIR = "${pkgs.ghidra}/lib/ghidra";
        REA_JADX_MCP_JAR = "${jadxMcpJar}";
        REA_KUNA_COMMAND = lib.getExe' pkgs.kuna "kuna";
        REA_RIZIN_COMMAND = lib.getExe' pkgs.rizin "rizin";
        REA_APKTOOL_COMMAND = lib.getExe' pkgs.apktool "apktool";
        REA_YARA_COMMAND = lib.getExe' pkgs.yara "yara";
        REA_WABT_BIN_DIRECTORY = "${wabt}/bin";
        REA_TSHARK_COMMAND = lib.getExe' pkgs.wireshark-cli "tshark";
        REA_CAPINFOS_COMMAND = lib.getExe' pkgs.wireshark-cli "capinfos";
        REA_MITMDUMP_COMMAND = lib.getExe' pkgs.mitmproxy "mitmdump";
        REA_ADB_PATH = lib.getExe' pkgs.android-tools "adb";
        REA_OBJDUMP_COMMAND = lib.getExe' pkgs.binutils "objdump";
        REA_ILSPY_CMD_PATH = lib.getExe' pkgs.ilspycmd "ilspycmd";
      };

      # runs the live pnpm install, so `pnpm up --dir modules/rea` takes effect
      # without a rebuild. only the engine selection is baked in.
      rea = pkgs.writeShellScriptBin "rea" ''
        ${lib.concatStrings (lib.mapAttrsToList (k: v: "export ${k}=${lib.escapeShellArg v}\n") engineEnv)}
        exec "${nodejs}/bin/node" "${reaDir}/node_modules/rea-agents/scripts/rea.mjs" "$@"
      '';
    in
    {
      home.packages = [
        rea
        # engines on PATH too, for using them directly and for REA paths that
        # look them up instead of reading a setting.
        pkgs.ghidra
        pkgs.jadx
        pkgs.rizin
        pkgs.frida-tools
        pkgs.apktool
        pkgs.yara
        wabt
        pkgs.wireshark-cli
        pkgs.android-tools
      ];

      # a failed install (registry down, release-age policy) must not abort the
      # rest of home-manager activation; rerun by hand to catch up.
      home.activation.installRea = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
        (
          set -euo pipefail
          export CI=true
          export NODE_NO_WARNINGS=1
          export PATH="${lib.makeBinPath [ nodejs pnpm pkgs.gnumake pkgs.python3 ]}:$PATH"
          "${pnpm}/bin/pnpm" install \
            --dir "${reaDir}" \
            --frozen-lockfile \
            --reporter=append-only
        ) || echo "rea: pnpm install failed; run 'pnpm install --dir ${reaDir} --frozen-lockfile' manually" >&2
      '';
    };
}
