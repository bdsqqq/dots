# see ./volume-key.c. `builtin` replaces the connector prefixes of the built-in
# panel, for the VM test.
{ lib, runCommandCC, cjson, builtin ? null }:
runCommandCC "niri-volume-key" { buildInputs = [ cjson ]; meta.mainProgram = "niri-volume-key"; } ''
  mkdir -p $out/bin
  $CC -std=gnu11 -O2 -Wall -Wextra -Werror \
    ${lib.optionalString (builtin != null) "'-DBUILTIN=\"${builtin}\"'"} \
    ${./volume-key.c} -lcjson -o $out/bin/niri-volume-key
''
