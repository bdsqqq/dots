# serviceConfig for niri.service: start from `config` if this niri accepts it, else
# as without it, from ~/.config/niri/config.kdl. niri given a config that is missing
# or wrong starts with its stock defaults instead, a session without the user's config.
{ pkgs, niri, config, shellEdges ? false }: {
  ExecStartPre = "-${pkgs.writeShellScript "niri-session-config" ''
    env="$XDG_RUNTIME_DIR/niri-config.env"
    ${pkgs.coreutils}/bin/rm -f "$env"
    valid=0
    if ${pkgs.coreutils}/bin/timeout 5 ${niri}/bin/niri validate -c ${config}; then
      echo "NIRI_CONFIG=${config}" > "$env" && valid=1
    fi
    ${pkgs.lib.optionalString shellEdges ''
      # the editable shell may trail the system generation. decide once,
      # before niri imports the socket and releases graphical-session.target.
      edge=0
      qs="''${XDG_CONFIG_HOME:-$HOME/.config}/quickshell"
      if [[ $valid == 1 && -s "$qs/Navigation.qml" && -s "$qs/EdgeStream.qml" ]] &&
          ${pkgs.gnugrep}/bin/grep -Fq 'QS_EDGE_STREAM' "$qs/shell.qml" &&
          ${pkgs.gnugrep}/bin/grep -Fq 'edgeStreamReady' "$qs/shell.qml"; then
        edge=1
      fi
      echo "NIRI_SHELL_EDGE=$edge" >> "$env"
    ''}
  ''}";
  # read after ExecStartPre. "-": it may not be there.
  EnvironmentFile = "-%t/niri-config.env";
}
