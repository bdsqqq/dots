{ lib, headMode ? "graphical", ... }:
# browse (opencode.ai) drives the user's Helium through an extension. The
# binary self-updates from the stable channel, so nix only seeds it when absent
# and never pins or overwrites it. MCP wiring lives in modules/pi/mcp.json.
# Only graphical hosts carry it: the browser it drives must be one the user can
# see. No cross-host access is configured: the relay stays on loopback. See
# README.md before changing that.
# Pairing the extension in Helium is manual: run `browse install` once.
lib.optionalAttrs (headMode == "graphical") {
  home-manager.users.bdsqqq = { pkgs, lib, ... }: {
    home.activation.seedBrowse = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
      if [ ! -x "$HOME/.local/bin/browse" ]; then
        export PATH="${lib.makeBinPath [ pkgs.curl pkgs.coreutils pkgs.gnutar pkgs.gzip pkgs.gnused pkgs.gnugrep pkgs.gawk ]}:/usr/bin:/bin"
        # network failure must not break activation; rerun by hand to catch up.
        ${pkgs.curl}/bin/curl -fsSL https://opencode.ai/browse/install \
          | ${pkgs.bash}/bin/bash -s -- --no-setup \
          || echo "browse: seed failed; run the installer manually" >&2
      fi
    '';
  };
}
