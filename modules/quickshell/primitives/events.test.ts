/**
 * the shell's events (events.ts): never a credential, never a claim about files
 * that couldn't be read, never in the way of what it watches.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/events.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import type { ServiceEvent } from "../../service-events/events.ts";
import {
  beginEvent, eventContext, eventLineBytes, listenEvents, noIdentity, readIdentity, recordEvent, takeEventLines,
  type ShellIdentity,
} from "./events.ts";

beforeEach(() => {
  takeEventLines(noIdentity);
  listenEvents(() => 1000, null);
});
const me: ShellIdentity = { host: "lgo", startedAt: 0, context: { sourceAvailable: true, sourceHash: "0123456789abcdef" } };
const taken = (): ServiceEvent[] => takeEventLines(me).map((l) => JSON.parse(l) as ServiceEvent);

test("what explains an operation goes in as it is; unknown keys and impossible numbers don't", () => {
  const context = eventContext({
    query: "made up", ssid: "Example Net", path: "/home/me/x.json", error: "can't open\n/home/me/x.json\u007f", appId: "org.example.App",
    title: "a notification's", body: "its text", password: "hunter2",
    reasonCode: "can't open /home/me", trigger: "hello world", surface: "x".repeat(97), zone: "right",
    itemCount: NaN, stepCount: -1, exitCode: Infinity, typedCount: 4, sourceHash: "main", revision: "eabc5940",
    quickshellBuild: "/nix/store/abc", niriVersion: "latest; rm", sourceAvailable: "yes", toString: "x",
  });
  assert.deepEqual(context, { query: "made up", ssid: "Example Net", path: "/home/me/x.json", error: "can't open /home/me/x.json", appId: "org.example.App", zone: "right", typedCount: 4 });
});

test("a credential in a command's output is cut out", () => {
  for (const said of ["psk=hunter2 failed", 'password: "hunter2" failed', "Authorization: Bearer hunter2 failed", "api_key='hunter2' failed"])
    assert.match(String(eventContext({ error: said })["error"]), /\[redacted\] failed$/, said);
  assert.equal(eventContext({ error: "Unexpected token `}'" })["error"], "Unexpected token `}'");
});

test("a line stays under what journalctl's JSON exports, whatever its text", () => {
  for (const c of ["x", "é", "\u{1f600}", '"', "\\", "\n"]) {
    recordEvent("a.b", "background", "failed", 1, { error: "a" + c.repeat(9000), path: c.repeat(9000), query: c.repeat(9000), appId: c.repeat(9000) });
    const line = takeEventLines(me)[0]!;
    assert.ok(Buffer.byteLength(line) <= eventLineBytes, `${c}: ${Buffer.byteLength(line)}`);
    assert.ok(String((JSON.parse(line) as ServiceEvent & { context: { error: string } }).context.error).startsWith("a"));
    assert.ok(Buffer.from(line).toString() === line, "no half of a character");
  }
});

test("a listener or a clock that throws never reaches the operation", () => {
  listenEvents(() => { throw new Error("gone"); }, () => { throw new Error("gone"); });
  const run = beginEvent("a.b", "background");
  assert.equal(run.finish("failed"), true);
  assert.equal(taken().length, 1);
});

const answer = (over: Record<string, string> = {}): string => Object.entries({
  host: "lgo-z2e.local", hash: "de5094160b6ae99f9c6db9db0c968e24bb9233167b14516d7f39eba1b2856e87", changed: "1000.5",
  quickshell: "/nix/store/774a7dz2fl6v75sgxs626i57s7k7idmv-quickshell-wrapped-0.3.2/bin/.quickshell-wrapped",
  niri: "/nix/store/5hc8f5whs3hjynk8pbxjmw6xwv8x6mkh-niri-26.04-unstable-1c42182/bin/niri",
  revision: "a".repeat(40), reload: "2000.25", ...over,
}).map(([k, v]) => `${k} ${v}`).join("\n") + "\n";

test("identity: hash, commit and builds, without a path", () => {
  const id = readIdentity(answer(), 1500_000);
  assert.equal(id.host, "lgo-z2e");
  assert.deepEqual(eventContext(id.context), {
    sourceAvailable: true, sourceHash: "de5094160b6ae99f", revision: "a".repeat(40),
    quickshellVersion: "0.3.2", quickshellBuild: "774a7dz2fl6v75sgxs626i57s7k7idmv",
    niriVersion: "26.04-unstable-1c42182", niriBuild: "5hc8f5whs3hjynk8pbxjmw6xwv8x6mkh",
  });
  assert.equal(readIdentity(answer(), null).startedAt, 2000_250);
});

test("identity: files that changed after the load began are never claimed as running", () => {
  for (const [text, launched] of [[answer({ changed: "1500.1" }), 1500_000], [answer({ changed: "1499.997" }), 1500_000], [answer({ changed: "2000.3" }), null], [answer({ reload: "" }), null]] as const) {
    const context = eventContext(readIdentity(text, launched).context);
    assert.equal(context["sourceAvailable"], false);
    assert.equal("sourceHash" in context || "revision" in context, false);
    assert.equal(context["unverifiedHash"], "de5094160b6ae99f");
  }
  assert.deepEqual(eventContext(readIdentity("", 1).context), { sourceAvailable: false });
});

test("identity: nothing is claimed of files that couldn't be read", () => {
  for (const hash of ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "de5094160b6ae99f"]) {
    const context = eventContext(readIdentity(answer({ hash }), 1500_000).context);
    assert.equal(context["sourceAvailable"], false);
    for (const key of ["sourceHash", "unverifiedHash", "revision"]) assert.equal(key in context, false, key);
  }
});

/** ../ShellEvents.qml's script over `dir`, with `broken` commands that fail. */
function identify(dir: string, broken: Record<string, string> = {}, launchedAt = Date.now() + 60_000): Record<string, unknown> {
  const qml = readFileSync(new URL("../ShellEvents.qml", import.meta.url), "utf8");
  const script = /"-c", `([\s\S]*?)`, "identity"/.exec(qml)![1]!.replace(/\\([\\$`])/g, "$1");
  const bin = mkdtempSync(join(tmpdir(), "identity-bin-"));
  for (const [name, body] of Object.entries(broken)) writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const run = spawnSync("bash", ["-c", script, "identity", dir, String(process.pid), ""], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` } });
  rmSync(bin, { recursive: true });
  return eventContext(readIdentity(run.stdout, launchedAt).context);
}

test("identity: the real script, and each way it can fail", {
  skip: process.platform === "darwin" && "the Linux shell script needs bash globstar, sha256sum and GNU stat",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "identity-"));
  const git = (...args: string[]): string => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
  try {
    mkdirSync(join(dir, "controlcenter"));
    writeFileSync(join(dir, "shell.qml"), "Item {}\n");
    writeFileSync(join(dir, "controlcenter/layout.json"), "{}\n");
    git("init", "-q"); git("add", "."); git("commit", "-qm", "x");
    const good = identify(dir);
    assert.equal(good["sourceAvailable"], true);
    assert.equal(good["revision"], git("rev-parse", "HEAD"));
    // settings aren't code: another configHash, the same code and commit.
    writeFileSync(join(dir, "controlcenter/layout.json"), "[]\n");
    const set = identify(dir);
    assert.deepEqual([set["sourceHash"], set["revision"], set["configHash"] === good["configHash"]], [good["sourceHash"], good["revision"], false]);

    const unknown = { sourceAvailable: false };
    const claims = (c: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(c).filter(([k]) => /^(source|unverified|revision)/.test(k)));
    for (const [what, broken] of Object.entries({ sha256sum: { sha256sum: "cat >/dev/null; exit 1" }, stat: { stat: "exit 1" }, "a file gone while hashing": { sha256sum: `[[ $* == *shell.qml* ]] && rm -f shell.qml; exec ${execFileSync("bash", ["-c", "command -v sha256sum"], { encoding: "utf8" }).trim()} "$@"` } })) {
      writeFileSync(join(dir, "shell.qml"), "Item {}\n");
      assert.deepEqual(claims(identify(dir, broken)), unknown, what);
    }
    writeFileSync(join(dir, "shell.qml"), "Item {}\n");
    assert.equal("revision" in identify(dir, { git: "[[ $1 == hash-object ]] && exit 1; echo x" }), false);
    rmSync(join(dir, "shell.qml"));
    assert.deepEqual(claims(identify(dir)), unknown, "no files");
    // one deleted before it could be listed: its folder's time tells.
    writeFileSync(join(dir, "shell.qml"), "Item {}\n"); writeFileSync(join(dir, "Gone.qml"), "Item {}\n");
    execFileSync("sleep", ["0.1"]);
    const launched = Date.now();
    execFileSync("sleep", ["0.1"]);
    assert.equal(identify(dir, {}, launched)["sourceAvailable"], true);
    rmSync(join(dir, "Gone.qml"));
    assert.equal(identify(dir, {}, launched)["sourceAvailable"], false, "a file gone after the load");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

