# shared font configuration for darwin and nixos. licensed fonts come from the
# private private-assets input; their packages are reachable from other
# modules (stylix) through `config.my.fonts`.
{ config, pkgs, lib, inputs, ... }:

let
  fromAssets = { pname, dir, kind, glob, description }:
    pkgs.stdenv.mkDerivation {
      inherit pname;
      version = inputs.private-assets.shortRev or "dirty";
      src = "${inputs.private-assets}/fonts/${dir}";
      dontConfigure = true;
      dontBuild = true;
      installPhase = ''
        runHook preInstall
        mkdir -p $out/share/fonts/${kind}/${pname}
        for file in "$src"/${glob}; do
          install -m644 "$file" $out/share/fonts/${kind}/${pname}/
        done
        runHook postInstall
      '';
      meta = {
        inherit description;
        platforms = lib.platforms.all;
        license = lib.licenses.unfree;
      };
    };

  berkeleyMono = fromAssets {
    pname = "berkeley-mono";
    dir = "berkeley-mono";
    kind = "opentype";
    glob = "*.otf";
    description = "Berkeley Mono - a love letter to the terminal";
  };

  # variable SF-Pro.ttf and SF-Pro-Italic.ttf carry every weight and the
  # SF Symbols glyphs (U+100000 plane) the quickshell launcher draws.
  sfPro = fromAssets {
    pname = "sf-pro";
    dir = "sf-pro";
    kind = "truetype";
    glob = "*.ttf";
    description = "SF Pro, Apple's system font, with SF Symbols";
  };
in {
  imports = [ ../github/nix-access-token.nix ];

  options.my.fonts = lib.mkOption {
    type = lib.types.attrsOf lib.types.package;
    readOnly = true;
    description = "Licensed font packages from private-assets, for modules that pick fonts (stylix).";
  };

  config = {
    my.github.nixAccessToken.enable = true;
    my.fonts = { inherit berkeleyMono sfPro; };
    fonts.packages = [ berkeleyMono sfPro pkgs.nerd-fonts.jetbrains-mono ];
  };
}
