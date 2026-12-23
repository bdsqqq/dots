// the binary against a fake niri socket and a fake wpctl. what needs real
// input devices is ./vm.py's.
// run: VOLUME_KEY=…/niri-volume-key node --experimental-strip-types --test volume-key.test.ts (linux)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const bin = process.env.VOLUME_KEY;
if (!bin) throw new Error("set VOLUME_KEY to the built niri-volume-key");

const dir = mkdtempSync(join(tmpdir(), "volume-key-"));
writeFileSync(join(dir, "wpctl"), `#!/bin/sh\necho "$@"\n`);
chmodSync(join(dir, "wpctl"), 0o755);

function press(key: string, socket: string | undefined, path = dir): Promise<{ out: string; code: number | null; ms: number }> {
  return new Promise((resolve) => {
    const start = performance.now();
    const env: Record<string, string> = { PATH: path };
    if (socket !== undefined) env.NIRI_SOCKET = socket;
    const child = spawn(bin!, key ? [key] : [], { env, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ out: out.trim(), code, ms: performance.now() - start }));
  });
}

const UP = "set-volume @DEFAULT_AUDIO_SINK@ 5%+";
const DOWN = "set-volume @DEFAULT_AUDIO_SINK@ 5%-";

let sockets = 0;
async function withNiri(answer: (s: Socket, request: string) => void, body: (path: string) => Promise<void>): Promise<void> {
  const path = join(dir, `s${sockets++}`);
  const open = new Set<Socket>();
  const server = createServer((s) => {
    open.add(s);
    s.on("error", () => {});
    s.once("data", (d) => answer(s, String(d)));
  });
  await new Promise<void>((r) => server.listen(path, r));
  try {
    await body(path);
  } finally {
    for (const s of open) s.destroy();
    await new Promise((r) => server.close(r));
  }
}

const logical = (transform: string) => ({ x: 0, y: 0, width: 1280, height: 800, scale: 1.5, transform });
const reply = (outputs: Record<string, unknown>) => JSON.stringify({ Ok: { Outputs: outputs } }) + "\n";
const says = (text: string) => (s: Socket) => void s.write(text);

async function expect(answer: (s: Socket, request: string) => void, swapped: boolean, within = 1000): Promise<void> {
  await withNiri(answer, async (path) => {
    for (const [key, plain, other] of [["up", UP, DOWN], ["down", DOWN, UP]] as const) {
      const r = await press(key, path);
      assert.equal(r.out, swapped ? other : plain, key);
      assert.equal(r.code, 0);
      assert.ok(r.ms < within, `${key} took ${r.ms} ms`);
    }
  });
}

const table: [string, boolean][] = [
  ["Normal", false], ["90", true], ["180", true], ["270", false],
  ["Flipped", false], ["Flipped90", true], ["Flipped180", true], ["Flipped270", false],
];
for (const [transform, swapped] of table) {
  test(`${transform}: ${swapped ? "swapped" : "plain"}`, () => expect(says(reply({ "eDP-1": { logical: logical(transform) } })), swapped));
}

test("asks niri for its outputs", async () => {
  let asked = "";
  await expect((s, request) => { asked = request; s.write(reply({ "eDP-1": { logical: logical("90") } })); }, true);
  assert.equal(asked, '"Outputs"\n');
});

test("only the built-in panel counts", async () => {
  await expect(says(reply({ "DP-1": { logical: logical("90") }, "eDP-1": { logical: logical("Normal") } })), false);
  await expect(says(reply({ "DP-1": { logical: logical("Normal") }, "eDP-1": { logical: logical("90") } })), true);
});
test("panel absent", () => expect(says(reply({ "DP-1": { logical: logical("90") } })), false));
test("no outputs", () => expect(says(reply({})), false));
test("panel off", () => expect(says(reply({ "eDP-1": { current_mode: null, logical: null } })), false));
test("unknown transform", () => expect(says(reply({ "eDP-1": { logical: logical("45") } })), false));
test("transform of another type", () => expect(says(reply({ "eDP-1": { logical: { transform: 90 } } })), false));
test("niri answers an error", () => expect(says('{"Err":"no"}\n'), false));
test("not json", () => expect(says('{"Ok":{"Outputs":\n'), false));
test("empty line", () => expect(says("\n"), false));
test("closed without an answer", () => expect((s) => s.end(), false));
test("closed halfway", () => expect((s) => s.end(reply({ "eDP-1": { logical: logical("90") } }).slice(0, 40)), false));
test("an answer in pieces", () => expect((s) => {
  const text = reply({ "eDP-1": { logical: logical("90") } });
  s.write(text.slice(0, 30));
  setTimeout(() => s.write(text.slice(30)), 20);
}, true));
test("an endless answer", () => expect(says("x".repeat(3 << 20)), false));

// the timeout is 100 ms; the rest is slack for a loaded builder.
test("no answer", () => expect(() => {}, false, 400));
test("a late answer", () => expect((s) => void setTimeout(() => s.write(reply({ "eDP-1": { logical: logical("90") } })), 250), false, 400));
test("a dripping answer", () => expect((s) => {
  const timer = setInterval(() => s.write(" "), 20);
  s.on("close", () => clearInterval(timer));
}, false, 400));

test("no socket", async () => {
  writeFileSync(join(dir, "file"), "");
  for (const path of [undefined, "", join(dir, "gone"), join(dir, "file"), "/" + "x".repeat(200)]) {
    assert.equal((await press("up", path)).out, UP);
    assert.equal((await press("down", path)).out, DOWN);
  }
});

test("a missing wpctl and a wrong argument are errors", async () => {
  assert.equal((await press("up", undefined, "/nonexistent")).code, 127);
  assert.equal((await press("", undefined)).code, 2);
  assert.deepEqual([(await press("sideways", undefined)).out, (await press("sideways", undefined)).code], ["", 2]);
});
