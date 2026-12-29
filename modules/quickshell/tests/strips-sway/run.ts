/**
 * an `inputOnly` window (../../quickshell-input-only.patch) against a normal one,
 * in a headless sway: clicks must reach both alike after the compositor stalls,
 * after a buffer can't be allocated, and the window must be silent at rest.
 * needs a quickshell with the patch, and sway:
 *
 *   SWAY=<sway>/bin QUICKSHELL=<quickshell> node --experimental-strip-types run.ts
 *
 * exits 1 if any case fails. logs stay in the printed directory if one does.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const bin = (name: string): string => (process.env.SWAY ? join(process.env.SWAY, name) : name);
const quickshell = process.env.QUICKSHELL ?? "quickshell";
const dir = mkdtempSync(join(tmpdir(), "strips-sway-"));
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
async function until(what: string, ok: () => boolean, ms = 60_000): Promise<void> {
  for (const end = Date.now() + ms; !ok(); await wait(50)) if (Date.now() > end) throw new Error(`timed out: ${what}`);
}

/** a virtual pointer, so sway's seat has one and `seat cursor` reaches clients. */
async function pointer(socket: string): Promise<() => void> {
  const wire = connect(socket);
  const send = (id: number, op: number, ...args: (number | string)[]): void => {
    const parts = args.map((a) => {
      if (typeof a === "number") return Buffer.from(new Uint32Array([a]).buffer);
      const text = Buffer.alloc(4 + Math.ceil((a.length + 1) / 4) * 4);
      text.writeUInt32LE(a.length + 1);
      text.write(a, 4);
      return text;
    });
    const body = Buffer.concat(parts);
    wire.write(Buffer.concat([Buffer.from(new Uint32Array([id, ((body.length + 8) << 16) | op]).buffer), body]));
  };
  const globals = new Map<string, number>();
  let seen = Buffer.alloc(0);
  let synced = false;
  wire.on("data", (data) => {
    seen = Buffer.concat([seen, data]);
    while (seen.length >= 8 && seen.length >= seen.readUInt32LE(4) >>> 16) {
      const [id, size, op] = [seen.readUInt32LE(0), seen.readUInt32LE(4) >>> 16, seen.readUInt32LE(4) & 0xffff];
      if (id === 2 && op === 0) globals.set(seen.toString("utf8", 16, 16 + seen.readUInt32LE(12) - 1), seen.readUInt32LE(8));
      if (id === 3) synced = true;
      seen = seen.subarray(size);
    }
  });
  send(1, 1, 2); // wl_display.get_registry
  send(1, 0, 3); // wl_display.sync
  await until("sway's globals", () => synced);
  const manager = "zwlr_virtual_pointer_manager_v1";
  send(2, 0, globals.get("wl_seat")!, "wl_seat", 1, 4);
  send(2, 0, globals.get(manager)!, manager, 1, 5);
  send(5, 0, 4, 6);
  await wait(200);
  return () => wire.destroy();
}

type Results = Record<string, string>;
async function run(inputOnly: boolean): Promise<Results> {
  const name = inputOnly ? "input-only" : "normal";
  const runtime = join(dir, name);
  cpSync(join(dirname(fileURLToPath(import.meta.url)), "shell.qml"), join(runtime, "config/shell.qml"));
  execFileSync("chmod", ["700", runtime]);
  writeFileSync(join(runtime, "sway.conf"), "xwayland disable\noutput HEADLESS-1 mode 1200x800\n");
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_RUNTIME_DIR: runtime, INPUT_ONLY: inputOnly ? "1" : "0" };
  for (const key of ["WAYLAND_DISPLAY", "DISPLAY", "SWAYSOCK", "NIRI_SOCKET", "DBUS_SESSION_BUS_ADDRESS", "NOTIFY_SOCKET"]) delete env[key];
  const children: ChildProcess[] = [];
  const start = (command: string, args: string[], extra: NodeJS.ProcessEnv, log: string): ChildProcess => {
    const fd = openSync(join(runtime, log), "w");
    const child = spawn(command, args, { env: { ...env, ...extra }, stdio: ["ignore", fd, fd] });
    children.push(child);
    return child;
  };
  let unplug = (): void => {};
  try {
    const sway = start(bin("sway"), ["-c", join(runtime, "sway.conf")], { WLR_BACKENDS: "headless", WLR_RENDERER: "pixman", WLR_LIBINPUT_NO_DEVICES: "1" }, "sway.log");
    const found = (pattern: RegExp): string | undefined => readdirSync(runtime).find((file) => pattern.test(file));
    await until("sway", () => !!found(/^sway-ipc/) && !!found(/^wayland-\d+$/));
    Object.assign(env, { SWAYSOCK: join(runtime, found(/^sway-ipc/)!), WAYLAND_DISPLAY: found(/^wayland-\d+$/)! });
    const msg = (...args: string[]): string => execFileSync(bin("swaymsg"), args, { env, encoding: "utf8", timeout: 20_000 });
    unplug = await pointer(join(runtime, env.WAYLAND_DISPLAY!));

    // SIGXFSZ ignored: past the size limit below, an allocation fails instead of killing it.
    // the log goes through cat, which the limit doesn't touch.
    const shell = start("bash", ["-c", `trap '' XFSZ; exec "$0" "$@" > >(exec cat) 2>&1`, quickshell, "-p", join(runtime, "config")], { WAYLAND_DEBUG: "1" }, "shell.log");
    const log = (): string => readFileSync(join(runtime, "shell.log"), "utf8");
    await until("the strip", () => log().includes("Configuration Loaded"));
    await wait(2500);
    const ipc = (fn: string, on: boolean): string =>
      execFileSync(quickshell, ["ipc", "--pid", String(shell.pid), "call", "strip", fn, String(on)], { env, encoding: "utf8", timeout: 20_000 });
    const click = async (fromRight: number, y: number): Promise<string> => {
      const { rect } = JSON.parse(msg("-t", "get_outputs", "-r"))[0] as { rect: { width: number; height: number } };
      const at = log().length;
      const move = (x: number, to: number): string => msg(`seat seat0 cursor set ${x} ${to}`);
      move(rect.width / 2, rect.height / 2);
      await wait(150);
      move(rect.width - fromRight, y);
      await wait(200);
      msg("seat seat0 cursor press button1");
      await wait(100);
      msg("seat seat0 cursor release button1");
      move(rect.width / 2, rect.height / 2);
      await wait(400);
      return [...log().slice(at).matchAll(/strip down (\d+ \d+)/g)].map((m) => m[1]).join(", ") || "nothing";
    };
    /** longer than qtwayland waits for a frame callback (100 ms). */
    const stall = async (during: () => void): Promise<void> => {
      sway.kill("SIGSTOP");
      during();
      await wait(700);
      sway.kill("SIGCONT");
      await wait(1200);
    };
    const out: Results = {};
    out["a click"] = await click(3, 400);
    ipc("hole", true);
    await wait(500);
    out["a click in the mask's hole"] = await click(3, 90);

    const switches = (): number =>
      readdirSync(`/proc/${shell.pid}/task`).reduce((n, task) => n + Number(/^voluntary_ctxt_switches:\s*(\d+)/m.exec(readFileSync(`/proc/${shell.pid}/task/${task}/status`, "utf8"))![1]), 0);
    // a normal window needs no shm buffer here, so only the other one is short of them.
    const buffers = (on: boolean): void => {
      if (inputOnly) execFileSync("prlimit", ["--pid", String(shell.pid), `--fsize=${on ? "unlimited" : "4096"}:unlimited`]);
    };
    const set = async (fn: string, on: boolean): Promise<void> => {
      ipc(fn, on);
      await wait(800);
    };
    const output = async (setting: string): Promise<void> => {
      msg(`output HEADLESS-1 ${setting}`);
      await wait(1400);
    };
    /** runs `during` with no buffer to be had, then waits out the retry. */
    const short = async (what: string, during: () => Promise<void>): Promise<void> => {
      const at = log().length;
      buffers(false);
      await during();
      buffers(true);
      const said = log().slice(at);
      // hiding detaches the buffer too, and destroys the surface.
      const count = (what: RegExp): number => said.match(what)?.length ?? 0;
      if (inputOnly) out[`${what}, no buffer to be had`] = `${said.includes("Could not allocate a buffer") ? "said so" : "NOT REACHED"}, ${count(/attach\(nil/g) > count(/wl_surface#\d+\.destroy/g) ? "UNMAPPED" : "still mapped"}`;
      await wait(4500);
    };

    // first, on a buffer never replaced: qtwayland drops only such a one on a new scale.
    await short("scale 1, 2, 1", async () => {
      await output("scale 2");
      await output("scale 1");
    });
    await set("hole", false);
    out["scale 1, 2, 1, then the hole gone: a click there"] = await click(3, 90);
    await set("wide", true);
    out["scale 1, 2, 1, then wider: a click in the new part"] = await click(100, 90);
    await set("wide", false);

    await set("hole", true);
    msg("output HEADLESS-1 transform 90");
    await stall(() => {});
    ipc("hole", false);
    await wait(800);
    out["rotated, stalled, the hole gone: a click there"] = await click(3, 90);
    ipc("wide", true);
    await wait(800);
    out["then wider: a click in the new part"] = await click(100, 90);
    ipc("wide", false);
    await wait(800);

    ipc("hole", true);
    await wait(500);
    await stall(() => void ipc("hole", false));
    out["the hole gone during a stall: a click there"] = await click(3, 90);
    for (let i = 0; i < 3; i++) await stall(() => void ipc("hole", i % 2 === 0));
    ipc("hole", false);
    await wait(500);
    out["three more stalls: a click"] = await click(3, 90);

    await set("hole", true);
    await short("scale 2", async () => {
      await output("scale 2");
      await set("hole", false);
      out["scale 2 and the hole gone without a buffer: a click there"] = await click(3, 90);
    });
    out["scale 2, buffers again: a click there"] = await click(3, 90);
    await output("scale 1");

    await set("hole", true);
    await short("rotated", async () => {
      await output("transform normal");
      await set("hole", false);
      out["rotated and the hole gone without a buffer: a click there"] = await click(3, 90);
    });
    await set("wide", true);
    out["rotated, buffers again, wider: a click in the new part"] = await click(100, 90);
    await set("wide", false);

    await short("wider", async () => {
      await set("wide", true);
      out["wider without a buffer: a click in the new part"] = await click(100, 90);
      const [at, before] = [log().length, switches()];
      await wait(10_000);
      out["commits in 10 s at rest without a buffer"] = String(log().slice(at).split(".commit()").length - 1);
      if (inputOnly) console.log(`${name}: ${switches() - before} wakeups in 10 s at rest without a buffer, all threads`);
      await set("wide", false);
    });

    await set("hole", true);
    await short("hidden and shown", async () => {
      await set("show", false);
      await set("show", true);
      await set("hole", false);
    });
    out["hidden and shown without a buffer, buffers again: a click in the hole now gone"] = await click(3, 90);

    await wait(1500);
    const [at, before] = [log().length, switches()];
    await wait(10_000);
    out["commits in 10 s at rest"] = String(log().slice(at).split(".commit()").length - 1);
    console.log(`${name}: ${switches() - before} wakeups in 10 s at rest, all threads`);
    return out;
  } finally {
    unplug();
    for (const child of children.reverse()) {
      child.kill("SIGCONT");
      child.kill();
    }
    await wait(500);
  }
}

const [normal, only] = [await run(false), await run(true)];
let failed = 0;
for (const [what, got] of Object.entries(only)) {
  const want = normal[what] ?? "said so, still mapped";
  // a click must land somewhere, or two dead windows would agree.
  const ok = got === want && (got !== "nothing" || what.includes("in the mask's hole"));
  if (!ok) failed++;
  console.log(ok ? "ok  " : "FAIL", `${what}: ${got}${got === want ? "" : `, a normal window: ${want}`}`);
}
console.log(failed ? `${failed} failed, logs in ${dir}` : "all ok");
if (failed) process.exitCode = 1;
else if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
