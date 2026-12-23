/**
 * syncthing.ts: where the key may go, what a read means, what a request does.
 * shapes are Syncthing 2.1.7's; the key, every id and name are made up. the
 * machine itself is watch.ts, tested in tailscale.test.ts; here only its rules.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/syncthing.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adoptIn, detailOf, failText, invokeIn, observeIn, readOut, slotOf } from "./registry.ts";
import { opaqueId } from "./ids.ts";
import { stAnswers, stConfig, stCurl, stDown, stEvents, stEventsPath, stInit, stParse, stPaths, stPlan, stReadback, stRequest, stStep, syncthing, type StParts, type Syncthing } from "./syncthing.ts";
import type { WatchEvent } from "./watch.ts";
import { emptyBook, statusOf } from "./vertical.ts";

const xml = (gui: string, attributes = 'enabled="true" tls="false"') => `<configuration version="52">
    <folder id="made-up" label="notes" path="/tmp/notes"><device id="MADEUP-1"></device></folder>
    <remoteDevice><apikey>not-this-one</apikey></remoteDevice>
    <gui ${attributes}>${gui}</gui>
</configuration>`;
const address = (a: string) => `<address>${a}</address><apikey>made-up-key</apikey>`;

test("the key goes to this device only, never over a network", () => {
  assert.deepEqual(stConfig(xml(address("127.0.0.1:8384"))), { base: "http://127.0.0.1:8384/rest/", key: "made-up-key" });
  for (const a of ["0.0.0.0:9000", "localhost:9000", ":9000", "[::]:9000"]) assert.equal(stConfig(xml(address(a)))?.base, "http://127.0.0.1:9000/rest/", a);
  assert.equal(stConfig(xml(address("[::1]:9000")))?.base, "http://[::1]:9000/rest/");
  for (const a of ["192.0.2.4:8384", "example.com:8384", "127.0.0.1.example.com:8384", "127.0.0.1:8384@example.com", "unix:///tmp/s", "/tmp/s", ""]) assert.equal(stConfig(xml(address(a))), null, a);
  assert.equal(stConfig(xml(address("127.0.0.1:8384"), 'enabled="true" tls="true"')), null);
  for (const none of ["", "<gui", xml("<address>127.0.0.1:8384</address>"), xml("<address>127.0.0.1:8384</address><apikey></apikey>")]) assert.equal(stConfig(none), null);
});

test("the key and the folders are in what curl reads, not in its arguments", () => {
  assert.deepEqual(stCurl, ["curl", "-q", "-K", "-"]);
  const text = stRequest({ base: "http://127.0.0.1:1/rest/", key: 'a"b\\c' }, "GET", ["x?folder=1", "y"], 2.5);
  assert.ok(text.includes('header = "X-API-Key: a\\"b\\\\c"\n'), text);
  assert.ok(text.includes('noproxy = "*"\n') && text.includes("max-time = 2.5\n"));
  assert.deepEqual(text.split("\n").filter((l) => l.startsWith("url")), ['url = "http://127.0.0.1:1/rest/x?folder=1"', 'url = "http://127.0.0.1:1/rest/y"']);
  assert.ok(!text.includes("parallel") && stRequest({ base: "b", key: "k" }, "POST", ["x"], 9).includes("parallel-immediate"));
});

test("curl's output, cut back into answers", () => {
  assert.deepEqual(stAnswers('[\n\t1\n]\n\n=== 200\nForbidden\n\n=== 403\n\n=== 200\n'), [{ status: 200, body: "[\n\t1\n]\n" }, { status: 403, body: "Forbidden\n" }, { status: 200, body: "" }]);
  assert.deepEqual([stAnswers(""), stAnswers("half an ans")], [[], []]);
});

type Fake = { id: string; label?: string; paused?: boolean; state?: string; need?: number; items?: number; size?: number; errors?: number; error?: string };
type Device = { connected?: boolean; paused?: boolean };
const near: Device[] = [{ connected: true }, {}];
function parts(folders: Fake[], devices: Device[] = near): StParts {
  const out: Record<string, string> = {
    "config/folders": JSON.stringify(folders.map((f) => ({ id: f.id, label: f.label ?? "", paused: f.paused === true, type: "sendreceive" }))),
    "system/connections": JSON.stringify({ total: {}, connections: Object.fromEntries(devices.map((d, i) => [`MADEUP-${i}`, { connected: d.connected === true, paused: d.paused === true }])) }),
  };
  for (const f of folders) if (!f.paused) out[`db/status?folder=${encodeURIComponent(f.id)}`] = JSON.stringify({
    state: f.state ?? "idle", errors: f.errors ?? 0, pullErrors: f.errors ?? 0, needBytes: f.need ?? 0, globalBytes: f.size ?? 1000, needTotalItems: f.items ?? 0, error: f.error ?? "", watchError: "",
  });
  return out;
}
const view = (folders: Fake[], devices: Device[] = near): Syncthing => {
  const snap = stParse(JSON.stringify(parts(folders, devices)));
  assert.ok(snap);
  return stReadback({ ...stInit, held: true, live: true, snap, at: 1000 });
};
const ready = (s: Syncthing, generation = 1) => adoptIn("syncthing", s, generation);
const says = (folders: Fake[], devices: Device[] = near) => slotOf(emptyBook, "syncthing", ready(view(folders, devices)))!.summary;

test("a read asks for the folders and devices, then each folder that runs", () => {
  const all = parts([{ id: "a b&c" }, { id: "off", paused: true }, { id: "z" }]);
  assert.deepEqual(stPaths({}), ["config/folders", "system/connections"]);
  const { "config/folders": folders, "system/connections": devices } = all as Record<string, string>;
  const more = stPaths({ "config/folders": folders!, "system/connections": devices! });
  assert.deepEqual(more, ["db/status?folder=a%20b%26c", "db/status?folder=z"]);
  assert.deepEqual(stPaths(all), []);
});

test("one line for all folders: what needs somebody first, then what moves", () => {
  assert.equal(says([{ id: "a" }, { id: "b" }]), "Up to date");
  assert.equal(says([{ id: "a" }, { id: "b", state: "syncing", need: 250, items: 3 }]), "Syncing 75%");
  assert.equal(says([{ id: "a", state: "syncing", need: 500, items: 1 }, { id: "b", state: "sync-preparing", need: 100, items: 1 }]), "Syncing 70%");
  assert.equal(says([{ id: "a", errors: 92, items: 92 }, { id: "b", state: "scanning" }]), "92 items failed");
  assert.equal(says([{ id: "a", errors: 1, items: 1 }]), "1 item failed");
  assert.equal(says([{ id: "a", errors: 5, items: 5 }, { id: "b", state: "syncing", need: 1, items: 1 }]), "Syncing 99%");
  assert.equal(says([{ id: "a", state: "error", error: "folder marker missing" }, { id: "b", state: "syncing" }]), "A folder stopped");
  assert.equal(says([{ id: "a", state: "scan-waiting" }]), "Looking for changes");
  assert.equal(says([{ id: "a", items: 4, need: 10 }]), "Waiting for devices");
  assert.equal(says([{ id: "a", state: "" }]), "Starting");
  assert.equal(says([]), "No folders");
});

test("up to date only when some other device is there to say so", () => {
  assert.equal(says([{ id: "a" }], [{}, {}]), "No devices online");
  assert.equal(says([{ id: "a" }], []), "No devices online");
  assert.equal(slotOf(emptyBook, "syncthing", ready(view([{ id: "a" }], [])))!.toggle, null);
});

test("never 100% while something is missing, and never past it", () => {
  const percent = (f: Partial<Fake>) => view([{ id: "a", state: "syncing", ...f }]).percent;
  assert.deepEqual([percent({ need: 1, size: 1e12 }), percent({ need: 0, items: 2 }), percent({ need: 10, size: 10 }), percent({ need: 20, size: 10 }), percent({ need: 0, size: 0 })], [99, 99, 0, 0, 99]);
});

test("paused is its own look, on every size", () => {
  const paused = view([{ id: "a" }], [{ paused: true }, { paused: true }]);
  const m = slotOf(emptyBook, "syncthing", ready(paused))!;
  assert.deepEqual([m.symbol, m.summary, m.toggle!.on, m.toggle!.action], ["pause.circle.fill", "Paused", false, { op: "setPaused", input: false }]);
  assert.equal(detailOf(emptyBook, "syncthing", ready(paused), null, "").sections[0]!.rows[0]!.detail, "Nothing syncs until you resume");
  // one of two isn't all of them.
  assert.equal(view([{ id: "a" }], [{ paused: true }, { connected: true }]).paused, false);
  // folders paused one by one: nothing syncs either, but resuming devices won't help.
  const folders = view([{ id: "a", paused: true }]);
  assert.deepEqual([folders.phase, folders.paused], ["paused", false]);
});

test("not running, hanging, no key or not looked yet is neither on nor paused", () => {
  const words = (["gone", "silent", "refused", "odd"] as const).map((down) => {
    const s = stReadback({ ...stInit, held: true, live: true, down });
    const m = slotOf(emptyBook, "syncthing", ready(s))!;
    assert.equal(m.toggle, null);
    assert.equal((readOut(emptyBook, "syncthing", ready(s)) as { state: { paused: unknown } }).state.paused, null);
    return m.summary;
  });
  assert.deepEqual(words, ["Not running", "Not answering", "No access", "Can't read its state"]);
  const idle = slotOf(emptyBook, "syncthing", ready({ ...view([{ id: "a" }]), live: false }))!;
  assert.deepEqual([idle.summary, idle.toggle], ["…", null]);
  const ok = { status: 200 };
  assert.deepEqual([stDown(7, [], 1), stDown(28, [ok], 2), stDown(-1, [], 1), stDown(0, [ok, { status: 403 }], 2), stDown(0, [ok, { status: 404 }], 2), stDown(0, [ok], 2), stDown(0, [ok, ok], 2)],
    ["gone", "silent", "odd", "refused", "odd", "odd", ""]);
});

test("names and errors from elsewhere are one line of plain text", () => {
  const s = view([{ id: "a", label: "<img src=x>\n\u202eevil" }, { id: "b\u0000", state: "error", error: "open /x:\nno such file" }]);
  assert.deepEqual(s.folders.map((f) => [f.name, f.error]), [["<img src=x> evil", ""], ["b", "open /x: no such file"]]);
});

test("nothing published names a folder or device by Syncthing's own id", () => {
  const text = JSON.stringify(readOut(emptyBook, "syncthing", ready(view([{ id: "secret-id", label: "notes" }]))));
  assert.ok(text.includes("notes") && !text.includes("secret-id") && !text.includes("MADEUP"), text);
  assert.ok(text.includes(opaqueId("f", ["secret-id"])));
});

test("anything else at the port is no state at all", () => {
  const good = parts([{ id: "a" }]);
  for (const path of Object.keys(good)) for (const bad of ["", "null", "<html>", "5", '"x"']) assert.equal(stParse(JSON.stringify({ ...good, [path]: bad })), null, `${path} ${bad}`);
  for (const text of ["", "null", "[]", "{}"]) assert.equal(stParse(text), null);
});

test("events: the last one first, then only newer; a restart starts over", () => {
  assert.match(stEventsPath(-1), /&limit=1&timeout=0$/);
  assert.match(stEventsPath(7), /&since=7&timeout=4$/);
  assert.deepEqual(stEvents('[{"id":41,"globalID":900,"type":"StateChanged"}]', -1), { since: 41, news: true });
  assert.deepEqual(stEvents("[]", -1), { since: 0, news: true });
  assert.deepEqual(stEvents("[]", 41), { since: 41, news: false });
  assert.deepEqual(stEvents('[{"id":43},{"id":42}]', 41), { since: 43, news: true });
  for (const bad of ["", "null", "{}", "nope"]) assert.equal(stEvents(bad, 3), null);
});

test("requests: which paths, and when there's nothing to send", () => {
  const snap = (folders: Fake[], devices?: Device[]) => stParse(JSON.stringify(parts(folders, devices)))!;
  assert.deepEqual(stPlan("setPaused", true, snap([{ id: "a" }])), { body: '["system/pause"]' });
  assert.deepEqual(stPlan("setPaused", false, snap([{ id: "a" }])), { body: "" });
  assert.deepEqual(stPlan("setPaused", true, snap([{ id: "a" }], [])), { fail: "disappeared" });
  // some paused: finish the job either way.
  assert.deepEqual(stPlan("setPaused", true, snap([{ id: "a" }], [{ paused: true }, {}])), { body: '["system/pause"]' });
  assert.deepEqual(stPlan("rescan", null, snap([{ id: "a&b" }, { id: "p", paused: true }])), { body: '["db/scan?folder=a%26b"]' });
  assert.deepEqual(stPlan("rescan", null, snap([{ id: "p", paused: true }])), { fail: "disappeared" });
  for (const bad of ["true", 1, null, {}]) assert.deepEqual(invokeIn(emptyBook, "syncthing", "setPaused", bad, ready(view([{ id: "a" }])), 0).start, { error: "invalid" });
  assert.deepEqual(invokeIn(emptyBook, "syncthing", "rescan", true, ready(view([{ id: "a" }])), 0).start, { error: "invalid" });
});

test("a pause applies when a later read shows every device paused; a scan once it's seen", () => {
  const before = view([{ id: "a" }]);
  const after = view([{ id: "a" }], [{ paused: true }, { paused: true }]);
  const b = invokeIn(emptyBook, "syncthing", "setPaused", true, ready(before), 0).book;
  const phase = (s: Syncthing, book = b) => (statusOf(observeIn(book, "syncthing", ready(s, 2)), "syncthing-1") as { phase: string }).phase;
  assert.equal(phase(after), "pending");
  assert.equal(phase({ ...before, done: "syncthing-1" }), "pending");
  assert.equal(phase({ ...after, done: "syncthing-1" }), "applied");
  const scan = invokeIn(emptyBook, "syncthing", "rescan", null, ready(before), 0).book;
  const scanning = view([{ id: "a", state: "scanning" }]);
  assert.equal(phase(scanning, scan), "pending");
  assert.equal(phase({ ...scanning, sent: "syncthing-1" }, scan), "applied");
  assert.equal(phase({ ...before, done: "syncthing-1" }, scan), "applied");
});

test("the card: folders with their state, the scan button, plain words for a refusal", () => {
  const s = view([{ id: "a", label: "notes" }, { id: "b", label: "music", paused: true }, { id: "c", label: "photos", errors: 2, items: 2 }]);
  const d = detailOf(emptyBook, "syncthing", ready(s), null, "");
  assert.deepEqual(d.sections[0]!.rows.map((r) => [r.kind, r.label, r.detail]), [["status", "2 items failed", "1 of 2 devices online"], ["button", "Look for changes now", ""]]);
  assert.deepEqual(d.sections[1]!.rows.map((r) => [r.label, r.detail]), [["notes", "Up to date"], ["music", "Paused"], ["photos", "2 items failed"]]);
  assert.equal(failText("syncthing", "setPaused", "driver", { ...s, phase: "gone" }), "not running");
  assert.equal(failText("syncthing", "rescan", "disappeared", s), "no folders to look in");
});

test("any order of answers, polls and requests ends in the last read, and at rest when let go", () => {
  const states = [parts([{ id: "a" }]), parts([{ id: "a", state: "syncing", need: 10, items: 1 }]), parts([{ id: "a" }], [{ paused: true }])].map((p) => JSON.stringify(p));
  const words = ["synced", "syncing", "paused"];
  for (let seed = 1; seed <= 400; seed++) {
    let r = seed;
    const random = (n: number): number => { r = (r * 48271) % 2147483647; return r % n; };
    let s = stInit;
    let now = 0; // which state the daemon is in
    let reading: { ask: number; text: string } | null = null;
    let news = false;
    let timer = false;
    let held = false;
    const step = (e: WatchEvent): void => {
      const o = stStep(s, e);
      s = o.state;
      if (o.timer >= 0) timer = o.timer > 0;
      if (o.read) reading = { ask: o.read, text: states[now]! };
    };
    const deliver = (): void => { const a = reading!; reading = null; step({ kind: "reply", ask: a.ask, down: "", text: a.text, at: 1 }); };
    for (let i = 0; i < 40; i++) {
      const k = random(7);
      if (k === 0) step({ kind: "hold", on: (held = !held) });
      else if (k === 1) { now = random(3); news = s.stream !== 0; }
      else if (k === 2 && reading) deliver();
      else if (k === 3 && news && s.stream) { news = false; step({ kind: "line", stream: s.stream, news: true, at: 1 }); }
      else if (k === 4 && !s.job) step({ kind: "request", request: `r${i}`, op: "setPaused", value: random(2) === 0 });
      else if (k === 5 && s.job) step({ kind: "wrote", request: s.job.request, status: 200 });
      else if (k === 6 && s.job) step({ kind: "settled", request: s.job.request });
    }
    if (s.job) step({ kind: "settled", request: s.job.request });
    if (!held) step({ kind: "hold", on: true });
    // a stream's first line always counts as news.
    step({ kind: "line", stream: s.stream, news: true, at: 1 });
    while (reading) deliver();
    assert.equal(stReadback(s).phase, words[now], `seed ${seed}`);
    step({ kind: "hold", on: false });
    while (reading) deliver();
    assert.deepEqual([s.stream, s.ask, timer, stReadback(s).live], [0, 0, false, false], `seed ${seed}`);
  }
});

test("a key never fits in what the machine keeps", () => {
  assert.ok(!JSON.stringify(stInit).includes("key"));
  assert.ok(!JSON.stringify(syncthing.commands).includes("8384"));
});
