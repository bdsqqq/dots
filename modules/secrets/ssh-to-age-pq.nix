# the ssh-to-age-pq command. it names every program by store path because
# sops-nix runs it during activation with an empty PATH.
{ pkgs }:
pkgs.writeShellScriptBin "ssh-to-age-pq" ''
  # sops runs SOPS_AGE_KEY_CMD once for every age stanza it tries and passes
  # that stanza's recipient. a post-quantum identity cannot open a classical
  # stanza, so answer those here instead of paying node's startup each time.
  if [ "''${1-}" = identity ]; then
    case "''${SOPS_AGE_RECIPIENT-age1pq1}" in
      age1pq1*) ;;
      *) exit 0 ;;
    esac
  fi
  export PATH=${pkgs.lib.makeBinPath [ pkgs.age pkgs.sops ]}''${PATH:+:$PATH}
  exec ${pkgs.nodejs_24}/bin/node --disable-warning=ExperimentalWarning ${./ssh-to-age-pq.ts} "$@"
''
