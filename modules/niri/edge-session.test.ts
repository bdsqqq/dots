import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hidesFromCapture } from "../quickshell/primitives/niri.ts";

// Evaluate the real service scripts but never start a client or touch an input device.
const dir = mkdtempSync(join(tmpdir(), "niri-session-"));
mkdirSync(join(dir, "bin"));
function stub(name: string, script: string) {
  writeFileSync(join(dir, "bin", name), `#!/usr/bin/env bash\n${script}\n`, { mode: 0o755 });
}
for (const tool of ["timeout", "grep", "rm"]) stub(tool, `exec ${tool} "$@"`);
stub("niri", '[[ $1 == validate && $VALID == 1 ]]');
stub("udevadm", "echo ID_INPUT_TOUCHSCREEN=1");
stub("jq", "exit 0");
stub("lisgd", 'printf "%s\\n" "$@"');
stub("quickshell", 'echo "$QS_EDGE_STREAM:$QS_NAVIGATION"');

const scripts = JSON.parse(execFileSync("nix", ["eval", "--impure", "--json", "--expr", `
  let
    dir = ${JSON.stringify(dir)};
    lib = { hasInfix = _: _: true; optionalString = b: s: if b then s else ""; };
    pkgs = {
      inherit lib;
      writeShellScript = _: script: script;
      writeShellScriptBin = _: script: script;
      niri = dir; systemd = dir; jq = dir; lisgd.overrideAttrs = _: dir; quickshellWrapped = dir;
      coreutils = dir; gnugrep = dir;
    };
    args = {
      inherit pkgs lib;
      config.networking.hostName = "lgo-z2e";
      hostSystem = "x86_64-linux";
      inputs.quickshell.packages.x86_64-linux.default = dir;
    };
    shell = (import ../quickshell/default.nix args).home-manager.users.bdsqqq { config = {}; inherit lib; };
    home = import ./home.nix (args // { osConfig = args.config; });
    other = import ./edge-session.nix { networking.hostName = "another-host"; };
    niri = import ./session-config.nix { inherit pkgs; niri = dir; config = "session.kdl"; shellEdges = true; };
  in assert !other.enabled && other.active == "false"; {
    pre = niri.ExecStartPre;
    shell = shell.systemd.user.services.quickshell.Service.ExecStart;
    lisgd = home.systemd.user.services.lisgd-niri.Service.ExecStart;
  }
`], { cwd: import.meta.dirname, encoding: "utf8" })) as Record<"pre" | "shell" | "lisgd", string>;

function run(script: string, env: Record<string, string>) {
  return execFileSync("bash", ["-c", script], {
    env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: dir, XDG_CONFIG_HOME: dir, ...env },
    encoding: "utf8",
  }).trim();
}

test("only a fresh, validated session with the live edge handler opts in", () => {
  const qs = join(dir, "quickshell");
  mkdirSync(qs);
  const start = (VALID = "1") => {
    run(scripts.pre.slice(1), { VALID });
    return readFileSync(join(dir, "niri-config.env"), "utf8").trim();
  };
  writeFileSync(join(qs, "Navigation.qml"), "navigation");
  writeFileSync(join(qs, "shell.qml"), "QS_NAVIGATION");
  assert.match(start(), /NIRI_SHELL_EDGE=0$/);
  writeFileSync(join(qs, "shell.qml"), "QS_NAVIGATION QS_EDGE_STREAM edgeStreamReady");
  assert.match(start(), /NIRI_SHELL_EDGE=0$/);
  writeFileSync(join(qs, "EdgeStream.qml"), "stream");
  writeFileSync(join(qs, "shell.qml"), "QS_NAVIGATION QS_EDGE_STREAM");
  assert.match(start(), /NIRI_SHELL_EDGE=0$/);
  writeFileSync(join(qs, "shell.qml"), "QS_NAVIGATION QS_EDGE_STREAM edgeStreamReady");
  assert.equal(start(), "NIRI_CONFIG=session.kdl\nNIRI_SHELL_EDGE=1");
  assert.equal(start("0"), "NIRI_SHELL_EDGE=0");
});

test("restarts share the compositor's choice, ignoring stale flags and other sockets", () => {
  const lisgd = scripts.lisgd.replace("/dev/input/event*", "fake").replace(/\/bin\/lisgd-niri$/, "");
  const vm = lisgd.split("\n").filter(line => !(line.includes("-g '1,") && line.includes("niri msg action"))).join("\n");
  for (const [socket, marker, active] of [["", "", false], ["a", "", false], ["a", "b", false], ["*", "a", false], ["a", "a", true]] as const) {
    const env = { NIRI_SOCKET: socket, NIRI_SHELL_EDGE_SOCKET: marker, QS_NAVIGATION: "1", QS_EDGE_STREAM: "1" };
    assert.equal(run(scripts.shell, env), active ? "1:1" : ":");
    for (const [script, singles] of [[lisgd, 11], [vm, 4]] as const) {
      const args = run(script, env).split("\n");
      assert.equal(args.filter(arg => arg.startsWith("1,")).length, active ? 0 : singles);
      assert.deepEqual(args.filter(arg => /^[2-5],/.test(arg)), []);
      // without bindings lisgd would use its compiled-in ones, so it mustn't run.
      assert.equal(args.includes("-d"), !active);
      // at login the touchscreen may not be there yet. failing would restart it forever.
      if (active) run(script.replace("fake", "/nonexistent/*"), env);
    }
  }
});

test("the session hides feedback from the shell's own captures", () => {
  const config = readFileSync(new URL("./lgo-z2e.kdl", import.meta.url), "utf8").replace(/^include .*$/m, "");
  assert.equal(hidesFromCapture(config, ["quickshell-edge-feedback"]).panels, "shown");
});
