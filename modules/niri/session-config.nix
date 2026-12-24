# serviceConfig for niri.service: start from `config` if this niri accepts it, else
# as without it, from ~/.config/niri/config.kdl. niri given a config that is missing
# or wrong starts with its stock defaults instead, a session without the user's config.
{ pkgs, niri, config }: {
  ExecStartPre = "-${pkgs.writeShellScript "niri-session-config" ''
    env="$XDG_RUNTIME_DIR/niri-config.env"
    ${pkgs.coreutils}/bin/rm -f "$env"
    if ${pkgs.coreutils}/bin/timeout 5 ${niri}/bin/niri validate -c ${config}; then
      echo "NIRI_CONFIG=${config}" > "$env"
    fi
  ''}";
  # read after ExecStartPre. "-": it may not be there.
  EnvironmentFile = "-%t/niri-config.env";
}
