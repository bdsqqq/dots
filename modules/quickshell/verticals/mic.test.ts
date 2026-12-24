/**
 * the mic vertical: what counts as muted, which microphone a mute lands on,
 * and the launcher's input chooser.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/mic.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { commands } from "../launcher/commands.ts";
import { providersFor, results } from "../launcher/results.ts";
import { mic, micEar, micKnown, micStep, sourceId, type Ear, type EarEffect, type EarEvent, type MicCue, type MicReadback } from "./mic.ts";
import { adoptIn, choicesOf, detailOf, invokeIn, invokeJson, observeIn, readOut, slotOf, statusIn } from "./registry.ts";
import { emptyBook, expire, failRequest, type Availability, type Book } from "./vertical.ts";

const built = sourceId(56, "alsa.mic", 1);
const headset = sourceId(70, "bluez.headset", 2);
const raw = (over: Partial<MicReadback> = {}): MicReadback => ({
  backend: true,
  sources: [{ node: 56, name: "alsa.mic", gen: 1, label: "Digital Microphone" }, { node: 70, name: "bluez.headset", gen: 2, label: "Headset" }],
  current: 1,
  known: { muted: false, unread: false, unsure: false, confirmed: [] },
  ...over,
});
const known = (muted: boolean | null, confirmed: string[] = []) => ({ known: { muted, unread: false, unsure: false, confirmed } });
let gen = 0;
const at = (over: Partial<MicReadback> = {}): Availability<unknown> => adoptIn("mic", raw(over), ++gen);
const tile = (a: Availability<unknown>) => slotOf(emptyBook, "mic", a)!;
const phase = (book: Parameters<typeof statusIn>[0], id = "mic-1") => {
  const s = statusIn(book, id) as { phase: string; reason?: string };
  return s.reason ? `${s.phase}: ${s.reason}` : s.phase;
};

test("blue is live, and the words say which", () => {
  const live = tile(at());
  assert.deepEqual([live.symbol, live.summary, live.toggle?.on], ["microphone.fill", "On", true]);
  const muted = tile(at(known(true)));
  assert.deepEqual([muted.symbol, muted.summary, muted.toggle?.on], ["microphone.slash.fill", "Muted", false]);
});

test("never muted, and never off, without a reading that says so", () => {
  const cases: [Partial<MicReadback>, string][] = [
    [{ backend: false, ...known(true) }, "Sound isn't running"],
    [{ sources: [], current: 0, ...known(true) }, "No microphone"],
    [{ current: 99, ...known(true) }, "No microphone"],
    [{ known: { muted: null, unread: true, unsure: false, confirmed: [] } }, "Can't read the microphone"],
  ];
  for (const [over, words] of cases) {
    const a = at(over);
    const t = tile(a);
    assert.deepEqual([a.status, t.ready, t.summary, t.symbol, t.toggle], ["unavailable", false, words, "microphone.fill", null]);
    assert.deepEqual(invokeIn(emptyBook, "mic", "setMuted", true, a, 0).start, { error: "unavailable" });
  }
  assert.equal(adoptIn("mic", null, 1).status, "loading");
  // R4: nor on. no switch, which would be one or the other.
  const t = tile(at(known(null)));
  assert.deepEqual([t.summary, t.symbol, t.toggle, t.unset], ["Checking…", "microphone.fill", null, true]);
  assert.equal(detailOf(emptyBook, "mic", at(known(null)), null, "").toggle, null);
  assert.deepEqual([tile(at()).toggle?.busy, tile(at()).unset], [false, false]);
  // a pending unmute is no proof that the microphone is on.
  const asked = { muted: null, asked: true, unread: false, unsure: false, confirmed: [] };
  const unmute = invokeJson(emptyBook, "mic", "setMuted", "false", at(known(true)), 0);
  assert.equal(tile(at({ known: asked })).toggle, null);
  assert.equal(detailOf(unmute.book, "mic", at({ known: asked }), null, "").toggle, null);
  // not known and nothing more to wait for: still never "Muted", and it can be muted.
  const unsure = at({ known: { muted: null, unread: false, unsure: true, confirmed: [] } });
  assert.deepEqual([tile(unsure).summary, tile(unsure).symbol, tile(unsure).toggle], ["Can't tell", "microphone.fill", null]);
  const mute = detailOf(emptyBook, "mic", unsure, null, "").sections[0]!.rows;
  assert.deepEqual(mute.map((r) => [r.kind, r.label, r.action]), [["button", "Mute", { op: "setMuted", input: { id: built, muted: true } }]]);
  assert.ok("accepted" in invokeIn(emptyBook, "mic", "setMuted", mute[0]!.action!.input, unsure, 0).start);
  for (const k of [known(null), known(false), { known: asked }]) assert.equal(detailOf(emptyBook, "mic", at(k), null, "").sections.length, 1);
});

test("a mute applies only when a reading confirms that very request", () => {
  const b = invokeJson(emptyBook, "mic", "setMuted", "true", at(), 0);
  assert.deepEqual(b.dispatch?.target, { id: built, gen: 1, muted: true });
  const see = (over: Partial<MicReadback>) => phase(observeIn(b.book, "mic", at(over)));
  assert.equal(see(known(true)), "pending", "someone else's mute isn't this request's proof");
  assert.equal(see(known(true, ["mic-2"])), "pending");
  assert.equal(see(known(true, ["mic-1"])), "applied");
  assert.equal(phase(expire(b.book, 4000)), "failed: timeout");
});

test("muting what already reads as muted is still written and confirmed", () => {
  assert.ok(invokeIn(emptyBook, "mic", "setMuted", true, at(known(true)), 0).dispatch);
});

test("a press lands on the microphone it was on, or nowhere", () => {
  const press = tile(at()).toggle!.action;
  assert.deepEqual(press, { op: "setMuted", input: { id: built, muted: true } });
  const swapped = at({ current: 2 });
  assert.deepEqual(invokeIn(emptyBook, "mic", press.op, press.input, swapped, 0).start, { error: "stale" });
  // same node id, another microphone; and the same one, unplugged and back.
  for (const again of [{ node: 56, name: "usb.mic", gen: 3, label: "USB" }, { node: 56, name: "alsa.mic", gen: 3, label: "Digital Microphone" }]) {
    const recycled = at({ sources: [again], current: 3 });
    assert.deepEqual(invokeIn(emptyBook, "mic", press.op, press.input, recycled, 0).start, { error: "stale" });
    assert.deepEqual(invokeIn(emptyBook, "mic", "selectInput", built, recycled, 0).start, { error: "stale" });
  }
  // the default changes once it's under way: never "applied" on the new one.
  const b = invokeIn(emptyBook, "mic", press.op, press.input, at(), 0);
  const after = observeIn(b.book, "mic", at({ current: 2, ...known(true, ["mic-1"]) }));
  assert.equal(phase(after), "failed: disappeared");
});

test("only a boolean, or a handle with one", () => {
  for (const bad of [null, 0, 1, "true", {}, { id: built }, { muted: true }, { id: 56, muted: true }, { id: "56", muted: true }, [true]])
    assert.deepEqual(invokeIn(emptyBook, "mic", "setMuted", bad, at(), 0).start, { error: "invalid" }, JSON.stringify(bad));
  for (const bad of [null, 56, "56", ""]) assert.deepEqual(invokeIn(emptyBook, "mic", "selectInput", bad, at(), 0).start, { error: "invalid" });
});

test("choosing an input: named node, applied once it's the default, gone if it goes", () => {
  const b = invokeIn(emptyBook, "mic", "selectInput", headset, at(), 0);
  assert.deepEqual(b.dispatch?.target, { id: headset, gen: 2 });
  assert.equal(phase(observeIn(b.book, "mic", at())), "pending");
  assert.equal(phase(observeIn(b.book, "mic", at({ current: 2, ...known(null) }))), "applied");
  assert.equal(phase(observeIn(b.book, "mic", at({ sources: [raw().sources[0]!] }))), "failed: disappeared");
  assert.equal(invokeIn(emptyBook, "mic", "selectInput", built, at(), 0).dispatch, undefined, "already the default");
});

test("the detail card: one switch, the inputs, the state in words on the one in use", () => {
  const d = detailOf(emptyBook, "mic", at(known(true)), null, "");
  assert.equal(d.title, "Default microphone");
  assert.equal(d.toggle?.on, false);
  assert.deepEqual(d.sections.map((s) => [s.title, s.rows.map((r) => [r.label, r.detail, r.checked])]), [["Other inputs may still be on.", [["Digital Microphone", "Muted", true], ["Headset", "", false]]]]);
  const refused = detailOf(emptyBook, "mic", at(), { op: "setMuted", input: { id: headset, muted: true }, reason: "stale" }, "");
  assert.equal(refused.note, "The microphone changed, try again");
});

test("read out: handles, no node ids or names", () => {
  assert.deepEqual((readOut(emptyBook, "mic", at()) as { state: unknown }).state, {
    muted: false,
    current: built,
    inputs: [{ id: built, label: "Digital Microphone" }, { id: headset, label: "Headset" }],
  });
});

test("the launcher's rows run exactly these checked ops", () => {
  const scope = (commandId: string) => ({ kind: "command", commandId }) as const;
  assert.deepEqual(providersFor(scope("mic-input"), commands), ["vertical:mic"]);
  assert.deepEqual(providersFor(scope("mic-mute"), commands), ["vertical:mic:mute"]);
  const rows = (id: string) => results({ query: "", scope: scope(id), apps: [], commands, providers: { "vertical:mic": choicesOf("mic", at()), "vertical:mic:mute": choicesOf("mic", at(), "mute") } });
  assert.deepEqual(rows("mic-input").map((r) => [r.title, r.subtitle]), [["Digital Microphone", "current"], ["Headset", ""]]);
  assert.deepEqual(rows("mic-mute").map((r) => r.title), ["mute Digital Microphone", "unmute Digital Microphone"]);
  const run = (id: string, i: number, then = at()) => {
    const a = rows(id)[i]!.action;
    assert.equal(a.kind, "exec");
    const argv = (a as { steps: readonly (readonly string[])[] }).steps[0]!;
    assert.deepEqual(argv.slice(0, 6), ["qs", "ipc", "call", "controls", "invoke", "mic"]);
    return invokeJson(emptyBook, "mic", argv[6]!, argv[7]!, then, 0);
  };
  assert.deepEqual(run("mic-input", 1).dispatch?.target, { id: headset, gen: 2 });
  assert.deepEqual([0, 1].map((i) => run("mic-mute", i).dispatch?.target), [true, false].map((muted) => ({ id: built, gen: 1, muted })));
  // the row was for the microphone it names: another default by now is stale.
  for (const i of [0, 1]) assert.deepEqual(run("mic-mute", i, at({ current: 2 })).start, { error: "stale" });
  assert.equal(mic.commands.length, 2);
});

// ---- the ear: mic.ts's bookkeeping, driven event by event.

const cue = (muted: boolean, key = 1, ready = true): MicCue => ({ key, ready, muted });
const says = (muted: boolean, late = false): EarEvent => ({ type: "read", text: muted ? "Volume: 1.00 [MUTED]\n" : "Volume: 1.00\n", ok: !late, late });
const hung: EarEvent = { type: "read", text: "", ok: false, late: true };
/** feeds events; the effects of the last one. */
const feed = (e: Ear, ...events: EarEvent[]): { ear: Ear; did: string[]; effects: EarEffect[] } => {
  let effects: EarEffect[] = [];
  for (const ev of events) ({ ear: e, effects } = micStep(e, ev));
  return { ear: e, effects, did: effects.map((x) => (x.do === "fail" ? `fail ${x.request} ${x.reason}` : x.do)) };
};
const mutedEar = feed(micEar, { type: "cue", cue: cue(true) }, says(true)).ear;

test("an outside unmute ends Muted at once, before any reading", () => {
  assert.equal(micKnown(mutedEar, cue(true)).muted, true);
  // even a view that asks before the ear was told.
  assert.equal(micKnown(mutedEar, cue(false)).muted, null);
  const after = feed(mutedEar, { type: "cue", cue: cue(false) });
  assert.deepEqual([after.ear.heard, after.did], [null, ["read"]]);
  // losing readiness, or the source, does too.
  assert.equal(feed(mutedEar, { type: "cue", cue: cue(true, 1, false) }).ear.heard, null);
  assert.equal(feed(mutedEar, { type: "cue", cue: null }).ear.heard, null);
});

test("a wpctl that hangs, fails or never starts is given up, not repeated for ever", () => {
  for (const [ev, most] of [[hung, 3], [{ type: "read", text: "", ok: false, late: false }, 10]] as [EarEvent, number][]) {
    let e = feed(mutedEar, { type: "cue", cue: cue(false) }).ear;
    let n = 0;
    for (; !e.unread; n++) {
      const r = feed(e, ev);
      e = r.did.includes("retry") ? feed(r.ear, { type: "retry" }).ear : r.ear;
      assert.equal(e.heard, null);
    }
    assert.equal(n, most);
    assert.equal(e.reading, 0);
    // the next change is news again.
    assert.deepEqual(feed(e, { type: "cue", cue: cue(true) }).did, ["read"]);
  }
});

test("a reading begun before a change or a write counts for nothing", () => {
  const asked = feed(mutedEar, { type: "cue", cue: cue(false) }, says(false), { type: "write", request: "r", key: 1, muted: true });
  assert.deepEqual(asked.did, ["write", "read"]);
  // confirming, then unmuted from outside while wpctl still held "muted".
  const beaten = feed(asked.ear, { type: "cue", cue: cue(false) });
  assert.deepEqual(beaten.did, ["kill"]);
  const late = feed(beaten.ear, says(true));
  assert.deepEqual([late.ear.heard, late.ear.confirmed, late.did], [null, [], ["read"]]);
  assert.deepEqual(feed(late.ear, says(false)).ear.heard, false);
  // unbeaten, the same reading does confirm.
  const ok = feed(asked.ear, says(true)).ear;
  assert.deepEqual([ok.heard, ok.confirmed], [true, ["r"]]);
});

test("muted takes both quickshell and wpctl", () => {
  const e = feed(micEar, { type: "cue", cue: cue(false) }, says(true));
  assert.deepEqual([e.ear.heard, e.did], [null, ["retry"]]);
  // it stays so: say that, and let a press put both right.
  let u = e.ear;
  for (let i = 0; i < 9; i++) u = feed(u, { type: "retry" }, says(true)).ear;
  assert.deepEqual([u.heard, u.unread, u.unsure, feed(u, { type: "retry" }).did], [null, false, true, ["read"]]);
  const write = (e: Ear, muted: boolean): EarEffect | undefined => feed(e, { type: "write", request: "r", key: 1, muted }).effects[0];
  assert.deepEqual(write(u, true), { do: "write", key: 1, muted: true });
  assert.deepEqual(write(u, false), { do: "rebind" });
  assert.equal(feed(u, { type: "write", request: "r", key: 1, muted: true }, says(true)).ear.heard, true);
});

test("a write that doesn't take: live is shown, it fails, and the next press has quickshell look again", () => {
  let r = feed(micEar, { type: "cue", cue: cue(false) }, says(false), { type: "write", request: "r", key: 1, muted: true });
  const did: string[] = [];
  for (let i = 0; i < 10; i++) {
    r = feed(r.ear, says(false));
    did.push(...r.did);
    assert.equal(r.ear.heard, false);
    if (i < 9) r = feed(r.ear, { type: "retry" });
  }
  assert.deepEqual(did.slice(9), ["fail r driver"]);
  assert.deepEqual(feed(r.ear, { type: "retry" }).did, []);
  // quickshell holds "muted", wpctl read live: S8.
  const again = feed(r.ear, { type: "write", request: "s", key: 1, muted: true });
  assert.deepEqual(again.did, ["rebind", "retry"]);
  const away = feed(again.ear, { type: "cue", cue: cue(true, 1, false) });
  assert.deepEqual(away.did, ["retry"]);
  // muted by someone else meanwhile: nothing is written, a reading confirms.
  assert.deepEqual(feed(away.ear, { type: "cue", cue: cue(true) }).did, ["resume"]);
  const already = feed(away.ear, { type: "cue", cue: cue(true) }, { type: "fresh" });
  assert.deepEqual([already.did, feed(already.ear, says(true)).ear.confirmed], [["read"], ["s"]]);
  // still live: once, and what was asked.
  const live = feed(away.ear, { type: "cue", cue: cue(false, 1, false) }, { type: "cue", cue: cue(false) }, { type: "fresh" });
  assert.deepEqual([live.effects[0], live.did], [{ do: "write", key: 1, muted: true }, ["write", "read"]]);
  assert.deepEqual(feed(live.ear, says(true)).ear.confirmed, ["s"]);
  assert.deepEqual(feed(mutedEar, { type: "write", request: "s", key: 1, muted: true }).effects[0], { do: "write", key: 1, muted: true });
});

test("a node that can't be read anew: nothing is written, it fails, and nothing is written later", () => {
  // `ready` never goes (something else holds it), or never comes back.
  for (const gone of [false, true]) {
    let e = feed(mutedEar, { type: "write", request: "r", key: 1, muted: true }, says(false)).ear;
    for (let i = 0; i < 9; i++) e = feed(e, { type: "retry" }, says(false)).ear;
    const did: string[] = [];
    let r = feed(e, { type: "write", request: "s", key: 1, muted: true });
    if (gone) r = feed(r.ear, { type: "cue", cue: cue(true, 1, false) });
    for (let i = 0; i < 12 && !did.includes("fail s driver"); i++) {
      r = feed(r.ear, { type: "retry" });
      did.push(...r.did);
      if (r.did.includes("read")) { r = feed(r.ear, says(false)); did.push(...r.did); }
    }
    assert.ok(did.includes("fail s driver"), did.join());
    if (!gone) r = feed(r.ear, { type: "cue", cue: cue(false, 1, false) });
    r = feed(r.ear, { type: "cue", cue: cue(false) });
    did.push(...r.did, ...feed(r.ear, { type: "fresh" }).did);
    assert.ok(!did.includes("write"), did.join());
  }
});

test("a reader that was killed or failed says nothing, whatever it printed", () => {
  const asked = feed(micEar, { type: "cue", cue: cue(false) }, says(false), { type: "write", request: "r", key: 1, muted: true }).ear;
  for (const [ok, late] of [[false, true], [true, true], [false, false]] as const) {
    const r = feed(asked, { type: "read", text: "Volume: 1.00 [MUTED]\n", ok, late });
    assert.deepEqual([r.ear.heard, r.ear.confirmed, r.did], [null, [], ["retry"]], `ok ${ok} late ${late}`);
  }
});

test("another default fails what was asked of the last, also from A to B to A, or unplugged", () => {
  const asked = feed(micEar, { type: "cue", cue: cue(false) }, says(false), { type: "write", request: "r", key: 1, muted: true }).ear;
  for (const other of [cue(true, 2), null]) {
    const gone = feed(asked, { type: "cue", cue: other });
    assert.ok(gone.did.includes("fail r disappeared"));
    const back = feed(gone.ear, { type: "cue", cue: cue(true) }, says(true), says(true));
    assert.deepEqual([back.ear.heard, back.ear.confirmed], [true, []]);
  }
  // and a write meant for the last one is never sent.
  assert.deepEqual(feed(asked, { type: "cue", cue: cue(false, 2) }, { type: "write", request: "s", key: 1, muted: true }).did, ["fail s disappeared"]);
});

/**
 * pipewire, wpctl and quickshell's cache in any order. truth changes on the
 * server and its signal is queued; wpctl answers with the truth at some moment
 * of its run, looked up by node id, which is reused; our own write shows in
 * the cache at once and on the server later, or is rejected there; a rebind
 * takes the server's word again, after the writes before it.
 */
test("random interleavings: never Muted on a live microphone, never a write to another, nor one nobody asked for", () => {
  let seed = 7;
  const rnd = (n: number): number => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
  type Node = { key: number; id: number; muted: boolean; cache: boolean; ready: boolean; signals: boolean[]; writes: { muted: boolean; pressed: number }[] };
  let shownMuted = 0, applied = 0, landed = 0, failed = 0, hangs = 0, rebinds = 0, rejected = 0, afterRebind = 0;
  for (let run = 0; run < 800; run++) {
    let keys = 0;
    const fresh = (): Node => ({ key: ++keys, id: 49 + keys, muted: rnd(2) === 0, cache: false, ready: true, signals: [], writes: [] });
    let nodes = [fresh(), fresh()];
    let current: Node | null = null;
    let ear = micEar;
    let book: Book = emptyBook;
    let retry = false;
    let resume = false;
    let wanted: { request: string; muted: boolean } | null = null; // the press under way
    let rebound = false;
    let wpctl: { id: number; saw: boolean | null | undefined } | null = null;
    let g = 0;
    const now = (): MicCue => (current ? { key: current.key, ready: current.ready, muted: current.cache } : null);
    const avail = (): Availability<unknown> =>
      adoptIn("mic", { backend: true, sources: nodes.map((n) => ({ node: n.id, name: "n", gen: n.key, label: "L" })), current: current ? current.key : 0, known: micKnown(ear, now()) }, ++g);
    const step = (ev: EarEvent): void => {
      const r = micStep(ear, ev);
      ear = r.ear;
      for (const x of r.effects) {
        if (x.do === "write") {
          assert.equal(x.key, current!.key);
          const w = wanted as { request: string; muted: boolean } | null;
          assert.ok(w && w.muted === x.muted, `run ${run}: wrote ${x.muted}, asked ${w && w.muted}`);
          assert.equal(phase(book, w.request), "pending", `run ${run}: written after it was over`);
          if (rebound) afterRebind++;
          if (current!.cache !== x.muted) { current!.cache = x.muted; current!.writes.push({ muted: x.muted, pressed: x.key }); step({ type: "cue", cue: now() }); }
        } else if (x.do === "rebind") {
          rebinds++;
          rebound = true;
          if (rnd(8) > 0) { current!.ready = false; current!.signals = []; step({ type: "cue", cue: now() }); } // else something holds it
        } else if (x.do === "read") wpctl = { id: current!.id, saw: undefined };
        else if (x.do === "kill") wpctl = { id: -1, saw: null };
        else if (x.do === "retry") retry = true;
        else if (x.do === "resume") resume = true;
        else if (x.do === "fail") { book = failRequest(book, x.request, x.reason); failed++; }
      }
      check();
    };
    const check = (): void => {
      const a = avail();
      book = observeIn(book, "mic", a);
      if (a.status !== "ready") return;
      const s = a.state as { muted: boolean | null; confirmed: readonly string[] };
      if (tile(a).summary !== "Muted") return;
      shownMuted++;
      assert.equal(s.muted, true);
      // live is allowed under "Muted" only while its signal is still on the way.
      assert.ok(current!.muted || current!.signals.includes(false) || current!.writes.some((w) => !w.muted), `run ${run}: Muted on a live microphone`);
    };
    for (let i = 0; i < 120; i++) {
      const n = nodes[rnd(nodes.length)];
      if (resume && rnd(2) === 0) { resume = false; step({ type: "fresh" }); }
      switch (rnd(10)) {
        case 0: if (n && !n.ready) { // a rebind comes back
          for (const w of n.writes.splice(0)) n.muted = w.muted;
          n.cache = n.muted;
          if (n === current) step({ type: "cue", cue: now() });
          n.ready = true;
          if (n === current) step({ type: "cue", cue: now() });
        } else if (n) { n.muted = !n.muted; n.signals.push(n.muted); } break; // someone else
        case 1: case 2: if (n && n.signals.length > 0) { n.cache = n.signals.shift()!; if (n === current) step({ type: "cue", cue: now() }); } break;
        case 3: if (n && n.writes.length > 0) {
          const w = n.writes.shift()!;
          assert.equal(w.pressed, n.key);
          if (rnd(3) === 0) rejected++;
          else {
            landed++;
            if (n.muted !== w.muted) { n.muted = w.muted; if (n.ready) n.signals.push(w.muted); }
          }
        } break;
        case 4: { // wpctl looks at the server
          const w = wpctl as { id: number; saw: boolean | null | undefined } | null;
          if (w && w.saw === undefined) { const at = nodes.find((x) => x.id === w.id); w.saw = at ? at.muted : null; }
        } break;
        case 5: { // and later its output arrives, or it hung and was killed
          const w = wpctl as { id: number; saw: boolean | null | undefined } | null;
          if (w && w.saw !== undefined) { wpctl = null; step(w.saw === null ? { type: "read", text: "", ok: false, late: false } : says(w.saw)); }
          else if (w && rnd(6) === 0) { wpctl = null; hangs++; step(hung); }
        } break;
        case 6: if (retry) { retry = false; step({ type: "retry" }); } break;
        case 7: if (rnd(4) === 0) { // the default moves
          current = n ?? null;
          step({ type: "cue", cue: now() });
        } break;
        case 8: if (rnd(6) === 0 && n) { // unplugged, and another takes its id
          nodes = nodes.filter((x) => x !== n).concat(rnd(3) > 0 ? [Object.assign(fresh(), { id: n.id })] : []);
          if (current === n) { current = nodes[0] ?? null; step({ type: "cue", cue: now() }); }
          if (nodes.length === 0) nodes = [fresh()];
        } break;
        case 9: if (current) { // a press, on what the tile shows or showed
          const a = avail();
          const b = invokeIn(book, "mic", "setMuted", { id: sourceId((current as Node).id, "n", (current as Node).key), muted: rnd(3) > 0 }, a, 0);
          book = b.book;
          if (b.dispatch) {
            const d = b.dispatch.target as { gen: number; muted: boolean };
            wanted = { request: b.dispatch.request, muted: d.muted };
            rebound = false;
            step({ type: "write", request: b.dispatch.request, key: d.gen, muted: d.muted });
          }
        } break;
      }
      check();
      const w = wanted as { request: string; muted: boolean } | null;
      if (w && phase(book, w.request) !== "pending") { wanted = null; step({ type: "drop", request: w.request }); }
    }
    applied += book.requests.filter((r) => r.phase === "applied").length;
  }
  for (const [what, n] of Object.entries({ shownMuted, applied, landed, failed, hangs, rebinds, rejected, afterRebind })) assert.ok(n > 100, `${what}: ${n}`);
});
