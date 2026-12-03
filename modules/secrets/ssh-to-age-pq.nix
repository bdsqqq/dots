# the ssh-to-age-pq command. it names every program by store path because
# sops-nix runs it during activation with an empty PATH.
{ pkgs }:
pkgs.writeShellScriptBin "ssh-to-age-pq" ''
  export PATH=${pkgs.lib.makeBinPath [ pkgs.age pkgs.sops ]}''${PATH:+:$PATH}
  exec ${pkgs.nodejs_24}/bin/node --disable-warning=ExperimentalWarning ${./ssh-to-age-pq.ts} "$@"
''
