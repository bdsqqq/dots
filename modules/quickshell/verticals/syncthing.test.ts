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
import { stAnswers, stConfig, stCurl, stDown, stEvents, stFirst, stInit, stParse, stPaths, stPlan, stPoll, stReadback, stRequest, stStep, stWrote, syncthing, type StParts, type Syncthing } from "./syncthing.ts";
import type { WatchEvent } from "./watch.ts";
import { emptyBook, failRequest, pendingOf, statusOf } from "./vertical.ts";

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

test("S10: only a GUI that is clearly on and plain http gets the key", () => {
  const to = address("127.0.0.1:8384");
  const base = "http://127.0.0.1:8384/rest/";
  // comments are nothing, wherever they are and whatever they say.
  const other = '<gui enabled="true" tls="false"><address>127.0.0.1:1</address><apikey>made-up-key</apikey></gui>';
  assert.equal(stConfig(`<!-- ${other} -->${xml(to)}`)?.base, base);
  assert.equal(stConfig(xml(`<!-- <address>127.0.0.1:1</address> -->${to}`))?.base, base);
  assert.equal(stConfig(xml(`<address>127.0.0.1:<!-- 1 -->8384</address><apikey>made-up-key</apikey>`)), null);
  // off, https however it is quoted, or not said.
  for (const a of ['enabled="false" tls="false"', "enabled='false' tls='false'", 'enabled="true" tls="1"', "enabled='true' tls='true'", 'enabled="true" tls = "true"', 'enabled="true" x:tls="true"',
    'enabled="true" tls="false" tls="true"', 'enabled="true"', 'tls="false"', "", 'enabled="true" tls="&#116;rue"', 'enabled="true" tls="false" /']) assert.equal(stConfig(xml(to, a)), null, a);
  assert.equal(stConfig(xml(to, "tls = 'false'\n enabled='true' sendBasicAuthPrompt=\"false\""))?.base, base);
  // twice, hidden or half: a parser could take the other one.
  for (const bad of [other + xml(to), xml(to + to), xml(to + "<address>127.0.0.1:1</address>"), xml(`${to}<address x="1">127.0.0.1:1</address>`), xml(`<![CDATA[${to}]]>`), `<!DOCTYPE x>${xml(to)}`, `<!-- ${xml(to)}`,
    xml("<address>127.0.0.1:8384</address><apikey>a&amp;b</apikey>"), xml(address("127.0.0.1:0")), xml(address("127.0.0.1:99999"))]) assert.equal(stConfig(bad), null, bad.slice(0, 60));
});

test("S14: the address and key are the GUI's own, where Syncthing would look for them", () => {
  const key = "<apikey>made-up-key</apikey>";
  const good = "<address>127.0.0.1:8384</address>";
  for (const gui of [`<other>${good}</other>${key}`, `<other>${address("127.0.0.1:1")}</other>`, `${good}<other>${key}</other>`, `<other>${good}</other>${good}${key}`, `<?x ${good} ?>${key}`, `<?x ${good}?>${good}${key}`,
    `<address>127.0.0.1:8384<x/></address>${key}`, `<address><x>127.0.0.1:8384</x></address>${key}`, `<x:address>127.0.0.1:8384</x:address>${key}`, `${good}${key}<x:address>192.0.2.4:1</x:address>`,
    `<other a="${good}"/>${key}`, `<other>${good}${key}`, `${good}${key}</other>`, `<address>127.0.0.1:8384</apikey></address>${key}`, `${good}${key}<!-- a -- b -->`, `${good}${key} < x`]) assert.equal(stConfig(xml(gui)), null, gui);
  const inner = `<gui enabled="true" tls="false">${good}${key}</gui>`;
  for (const all of [`<configuration><other>${inner}</other></configuration>`, `<other>${inner}</other>`, inner, `<configuration><?x ${inner} ?></configuration>`, `<configuration><?x <!-- ?>${inner}<?y --> ?></configuration>`,
    `<configuration>${inner}<other>${inner}</other></configuration>`, `<configuration>${inner}</configuration>x`, `<configuration>${inner}</configuration><configuration/>`, `<configuration>${inner}`]) assert.equal(stConfig(all), null, all);
  assert.ok(stConfig(`<?xml version="1.0" encoding="UTF-8"?>\n<configuration a='x > "y"'><ldap><address>192.0.2.4:1</address></ldap>${inner}<empty/></configuration>\n`));
});

test("the key and the folders are in what curl reads, not in its arguments", () => {
  assert.deepEqual(stCurl, ["curl", "-q", "-K", "-"]);
  const text = stRequest({ base: "http://127.0.0.1:1/rest/", key: 'a"b\\c' }, "GET", ["x?folder=1", "y"], 2.5);
  assert.ok(text.includes('header = "X-API-Key: a\\"b\\\\c"\n'), text);
  assert.ok(text.includes('noproxy = "*"\n') && text.includes("max-time = 2.5\n") && /\nmax-filesize = \d{7}\n/.test(text));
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
    state: f.state ?? "idle", errors: 0, pullErrors: f.errors ?? 0, needBytes: f.need ?? 0, globalBytes: f.size ?? 1000, needTotalItems: f.items ?? 0, error: f.error ?? "", watchError: "",
  });
  return out;
}
const view = (folders: Fake[], devices: Device[] = near): Syncthing => {
  const snap = stParse(JSON.stringify(parts(folders, devices)));
  assert.ok(snap);
  return stReadback({ ...stInit, held: true, live: true, snap, at: 1000 });
};
const ready = (s: Syncthing, generation = 1) => adoptIn("syncthing", s, generation);
const bodyOf = (plan: ReturnType<typeof stPlan>): unknown => ("body" in plan && plan.body !== "" ? JSON.parse(plan.body) : plan);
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
  assert.equal((readOut(emptyBook, "syncthing", ready(view([{ id: "a" }], [{ paused: true }, { connected: true }]))) as unknown as { state: { paused: string } }).state.paused, "some");
  // folders paused one by one: nothing syncs either, but resuming devices won't help.
  const folders = view([{ id: "a", paused: true }]);
  assert.deepEqual([folders.phase, folders.held], ["paused", 0]);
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
  const s = view([{ id: "a", label: "<img src=x>\n\u202eevil" }, { id: "raw-id", state: "error", error: "open /x:\nno such file" }]);
  assert.deepEqual(s.folders.map((f) => [f.name, f.error]), [["<img src=x> evil", ""], ["Unnamed folder", "open /x: no such file"]]);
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

test("S21: a device or folder that can't be read makes the whole read unread", () => {
  const all = parts([{ id: "a" }, { id: "p", paused: true }], [{ paused: false }, { paused: false }]) as Record<string, string>;
  assert.ok(stParse(JSON.stringify(all)));
  const bad = (path: string, change: (v: any) => void) => { const v = JSON.parse(all[path]!); change(v); return stParse(JSON.stringify({ ...all, [path]: JSON.stringify(v) })); };
  // the one left out could be the paused one: "none paused" would confirm a resume.
  for (const d of [null, 5, {}, { connected: true }, { paused: false }, { connected: true, paused: "true" }]) assert.equal(bad("system/connections", (v) => { v.connections["MADEUP-1"] = d; }), null, JSON.stringify(d));
  for (const f of [null, {}, { id: 5, paused: false }, { id: "b" }, { id: "b", paused: 1 }]) assert.equal(bad("config/folders", (v) => { v.push(f); }), null, JSON.stringify(f));
  for (const field of ["state", "needTotalItems", "needBytes", "globalBytes"]) assert.equal(bad("db/status?folder=a", (v) => { delete v[field]; }), null, field);
  assert.equal(bad("db/status?folder=a", (v) => { delete v.errors; delete v.pullErrors; }), null);
  assert.ok(bad("db/status?folder=a", (v) => { delete v.pullErrors; }));
});

test("events: the last one first, then only newer; a restart starts over", () => {
  assert.match(stPoll(-1)[1]!, /&limit=1&timeout=0$/);
  assert.match(stPoll(7)[1]!, /&since=7&timeout=4$/);
  assert.match(stPoll(7, true)[1]!, /&since=7&timeout=55$/);
  const run = (started: string) => JSON.stringify({ startTime: started, uptime: 5 });
  const at = (since: number, started = "monday") => ({ since, started });
  const got = (events: string, ran: string | undefined, from: typeof stFirst) => stEvents(stPoll(from.since).map((p) => (p === "system/status" ? ran! : events)), from);
  assert.deepEqual(got('[{"id":41,"globalID":900,"type":"StateChanged"}]', run("monday"), stFirst), { ...at(41), news: true });
  assert.deepEqual(got("[]", run("monday"), stFirst), { ...at(0), news: true });
  assert.deepEqual(got("[]", run("monday"), at(41)), { ...at(41), news: false });
  assert.deepEqual(got('[{"id":43},{"id":42}]', run("monday"), at(41)), { ...at(43), news: true });
  for (const bad of ["", "null", "{}", "nope"]) assert.equal(got(bad, run("monday"), at(3)), null);
  for (const bad of ["", "null", "[]", "{}", '{"startTime":""}', undefined]) assert.equal(got("[]", bad, at(3)), null);
  // S11: it restarted between two polls. it has nothing past 41 to tell yet, or tells of another 42.
  for (const said of ["[]", '[{"id":42}]']) assert.deepEqual(got(said, run("tuesday"), at(41)), { since: -1, started: "tuesday", news: true });
  // S20: it restarts between the two answers of any poll, the first too; the next one tells.
  for (const from of [stFirst, at(41)]) {
    let runs = "monday";
    const each = stPoll(from.since).map((p) => { const said = p === "system/status" ? run(runs) : runs === "monday" ? '[{"id":41}]' : "[]"; runs = "tuesday"; return said; });
    const next = stEvents(each, from)!;
    assert.ok(next.since === -1 || next.started === "monday", JSON.stringify(next));
    assert.equal(got('[{"id":3}]', run("tuesday"), next)!.since, next.since === -1 ? 3 : -1);
  }
});

test("requests: which paths, and when there's nothing to send", () => {
  const snap = (folders: Fake[], devices?: Device[]) => stParse(JSON.stringify(parts(folders, devices)))!;
  assert.deepEqual(bodyOf(stPlan("setPaused", true, snap([{ id: "a" }]))), { seconds: 8, paths: ["system/pause"] });
  assert.deepEqual(stPlan("setPaused", false, snap([{ id: "a" }])), { body: "" });
  assert.deepEqual(stPlan("setPaused", true, snap([{ id: "a" }], [])), { fail: "disappeared" });
  // S2: some paused: finish the job either way.
  const some = snap([{ id: "a" }], [{ paused: true }, {}]);
  assert.deepEqual(bodyOf(stPlan("setPaused", true, some)), { seconds: 8, paths: ["system/pause"] });
  assert.deepEqual(bodyOf(stPlan("setPaused", false, some)), { seconds: 8, paths: ["system/resume"] });
  assert.deepEqual(stPlan("setPaused", true, snap([{ id: "a" }], [{ paused: true }, { paused: true }])), { body: "" });
  assert.deepEqual(bodyOf(stPlan("rescan", null, snap([{ id: "a&b" }, { id: "p", paused: true }]))), { seconds: 0, paths: ["db/scan?folder=a%26b"] });
  assert.deepEqual(stPlan("rescan", null, snap([{ id: "p", paused: true }])), { fail: "disappeared" });
  for (const bad of ["true", 1, null, {}]) assert.deepEqual(invokeIn(emptyBook, "syncthing", "setPaused", bad, ready(view([{ id: "a" }])), 0).start, { error: "invalid" });
  assert.deepEqual(invokeIn(emptyBook, "syncthing", "rescan", true, ready(view([{ id: "a" }])), 0).start, { error: "invalid" });
});

test("S2: some paused is neither all nor none, in what it says and in when a request is done", () => {
  const some = view([{ id: "a" }], [{ paused: true }, { connected: true }]);
  const m = slotOf(emptyBook, "syncthing", ready(some))!;
  assert.deepEqual([m.summary, m.toggle!.on, m.toggle!.asks], ["1 of 2 paused", true, true]);
  // what needs somebody still comes first.
  assert.equal(says([{ id: "a", errors: 2, items: 2 }], [{ paused: true }, {}]), "2 items failed");
  const resume = (s: Syncthing) => detailOf(emptyBook, "syncthing", ready(s), null, "").sections[1]!.rows.find((r) => r.label === "Resume all")!;
  assert.deepEqual([resume(some).detail, resume(some).action], ["", { op: "setPaused", input: false }]);
  assert.equal(resume(view([{ id: "a", errors: 2, items: 2 }], [{ paused: true }, {}])).detail, "1 of 2 paused");
  for (const s of [view([{ id: "a" }]), view([{ id: "a" }], [{ paused: true }, { paused: true }])]) assert.ok(!detailOf(emptyBook, "syncthing", ready(s), null, "").sections.some((x) => x.rows.some((r) => r.label === "Resume all")));
  for (const on of [true, false]) {
    const book = invokeIn(emptyBook, "syncthing", "setPaused", on, ready(some), 0).book;
    assert.equal(pendingOf(observeIn(book, "syncthing", ready({ ...some, done: "syncthing-1" }, 2)), "syncthing")?.id, "syncthing-1");
  }
  // the whole way: resume all, with one of two paused.
  const said = (devices: Device[]) => JSON.stringify(parts([{ id: "a" }], devices));
  let o = stStep(stInit, { kind: "request", request: "r1", op: "setPaused", value: false });
  o = stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said([{ paused: true }, {}]), at: 1 });
  assert.deepEqual([JSON.parse(o.write!.body).paths, stReadback(o.state).done], [["system/resume"], ""]);
  o = stStep(o.state, { kind: "wrote", request: "r1", status: 200 });
  const still = stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said([{ paused: true }, {}]), at: 1 });
  assert.equal(stReadback(still.state).done, "");
  assert.equal(stReadback(stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said([{}, {}]), at: 1 }).state).done, "r1");
});

test("S3: a scan is done once every folder answered, not when one is seen running", () => {
  const said = JSON.stringify(parts([{ id: "a", state: "scanning" }, { id: "b" }]));
  const book = invokeIn(emptyBook, "syncthing", "rescan", null, ready(view([{ id: "a", state: "scanning" }, { id: "b" }])), 0).book;
  const phase = (s: typeof stInit) => (statusOf(observeIn(book, "syncthing", ready(stReadback(s), 2)), "syncthing-1") as { phase: string }).phase;
  let o = stStep(stInit, { kind: "hold", on: true });
  o = stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said, at: 1 });
  o = stStep(o.state, { kind: "request", request: "syncthing-1", op: "rescan", value: null });
  o = stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said, at: 1 });
  assert.equal(JSON.parse(o.write!.body).paths.length, 2);
  assert.equal(phase(o.state), "pending", "somebody else's scan");
  const refused = stStep(o.state, { kind: "wrote", request: "syncthing-1", status: 403 });
  assert.deepEqual(refused.failed, { request: "syncthing-1", reason: "denied" });
  assert.equal(phase(refused.state), "pending");
  o = stStep(o.state, { kind: "wrote", request: "syncthing-1", status: 200 });
  assert.equal(phase(o.state), "pending");
  o = stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said, at: 1 });
  assert.equal(phase(o.state), "applied");
  // one of two folders refused is a refusal; an answer missing is no answer.
  assert.deepEqual([stDown(0, [{ status: 200 }, { status: 403 }], 2), stDown(0, [{ status: 200 }], 2)], ["refused", "odd"]);
  // a long one doesn't keep anyone from pausing.
  assert.ok("accepted" in invokeIn(book, "syncthing", "setPaused", true, ready(view([{ id: "a" }])), 1).start);
  assert.deepEqual(invokeIn(book, "syncthing", "rescan", null, ready(view([{ id: "a" }])), 1).start, { error: "busy" });
});

test("S15, S16: an answer that was lost: a pause is looked for, a scan can't be", () => {
  const said = (paused: boolean) => JSON.stringify(parts([{ id: "a" }], [{ paused }]));
  const sent = (op: string, value: unknown) => {
    let o = stStep(stInit, { kind: "hold", on: true });
    o = stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said(false), at: 1 });
    o = stStep(o.state, { kind: "request", request: "r1", op, value });
    return stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said(false), at: 1 });
  };
  const reply = (o: ReturnType<typeof sent>, paused: boolean) => stStep(o.state, { kind: "reply", ask: o.state.ask, down: "", text: said(paused), at: 1 });
  let o = stStep(sent("setPaused", true).state, { kind: "wrote", request: "r1", status: 0 });
  assert.equal(o.failed, null);
  assert.equal(stReadback(reply(o, true).state).done, "r1");
  // not yet, then out of time, then it's there.
  o = reply(o, false);
  assert.deepEqual([o.failed, stReadback(o.state).done], [null, ""]);
  o = stStep(o.state, { kind: "settled", request: "r1" });
  assert.equal(failText("syncthing", "setPaused", "timeout", stReadback(o.state)), "timed out · tap to retry");
  o = stStep(o.state, { kind: "line", stream: o.state.stream, news: true, at: 1 });
  assert.equal(failText("syncthing", "setPaused", "timeout", stReadback(reply(o, true).state)), "");
  // nothing shows that every folder was looked in.
  const scan = stStep(sent("rescan", null).state, { kind: "wrote", request: "r1", status: 0 });
  assert.deepEqual([scan.failed, stReadback(reply(scan, false).state).so], [{ request: "r1", reason: "driver" }, ""]);
  const ok = { status: 200 };
  assert.deepEqual([stWrote(0, [ok, ok], 2), stWrote(0, [ok, { status: 403 }], 2), stWrote(0, [ok, { status: 500 }], 2), stWrote(28, [], 1), stWrote(52, [ok], 2), stWrote(-1, [], 1), stWrote(7, [], 1)], [200, 403, 500, 0, 0, 0, -1]);
});

test("S16: only the request limits a scan; 'still looking' lasts while a folder is", () => {
  const plan = bodyOf(stPlan("rescan", null, stParse(JSON.stringify(parts([{ id: "a" }])))!)) as { seconds: number; paths: string[] };
  assert.ok(stRequest({ base: "b", key: "k" }, "POST", plan.paths, plan.seconds).includes("max-time = 0\n"));
  const says = (s: Syncthing) => failText("syncthing", "rescan", "timeout", s);
  const two = (state: string) => view([{ id: "a" }, { id: "b", state }]);
  assert.deepEqual([says(two("scanning")), says(two("scan-waiting")), says(two("idle")), says(two("syncing")), says({ ...two("scanning"), live: false })], ["still looking", "still looking", "", "", ""]);
  assert.equal(failText("syncthing", "rescan", "driver", two("idle")), "couldn't look in every folder");
  // in the card: under the button, then gone.
  const book = failRequest(invokeIn(emptyBook, "syncthing", "rescan", null, ready(two("idle")), 0).book, "syncthing-1", "timeout");
  const button = (s: Syncthing) => { const d = detailOf(book, "syncthing", ready(s, 2), null, ""); const r = d.sections[1]!.rows.find((x) => x.key === "rescan")!; return [r.detail, r.error, d.note]; };
  assert.deepEqual([button(two("scanning")), button(two("idle"))], [["still looking", true, ""], ["", false, ""]]);
});

test("pausing asks, on a tile, in the card and in the launcher; resuming doesn't", () => {
  const card = (s: Syncthing) => detailOf(emptyBook, "syncthing", ready(s), null, "");
  const on = view([{ id: "a" }]);
  const t = slotOf(emptyBook, "syncthing", ready(on))!.toggle!;
  assert.deepEqual([t.on, t.asks, t.action], [true, true, { op: "setPaused", input: true }]);
  assert.equal(card(on).toggle, null);
  assert.deepEqual(card(on).sections[0]!.rows.map((r) => [r.kind, r.label, r.checked, r.confirm!.title]), [["toggle", "Syncing", true, "Pause all syncing?"]]);
  assert.match(card(on).sections[0]!.rows[0]!.confirm!.detail, /stays paused after a restart/);
  const paused = view([{ id: "a" }], [{ paused: true }]);
  assert.equal(slotOf(emptyBook, "syncthing", ready(paused))!.toggle!.asks, false);
  assert.deepEqual(card(paused).toggle!.action, { op: "setPaused", input: false });
  const kinds = syncthing.commands.map((c) => [c.id, c.kind]);
  assert.deepEqual(kinds, [["syncthing-pause", "confirm"], ["syncthing-resume", "run"], ["syncthing-rescan", "run"]]);
  // nobody to sync with: nothing to switch.
  assert.ok(!card(view([{ id: "a" }], [])).sections.some((x) => x.rows.some((r) => r.kind === "toggle")));
});

test("a pause applies when a later read shows every device paused", () => {
  const before = view([{ id: "a" }]);
  const after = view([{ id: "a" }], [{ paused: true }, { paused: true }]);
  const b = invokeIn(emptyBook, "syncthing", "setPaused", true, ready(before), 0).book;
  const phase = (s: Syncthing, book = b) => (statusOf(observeIn(book, "syncthing", ready(s, 2)), "syncthing-1") as { phase: string }).phase;
  assert.equal(phase(after), "pending");
  assert.equal(phase({ ...before, done: "syncthing-1" }), "pending");
  assert.equal(phase({ ...after, done: "syncthing-1" }), "applied");
  // S1: a read that failed says nothing about pauses.
  const resume = invokeIn(emptyBook, "syncthing", "setPaused", false, ready(after), 0).book;
  for (const down of ["silent", "refused", "gone", "odd"] as const) assert.equal(phase(stReadback({ ...stInit, held: true, live: true, down, done: "syncthing-1" }), resume), "pending", down);
});

test("the card: folders with their state, the scan button, plain words for a refusal", () => {
  const s = view([{ id: "a", label: "notes" }, { id: "b", label: "music", paused: true }, { id: "c", label: "photos", errors: 2, items: 2 }]);
  const d = detailOf(emptyBook, "syncthing", ready(s), null, "");
  assert.deepEqual(d.sections[1]!.rows.map((r) => [r.kind, r.label, r.detail]), [["status", "2 items failed", "1 of 2 devices online"], ["button", "Look for changes now", ""]]);
  assert.deepEqual(d.sections[2]!.rows.map((r) => [r.label, r.detail]), [["notes", "Up to date"], ["music", "Paused"], ["photos", "2 items failed"]]);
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
      if (reading && reading.ask !== s.ask) reading = null;
      if (!reading && s.ask) reading = { ask: s.ask, text: states[now]! };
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
