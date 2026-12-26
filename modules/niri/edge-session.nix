# niri --session imports both values together. neither a service restart
# nor a live QML edit should transfer a gesture to a second owner.
osConfig:
let enabled = (osConfig.networking.hostName or "") == "lgo-z2e";
in {
  inherit enabled;
  active = if enabled then
    ''[[ -n "''${NIRI_SOCKET:-}" && "''${NIRI_SHELL_EDGE_SOCKET:-}" == "$NIRI_SOCKET" ]]''
  else "false";
}
