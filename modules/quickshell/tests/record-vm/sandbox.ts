// drives ./sandbox.nix. every case runs what ships and reads the graph, the
// file or the pixels' packets; nothing here knows how it is done.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const out = process.argv[2]!;
const { SCRIPT, IMPATIENT, SHIM, SHELL_TREE, STRICT } = process.env as Record<string, string>;
const results: string[] = [];
let failed = 0;

type Obj = { id: number; type: string; info?: { props?: Record<string, unknown>; "input-node-id"?: number; "output-node-id"?: number }; metadata?: { key: string; value: { name?: string } }[] };
const run = (cmd: string, ...args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] });
const tryRun = (cmd: string, ...args: string[]): { ok: boolean; text: string } => {
  try {
    return { ok: true, text: run(cmd, ...args) };
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string };
    return { ok: false, text: `${x.stdout ?? ""}${x.stderr ?? ""}`.trim() };
  }
};
const start = (log: string, cmd: string, args: string[], env: Record<string, string> = {}): ChildProcess => {
  const fd = openSync(`${out}/${log}`, "a");
  return spawn(cmd, args, { stdio: ["ignore", fd, fd], env: { ...process.env, ...env } });
};
const ended = (p: ChildProcess): Promise<number | null> => (p.exitCode !== null || p.signalCode !== null ? Promise.resolve(p.exitCode) : new Promise((r) => p.once("exit", (c) => r(c))));
async function until<T>(what: string, seconds: number, f: () => T | undefined | false | null): Promise<T> {
  let last: unknown;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) {
    try {
      const got = f();
      if (got) return got;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`no ${what} in ${seconds} s ${last ?? ""}`);
}
const must = (ok: unknown, what: unknown): void => {
  if (!ok) throw new Error(typeof what === "string" ? what : JSON.stringify(what));
};
async function check(title: string, f: () => Promise<unknown>): Promise<void> {
  let line: string;
  try {
    line = `PASS  ${title}\n      ${JSON.stringify((await f()) ?? "")}`;
  } catch (e) {
    failed += 1;
    line = `FAIL  ${title}\n      ${(e as Error).message}`;
  }
  console.log(line);
  results.push(line);
  tryRun("pkill", "-KILL", "-f", "record-run");
  tryRun("pkill", "-KILL", "-x", "wf-recorder|.wf-recorder-wr");
}

// ---- the graph
const dump = (): Obj[] => JSON.parse(run("pw-dump")) as Obj[];
const props = (o: Obj): Record<string, unknown> => o.info?.props ?? {};
const nodeOf = (d: Obj[], name: string): Obj | undefined => d.find((o) => o.type.endsWith(":Node") && props(o)["node.name"] === name);
const ports = (d: Obj[], node: number, way: string): Obj[] => d.filter((o) => o.type.endsWith(":Port") && props(o)["node.id"] === node && props(o)["port.direction"] === way);
const linksInto = (d: Obj[], node: number): number[] => d.filter((o) => o.type.endsWith(":Link") && o.info?.["input-node-id"] === node).map((o) => o.info!["output-node-id"]!);
async function make(name: string, cls: string, position: string): Promise<Obj> {
  run("pw-cli", "create-node", "adapter", `{ factory.name=support.null-audio-sink node.name=${name} media.class=${cls} object.linger=true audio.position=[${position}] }`);
  return await until(name, 10, () => {
    const d = dump();
    const n = nodeOf(d, name);
    return n && ports(d, n.id, "out").length > 0 && n;
  });
}
async function makeDefault(n: Obj): Promise<void> {
  run("wpctl", "set-default", String(n.id));
  await until("default sink", 10, () => dump().some((o) => o.type.endsWith(":Metadata") && o.metadata?.some((m) => m.key === "default.audio.sink" && m.value.name === props(n)["node.name"])));
}

// ---- one recording, as the unit runs it
const said = "/build/said";
const files = (): string[] => readdirSync("/build/shots").sort();
const setWindow = (app: string, title: string): void => writeFileSync("/build/window", JSON.stringify({ app_id: app, title }));
type Recording = { process: ChildProcess; file: string; status: { sound: string; encoder: string } };
/** null: it gave up. `ready`: systemd was told it records. */
async function record(sound: string, env: Record<string, string> = {}, script = SCRIPT!): Promise<{ ready: Recording | null; code: number | null }> {
  writeFileSync(said, "");
  const before = files();
  const p = start("record.log", script, ["record-run", "HEADLESS-1", "", sound, "token"], { SAID: said, WINDOW: "/build/window", ...env });
  await until("READY or an end", 60, () => readFileSync(said, "utf8").includes("--ready") || p.exitCode !== null);
  if (p.exitCode !== null) return { ready: null, code: p.exitCode };
  const text = readFileSync(said, "utf8");
  const status = JSON.parse(text.slice(text.lastIndexOf("--status=") + 9).split("\n")[0]!) as Recording["status"];
  return { ready: { process: p, file: files().find((f) => !before.includes(f))!, status }, code: null };
}
async function finish(r: Recording): Promise<{ frames: number; seconds: number; sound: boolean }> {
  r.process.kill("SIGINT");
  must((await ended(r.process)) === 0, "it didn't end well");
  return probe(`/build/shots/${r.file}`);
}
function probe(path: string): { frames: number; seconds: number; sound: boolean } {
  const j = JSON.parse(run("ffprobe", "-v", "error", "-count_frames", "-show_entries", "stream=codec_type,nb_read_frames:format=duration", "-of", "json", `file:${path}`)) as { streams: { codec_type: string; nb_read_frames: string }[]; format: { duration: string } };
  return { frames: Number(j.streams.find((s) => s.codec_type === "video")!.nb_read_frames), seconds: Number(j.format.duration), sound: j.streams.length > 1 };
}

setWindow("app", "title");
start("pipewire.log", "pipewire", []);
await until("pipewire", 20, () => tryRun("pw-dump").ok);
start("pipewire.log", "wireplumber", []);
const mic = await make("mic", "Audio/Source/Virtual", "FL FR");
const stereo = await make("speakers", "Audio/Sink", "FL FR");
await makeDefault(stereo);

const encoderNode = (): Obj => nodeOf(dump(), "wf-recorder")!;
/** links every port of the microphone to every input of the encoder, by hand. */
function linkMic(to: Obj): { ok: boolean; text: string }[] {
  const d = dump();
  const tries: { ok: boolean; text: string }[] = [];
  for (const from of ports(d, mic.id, "out")) for (const into of ports(d, to.id, "in")) tries.push(tryRun("pw-link", String(from.id), String(into.id)));
  return tries;
}

for (const [name, position] of [["stereo", ""], ["mono", "MONO"]] as const) {
  await check(`S12 ${name}: PipeWire refuses a microphone linked to the encoder`, async () => {
    const sink = position === "" ? stereo : await make(name, "Audio/Sink", position);
    await makeDefault(sink);
    const { ready } = await record("sound");
    must(ready && ready.status.sound === "sound", ready?.status ?? "it gave up");
    const me = encoderNode();
    const tries = linkMic(me);
    await sleep(1500);
    const heard = [...new Set(linksInto(dump(), me.id))];
    const file = await finish(ready!);
    must(heard.length === 1 && heard[0] === sink.id, { heard, mic: mic.id, sink: sink.id });
    must(tries.length > 0 && tries.every((t) => !t.ok), tries);
    must(file.sound && file.frames > 0, file);
    return { refused: tries.length, says: tries[0]!.text, file };
  });
}
await check("S12 a surround sink still records, every channel", async () => {
  const sink = await make("surround", "Audio/Sink", "FL FR FC LFE SL SR");
  await makeDefault(sink);
  const { ready } = await record("sound");
  must(ready && ready.status.sound === "sound", ready?.status ?? "it gave up");
  const links = linksInto(dump(), encoderNode().id);
  const file = await finish(ready!);
  must(links.length === 8 && links.every((l) => l === sink.id), links);
  must(file.sound, file);
  return { links: links.length, file };
});
await makeDefault(stereo);

await check("S13 the GPU's encoder opens, then fails: x264 records", async () => {
  const { ready } = await record("silent", { LD_PRELOAD: SHIM!, FAIL_ENCODER: " libx264rgb " });
  must(ready, "it gave up");
  must(ready!.status.encoder === "x264", ready!.status);
  await sleep(1000);
  const file = await finish(ready!);
  must(file.frames > 0, file);
  return { ...ready!.status, file };
});
await check("S13 every encoder opens, then fails: a plain failure, no file, never recording", async () => {
  const before = files();
  for (const sound of ["silent", "sound"]) {
    const { ready, code } = await record(sound, { LD_PRELOAD: SHIM!, FAIL_ENCODER: " libx264rgb libx264 " });
    must(!ready, `said it records: ${JSON.stringify(ready?.status)}`);
    must(code === 1 && files().length === before.length, { code, files: files() });
  }
  return "exit 1, nothing left";
});
await check("control: without a failing encoder the first one records", async () => {
  const { ready } = await record("silent");
  must(ready && ready.status.encoder === "vaapi", ready?.status ?? "it gave up");
  await sleep(2000);
  const file = await finish(ready!);
  must(file.seconds > 1.5 && file.seconds < 4, file);
  return file;
});

/** the script with one more line at the start of its functions. */
function slowed(name: string, lines: Record<string, string>): string {
  let text = readFileSync(SCRIPT!, "utf8");
  for (const [f, line] of Object.entries(lines)) {
    const at = new RegExp(`^( *)${f}\\(\\) \\{`, "m");
    must(at.test(text), `no ${f}() in the script`);
    text = text.replace(at, (all) => `${all} ${line}\n`);
  }
  writeFileSync(`/build/${name}`, text);
  chmodSync(`/build/${name}`, 0o755);
  return `/build/${name}`;
}
await check("a stop right after systemd was told: a file, never a failure", async () => {
  const { ready } = await record("silent", {}, slowed("slow-shell", { tell_shell: "sleep 0.5;" }));
  must(ready, "it gave up");
  return await finish(ready!);
});

await check("S15 odd window titles: a name of at most 255 bytes, whole characters, one file", async () => {
  const cjk = "漢".repeat(90);
  const titles: [string, string, RegExp][] = [
    ["foot", "~/a/b.txt", /^foot_~ab\.txt$/],
    ["foot", "--help -rf", /^foot_--help -rf$/],
    ["foot", "-x", /^foot_-x$/],
    ["foot", "100%h %n %%", /^foot_100%h %n %%$/],
    ["foot", "one\ntwo\r\n\tthree", /^foot_one two three$/],
    ["foot", "$HOME $(touch /build/pwned) `id` 'q' \"q\"", /^foot_\$HOME \$\(touch buildpwned\) `id` 'q' q$/],
    ["foot", "🎮 play 👩‍🚀", /^foot_🎮 play 👩‍🚀$/u],
    ["foot", "", /^foot$|^foot_Screen$/],
    ["..", "..", /^\.\._\.\.$/],
    ["a".repeat(120), "b".repeat(120), /^a{90}_b{90}$/],
    [cjk, cjk, /^漢+(_漢+)?$/u],
    ["foot", "é".repeat(200), /^foot_é+$/u],
    ["x", "🎮".repeat(90), /^x_🎮+$/u],
    ["xy", "🎮".repeat(90), /^xy_🎮+$/u],
    ["xyz", "🎮".repeat(90), /^xyz_🎮+$/u],
  ];
  const names: string[] = [];
  const wrong: unknown[] = [];
  for (const locale of ["C", "C.UTF-8"]) for (const [app, title, want] of titles) {
    setWindow(app, title);
    const { ready } = await record("silent", { LC_ALL: locale });
    if (!ready) {
      wrong.push({ locale, title: title.slice(0, 20), gaveUp: true });
      continue;
    }
    await finish(ready);
    // as bytes: a broken character would read as U+FFFD.
    const label = ready.file.slice(20).replace(/ -- source__screenshot\.mp4$/, "");
    const bytes = Buffer.byteLength(ready.file);
    names.push(`${bytes} ${label.slice(0, 30)}`);
    if (!want.test(label) || bytes > 249 || label.includes("\ufffd")) wrong.push({ locale, bytes, label, title: title.slice(0, 20) });
  }
  setWindow("app", "title");
  must(!existsSync("/build/pwned"), "a title ran");
  must(wrong.length === 0, wrong);
  return names;
});

await check("S17 a stop after the encoder is reaped signals nobody", async () => {
  // looking at the finished file may take 50 s; here it takes 2.
  const script = slowed("slow-check", { playable: ": > /build/checking; for i in 1 2 3 4 5 6 7 8; do sleep 0.25; done;", on_stop: 'echo "pid=[$encoder_pid]" >> /build/trap;' });
  writeFileSync("/build/trap", "");
  const { ready } = await record("silent", {}, script);
  tryRun("pkill", "-INT", "-x", "wf-recorder|.wf-recorder-wr");
  await until("the check", 10, () => existsSync("/build/checking"));
  ready!.process.kill("SIGINT");
  await ended(ready!.process);
  const trap = readFileSync("/build/trap", "utf8").trim();
  must(trap === "pid=[]", trap);
  return trap;
});

await check("S19 a still screen is photographed again before a packet gets too long", async () => {
  const file = "/build/still.mp4";
  const p = start("record.log", IMPATIENT!, ["-y", "-o", "HEADLESS-1", "-f", file]);
  await sleep(9000);
  p.kill("SIGINT");
  await ended(p);
  const times = run("ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file).trim().split("\n").map(parseFloat).sort((a, b) => a - b);
  const gap = Math.max(...times.slice(1).map((t, i) => t - times[i]!));
  must(gap < 3 && times[times.length - 1]! > 7, { gap, times });
  return { gap, packets: times.length, seconds: times[times.length - 1] };
});

// ---- RecordProvider.qml, over a script that answers what a case says
const stub = "/build/stub";
mkdirSync(`${stub}/bin`, { recursive: true });
cpSync(`${SHELL_TREE}/verticals/RecordProvider.qml`, `${stub}/shell/RecordProvider.qml`);
cpSync(`${SHELL_TREE}/verticals/Logic.js`, `${stub}/shell/Logic.js`);
writeFileSync(`${stub}/shell/shell.qml`, `
import QtQuick
import Quickshell
import Quickshell.Io
ShellRoot {
    id: root
    function say(what, value) { console.log("SAY " + Date.now() + " " + what + " " + value) }
    RecordProvider {
        id: provider
        registry: ({ focusedOutput: "", displaysList: [], savedReady: true, saved: () => ({}), save: () => {} })
        onReadbackChanged: root.say("phase", readback === null ? "loading" : (readback.seen.phase + (readback.asked ? "/" + readback.asked : "")))
        onFailed: (request, why) => root.say("failed", request + " " + why)
    }
    IpcHandler {
        target: "t"
        function start(): void { provider.dispatch("r1", "setRecording", { on: true, output: "HEADLESS-1", sound: false }) }
        function stop(): void { provider.dispatch("r2", "stopRecording", { on: false }) }
    }
}
`);
writeFileSync(`${stub}/bin/notify-send`, "#!/bin/sh\n");
writeFileSync(`${stub}/bin/cleanshot-niri`, `#!${run("sh", "-c", "command -v bash").trim()}
d=${stub}; r=$XDG_RUNTIME_DIR/cleanshot-niri
echo "$(date +%s%3N) $1" >> $d/calls
case "$1" in
  record-state) mkdir -p $r; [ -e $r/changed ] || : > $r/changed; [ ! -e $d/mute ] || exit 1
    printf '{"phase":"%s","since":0,"last":null}\\n' "$(cat $d/phase)" ;;
  record-output) . $d/on-start ;;
  record-stop) . $d/on-stop ;;
esac
`);
for (const f of ["notify-send", "cleanshot-niri"]) chmodSync(`${stub}/bin/${f}`, 0o755);
const callsOf = (what: string): number[] => readFileSync(`${stub}/calls`, "utf8").split("\n").filter((l) => l.endsWith(` ${what}`)).map((l) => parseInt(l, 10));
let round = 0;
/** a shell with systemd saying `phase`. */
async function shell(phase: string, mute: boolean): Promise<{ says: () => string[]; last: () => string; call: (f: string) => void; touch: () => void; end: () => void }> {
  round += 1;
  const log = `shell-${round}.log`;
  writeFileSync(`${stub}/calls`, "");
  writeFileSync(`${stub}/phase`, phase);
  tryRun("sh", "-c", mute ? `: > ${stub}/mute` : `unlink ${stub}/mute`);
  const p = start(log, "quickshell", ["-p", `${stub}/shell/shell.qml`], { PATH: `${stub}/bin:${process.env["PATH"]}`, QT_QPA_PLATFORM: "wayland", QT_QUICK_BACKEND: "software", LIBGL_ALWAYS_SOFTWARE: "1" });
  const says = (): string[] => [...readFileSync(`${out}/${log}`, "utf8").matchAll(/SAY \d+ (.*?)(?:\x1b\[0m)?$/gm)].map((m) => m[1]!);
  await until("the shell's first look", 40, () => callsOf("record-state").length > 0);
  return {
    says,
    last: () => says().filter((s) => s.startsWith("phase ")).pop()?.slice(6) ?? "loading",
    call: (f) => void run("qs", "ipc", "--pid", String(p.pid), "call", "t", f),
    touch: () => appendFileSync(`${process.env["XDG_RUNTIME_DIR"]}/cleanshot-niri/changed`, "x"),
    end: () => void p.kill("SIGKILL"),
  };
}

await check("S14 systemd goes quiet, a keybind records, systemd is back: off, unknown, on, and no more looks", async () => {
  const s = await shell("off", false);
  try {
    await until("off", 20, () => s.last() === "off");
    await sleep(1500);
    const idle = callsOf("record-state").length;
    await sleep(4000);
    must(callsOf("record-state").length === idle, "it looks while nothing happens");
    writeFileSync(`${stub}/mute`, "");
    writeFileSync(`${stub}/phase`, "on");
    s.touch();
    await until("the stale off gone", 5, () => s.last() === "loading");
    await sleep(6000);
    const asked = callsOf("record-state").slice(idle);
    const gaps = asked.slice(1).map((t, i) => t - asked[i]!);
    must(gaps.length >= 2 && gaps[gaps.length - 1]! > gaps[0]! * 1.5, { gaps });
    run("unlink", `${stub}/mute`);
    // nothing touches the file: only its own retry can find this.
    await until("on", 12, () => s.last() === "on");
    await sleep(1000);
    const known = callsOf("record-state").length;
    await sleep(6000);
    must(callsOf("record-state").length === known, "it still retries");
    return { says: s.says(), gaps };
  } finally {
    s.end();
  }
});
await check("S14 a shell that starts while systemd is quiet finds out later", async () => {
  const s = await shell("on", true);
  try {
    await sleep(1500);
    must(s.last() === "loading", s.last());
    run("unlink", `${stub}/mute`);
    await until("on", 10, () => s.last() === "on");
    writeFileSync(`${stub}/phase`, "off");
    s.touch();
    await until("off, by the file", 5, () => s.last() === "off");
    return s.says();
  } finally {
    s.end();
  }
});
await check("S14 a recording that was seen stays in sight", async () => {
  const s = await shell("on", false);
  try {
    await until("on", 20, () => s.last() === "on");
    await sleep(500);
    writeFileSync(`${stub}/mute`, "");
    s.touch();
    await sleep(3000);
    must(s.last() === "on", s.says());
    return s.says();
  } finally {
    s.end();
  }
});
await check("S16 a stop that found no unit, told after the start's exit, goes again", async () => {
  // the start makes its unit after the stop looked, and is done before the stop is.
  writeFileSync(`${stub}/on-start`, `sleep 0.6; echo on > ${stub}/phase; exit 0\n`);
  writeFileSync(`${stub}/on-stop`, `was=$(cat ${stub}/phase)\nif [ "$was" = on ]; then echo off > ${stub}/phase; echo /shots/a.mp4; else sleep 1.5; fi\n`);
  const s = await shell("off", false);
  try {
    await until("off", 20, () => s.last() === "off");
    s.call("start");
    await sleep(200);
    s.call("stop");
    await sleep(4000);
    must(s.last() === "off" && readFileSync(`${stub}/phase`, "utf8").trim() === "off", { says: s.says(), unit: readFileSync(`${stub}/phase`, "utf8") });
    must(callsOf("record-stop").length === 2, callsOf("record-stop"));
    return s.says();
  } finally {
    s.end();
  }
});

writeFileSync(`${out}/results.txt`, results.join("\n") + "\n");
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed && STRICT ? 1 : 0);
