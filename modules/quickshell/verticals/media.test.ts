/**
 * now playing: which player is shown, what a request lands on, and what other
 * apps' text can do to a tile. MediaProvider.qml itself only runs in the shell.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/media.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { media, mediaKept, mediaMark, mediaText, playerId, type Media, type MediaReadback } from "./media.ts";
import { choicesOf, detailOf, failText, invokeIn, invokeJson, observeIn, readOut, slotOf, statusIn } from "./registry.ts";
import { adoptWith, emptyBook, expire, type Availability, type Book } from "./vertical.ts";

type Raw = MediaReadback["players"][number];
const player = (gen: number, over: Partial<Raw> = {}): Raw => ({
  gen,
  name: `org.mpris.MediaPlayer2.p${gen}`,
  identity: `Player ${gen}`,
  title: `Song ${gen}`,
  artist: `Artist ${gen}`,
  status: "paused",
  canPlay: true,
  canPause: true,
  canGoNext: true,
  canGoPrevious: true,
  track: 1,
  restarts: 0,
  seat: gen,
  started: 0,
  changed: gen,
  ...over,
});
const id = (gen: number, name = `org.mpris.MediaPlayer2.p${gen}`) => playerId(name, gen);
let generation = 0;
const see = (players: readonly Raw[], chosen: MediaReadback["chosen"] = null): Availability<unknown> => adoptWith(media, { players, chosen }, ++generation);
const state = (a: Availability<unknown>): Media => {
  assert.equal(a.status, "ready");
  return (a as { state: Media }).state;
};
const shown = (players: readonly Raw[], chosen: MediaReadback["chosen"] = null) => state(see(players, chosen)).current.gen;
const phase = (book: Book, request: string) => {
  const s = statusIn(book, request) as { phase: string; reason?: string };
  return s.reason ? `${s.phase}: ${s.reason}` : s.phase;
};

test("nothing playing: the tile stays and says so", () => {
  const none = see([]);
  assert.deepEqual(none, { status: "unavailable", reason: "Not playing" });
  const tile = slotOf(emptyBook, "media", none)!;
  assert.deepEqual([tile.title, tile.summary, tile.symbol, tile.toggle, tile.actions], ["Now Playing", "Not playing", "music.note", null, []]);
  assert.deepEqual(invokeIn(emptyBook, "media", "setPlaying", true, none, 0).start, { error: "unavailable" });
  assert.equal(adoptWith(media, null, 1).status, "loading");
});

test("playerctl's proxy is never listed, alone or beside the player it repeats", () => {
  const proxy = player(9, { name: "org.mpris.MediaPlayer2.playerctld", status: "playing", started: 99, changed: 99 });
  assert.equal(see([proxy]).status, "unavailable");
  const s = state(see([player(1), proxy]));
  assert.deepEqual([s.players.length, s.current.gen], [1, 1]);
});

test("shown: the playing one, of several the last to start, else the last to change", () => {
  assert.equal(shown([player(1, { status: "playing", started: 3 }), player(2, { changed: 8 })]), 1);
  assert.equal(shown([player(1, { status: "playing", started: 3, changed: 9 }), player(2, { status: "playing", started: 5 })]), 2);
  assert.equal(shown([player(1, { changed: 7 }), player(2, { changed: 4 })]), 1);
});

test("a hand pick holds until another player starts, and doesn't come back when that one pauses", () => {
  const chosen = { gen: 1, at: 10 };
  assert.equal(shown([player(1), player(2, { status: "playing", started: 5 })], chosen), 1);
  assert.equal(shown([player(1), player(2, { status: "playing", started: 11, changed: 11 })], chosen), 2);
  assert.equal(shown([player(1), player(2, { started: 11, changed: 12 })], chosen), 2);
  // still playing itself, it stays.
  assert.equal(shown([player(1, { status: "playing", started: 3 }), player(2, { status: "playing", started: 11 })], chosen), 1);
  // gone: back to the rule.
  assert.equal(shown([player(2)], chosen), 2);
});

test("a hand pick that lost stays lost once the winner quits", () => {
  // MediaProvider.qml keeps the pick through mediaKept after each of these.
  const c = player(3, { status: "playing", started: 3 });
  const steps: Raw[][] = [
    [player(1), c],
    [player(1), c, player(2, { status: "playing", started: 11 })],
    [player(1), c, player(2, { started: 11 })],
    [player(1), c],
  ];
  let chosen: MediaReadback["chosen"] = { gen: 1, at: 10 };
  assert.deepEqual(steps.map((players) => shown(players, (chosen = mediaKept(players, chosen)))), [1, 2, 3, 3]);
  assert.equal(chosen, null);
  // its own player quit; and playerctl's proxy repeating a start isn't one.
  assert.equal(mediaKept([c], { gen: 1, at: 10 }), null);
  assert.ok(mediaKept([player(1), player(9, { name: "org.mpris.MediaPlayer2.playerctld", status: "playing", started: 12 })], { gen: 1, at: 10 }));
});

test("recency: anything the card shows counts, an artist alone too; nothing else does", () => {
  const p = player(1);
  const moved = (over: Partial<Raw>) => mediaMark({ ...p, ...over }) !== mediaMark(p);
  for (const over of [{ artist: "Next" }, { title: "Next" }, { identity: "Next" }, { status: "playing" }, { track: 2 }] as Partial<Raw>[]) assert.ok(moved(over), JSON.stringify(over));
  for (const over of [{ canPlay: false }, { restarts: 4 }, { title: "Song 1\n" }] as Partial<Raw>[]) assert.ok(!moved(over), JSON.stringify(over));
});

test("players of one name are told apart by number, before the title, in the card and the launcher", () => {
  const names = (list: readonly Raw[]) => {
    const a = see(list);
    const card = detailOf(emptyBook, "media", a, null, "").sections[1]!.rows.map((r) => r.label);
    assert.deepEqual(choicesOf("media", a).map((c) => c.title), card);
    assert.equal(new Set(card).size, card.length);
    return card.map((t) => t!.replace(/\u200e/g, ""));
  };
  const fox = (gen: number, title: string) => player(gen, { identity: "Firefox", title });
  assert.deepEqual(names([fox(1, "News"), fox(2, "Song"), player(3)]), ["Firefox (1) · News", "Firefox (2) · Song", "Player 3"]);
  assert.deepEqual(names([fox(1, "News"), fox(2, "News"), fox(3, "")]), ["Firefox (1) · News", "Firefox (2) · News", "Firefox (3)"]);
  // the number is the player's own: another one quitting doesn't move it.
  assert.deepEqual(names([fox(2, ""), fox(3, "")]), ["Firefox (2)", "Firefox (3)"]);
  assert.deepEqual(names([fox(3, "")]), ["Firefox"]);
  // a row shows the start only: that alone has to differ, long titles or long names.
  const starts = (list: readonly Raw[]) => new Set(names(list).map((t) => t.slice(0, 26))).size;
  const lecture = "Introduction to Distributed Systems, Autumn 2026, Lecture ";
  assert.equal(starts([1, 2, 3].map((n) => fox(n, lecture + n))), 3);
  assert.equal(starts([1, 2, 3].map((n) => player(n, { identity: "A Media Player With A Very Long Name " + (n % 2), title: lecture + n }))), 3);
});

test("a press goes to the player it was made for, whoever is shown by then", () => {
  const one = see([player(1, { status: "playing", started: 1 }), player(2)]);
  const pause = slotOf(emptyBook, "media", one)!.actions[1]!.action;
  assert.deepEqual(pause, { op: "setPlaying", input: { player: id(1), playing: false } });
  // 2 takes over before the request is made, then while it waits.
  const taken = see([player(1, { status: "playing", started: 1 }), player(2, { status: "playing", started: 5 })]);
  assert.equal(state(taken).current.gen, 2);
  const r = invokeIn(emptyBook, "media", pause.op, pause.input, taken, 0);
  assert.equal((r.dispatch!.target as { gen: number }).gen, 1);
  const other = observeIn(r.book, "media", see([player(1, { status: "playing", started: 1 }), player(2, { started: 5 })]));
  assert.equal(phase(other, "media-1"), "pending");
  assert.equal(phase(observeIn(other, "media", see([player(1), player(2)])), "media-1"), "applied");
});

test("without a player the request takes the one shown, and keeps it", () => {
  const r = invokeJson(emptyBook, "media", "setPlaying", "true", see([player(1, { changed: 5 }), player(2)]), 0);
  assert.equal((r.dispatch!.target as { gen: number }).gen, 1);
  // 2 starts: that isn't this request applied.
  assert.equal(phase(observeIn(r.book, "media", see([player(1), player(2, { status: "playing", started: 9 })])), "media-1"), "pending");
  const next = invokeJson(emptyBook, "media", "next", "", see([player(1)]), 0);
  assert.equal((next.dispatch!.target as { gen: number }).gen, 1);
});

test("in any order of events, the player shown is the one a press reaches", () => {
  // mulberry32: the same orders every run.
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let pressed = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const next = random(seed);
    const below = (n: number) => Math.floor(next() * n);
    let clock = 0;
    let list: Raw[] = [];
    let chosen: MediaReadback["chosen"] = null;
    for (let step = 0; step < 40; step++) {
      const at = below(list.length);
      const was = list[at];
      const kind = below(6);
      if (!was || (kind === 0 && list.length < 5)) list = [...list, player(++clock, { identity: "Firefox", title: "Same", changed: clock })];
      else if (kind === 1) list = list.filter((p) => p !== was);
      else if (kind === 2) chosen = { gen: was.gen, at: ++clock };
      else {
        const status = (["playing", "paused", "stopped"] as const)[below(3)]!;
        const now = kind === 3 ? { title: `Song ${below(3)}` } : { status, started: status === "playing" && was.status !== "playing" ? ++clock : was.started };
        list = list.map((p) => (p === was ? { ...p, ...now, changed: ++clock } : p));
      }
      chosen = mediaKept(list, chosen);
      if (list.length === 0) continue;
      const a = see(list, chosen);
      const current = state(a).current;
      const real = list.find((p) => p.gen === current.gen)!;
      const why = `seed ${seed}, step ${step}`;
      const tile = slotOf(emptyBook, "media", a)!;
      assert.deepEqual([tile.title, tile.toggle!.on], [real.title, real.status === "playing"], why);
      const rows = detailOf(emptyBook, "media", a, null, "").sections[1]!.rows;
      assert.deepEqual(rows.flatMap((r, i) => (r.checked ? [list[i]!.gen] : [])), [real.gen], why);
      for (const press of [...tile.actions.map((x) => x.action), { op: "setPlaying", input: real.status !== "playing" }, { op: "next", input: null }]) {
        const r = invokeIn(emptyBook, "media", press.op, press.input, a, 0);
        assert.equal((r.dispatch!.target as { gen: number }).gen, real.gen, why);
        pressed++;
      }
    }
  }
  assert.ok(pressed > 10_000);
});

test("already so: applied without asking the player", () => {
  const r = invokeIn(emptyBook, "media", "setPlaying", false, see([player(1, { canPause: false })]), 0);
  assert.equal(r.dispatch, undefined);
  assert.equal(phase(r.book, "media-1"), "applied");
});

test("a player that can't pause: button off, request denied, and said so", () => {
  const a = see([player(1, { status: "playing", started: 1, canPause: false, canGoNext: false })]);
  const tile = slotOf(emptyBook, "media", a)!;
  assert.deepEqual(tile.actions.map((x) => [x.key, x.enabled]), [["previous", true], ["play", false], ["next", false]]);
  assert.deepEqual(invokeIn(emptyBook, "media", "setPlaying", false, a, 0).start, { error: "denied" });
  assert.deepEqual(invokeIn(emptyBook, "media", "next", null, a, 0).start, { error: "denied" });
  assert.equal(failText("media", "setPlaying", "denied", state(a)), "this player can't pause");
});

test("a skip applies on another track, a restart or a stop; not on a pause", () => {
  const from = player(1, { status: "playing", started: 1 });
  const go = invokeIn(emptyBook, "media", "previous", null, see([from]), 0);
  const after = (over: Partial<Raw>) => phase(observeIn(go.book, "media", see([Object.assign({}, from, over)])), "media-1");
  assert.equal(after({}), "pending");
  assert.equal(after({ status: "paused" }), "pending");
  assert.equal(after({ track: 2 }), "applied");
  assert.equal(after({ restarts: 1 }), "applied");
  assert.equal(after({ status: "stopped" }), "applied");
});

test("a player that quits mid-request, or came back under its name, is gone", () => {
  const r = invokeIn(emptyBook, "media", "next", { player: id(1) }, see([player(1), player(2)]), 0);
  assert.equal(phase(observeIn(r.book, "media", see([player(2)])), "media-1"), "failed: disappeared");
  const back = see([player(3, { name: "org.mpris.MediaPlayer2.p1" }), player(2)]);
  assert.equal(phase(observeIn(r.book, "media", back), "media-1"), "failed: disappeared");
  assert.deepEqual(invokeIn(emptyBook, "media", "next", { player: id(1) }, back, 0).start, { error: "stale" });
  assert.equal(failText("media", "next", "stale", null), "player closed");
});

test("a player that never answers: pending, never on, then timed out", () => {
  const a = see([player(1)]);
  const play = slotOf(emptyBook, "media", a)!.actions[1]!.action;
  const r = invokeIn(emptyBook, "media", play.op, play.input, a, 1000);
  const tile = slotOf(r.book, "media", a)!;
  assert.deepEqual([tile.toggle!.on, tile.toggle!.busy, tile.actions[1]!.busy], [false, true, true]);
  assert.equal(phase(expire(r.book, 3999), "media-1"), "pending");
  assert.equal(phase(expire(r.book, 4000), "media-1"), "failed: timeout");
});

test("a failure is about the player it was sent to: another one shown doesn't wear it", () => {
  const seen = (gen: number) => state(adoptWith(media, { players: [player(gen)], asked: 1 }, ++generation));
  for (const reason of ["timeout", "disappeared"]) assert.equal(failText("media", "next", reason, seen(2)), "");
  assert.equal(failText("media", "next", "timeout", seen(1)), "no answer · tap to retry");
  assert.equal(failText("media", "next", "denied", seen(2)), "no track to skip to");
});

test("choosing a player: applied when it's shown, again only if it isn't pinned yet", () => {
  const list = [player(1, { status: "playing", started: 1 }), player(2)];
  const r = invokeIn(emptyBook, "media", "selectPlayer", id(2), see(list), 0);
  assert.equal(phase(r.book, "media-1"), "pending");
  assert.equal(phase(observeIn(r.book, "media", see(list, { gen: 2, at: 4 })), "media-1"), "applied");
  assert.equal(invokeIn(emptyBook, "media", "selectPlayer", id(2), see(list, { gen: 2, at: 4 }), 0).dispatch, undefined);
  assert.ok(invokeIn(emptyBook, "media", "selectPlayer", id(1), see(list), 0).dispatch);
  assert.deepEqual(choicesOf("media", see(list)).map((c) => [c.title, c.current]), [["Player 1", true], ["Player 2", false]]);
});

test("input that names no player shape is invalid", () => {
  const a = see([player(1)]);
  for (const [op, raw] of [["setPlaying", null], ["setPlaying", 1], ["setPlaying", { playing: true }], ["setPlaying", { player: "p; rm", playing: true }], ["next", "x"], ["next", { player: 3 }], ["selectPlayer", null], ["selectPlayer", "s123"], ["toString", null]] as const)
    assert.deepEqual(invokeIn(emptyBook, "media", op, raw, a, 0).start, { error: "invalid" }, `${op} ${JSON.stringify(raw)}`);
});

test("text from players: one short line, never reordered, otherwise as sent", () => {
  assert.equal(mediaText("  a\n\tb\u0000c "), "a b c");
  const long = mediaText("x".repeat(5_000_000));
  assert.deepEqual([long.length, long.endsWith("x…")], [200, true]);
  assert.doesNotMatch(mediaText("a".repeat(198) + "😀😀"), /[\ud800-\udbff](?![\udc00-\udfff])/);
  assert.equal(mediaText("\u202egnp.exe\u2066"), "gnp.exe");
  assert.equal(mediaText("a\r\nb\u2028c\u2029d\u0085e"), "a b c d e");
  // plain text in T.qml: markup is only characters, and stays what the player sent.
  for (const same of ['<img src="http://example.com/x.png"> <b>hi</b>', "a &lt; b", "فيروز - نسم علينا الهوى", "שיר 12 (Live)"]) assert.equal(mediaText(same), same);
  for (const junk of [undefined, null, 3, {}, "\n\n"]) assert.equal(mediaText(junk), "");
});

test("empty metadata: the app's name, then its bus name; stopped and empty reads as not playing", () => {
  const face = (over: Partial<Raw>) => {
    const t = slotOf(emptyBook, "media", see([player(1, { title: "", artist: "", ...over })]))!;
    return [t.title, t.summary];
  };
  assert.deepEqual(face({ status: "playing" }), ["Player 1", "Playing"]);
  assert.deepEqual(face({ status: "paused", identity: "" }), ["p1", "Paused"]);
  assert.deepEqual(face({ status: "stopped" }), ["Now Playing", "Not playing"]);
  assert.deepEqual(face({ title: "Song" }), ["Song", "Player 1"]);
});

test("the detail card: the tile's buttons instead of a switch, the track alone, and every player with the shown one checked", () => {
  const a = see([player(1, { status: "playing", started: 1, canGoPrevious: false }), player(2)]);
  const d = detailOf(emptyBook, "media", a, null, "");
  assert.equal(d.toggle, null);
  assert.deepEqual(d.actions, slotOf(emptyBook, "media", a)!.actions);
  assert.deepEqual(d.actions.map((x) => [x.label, x.enabled]), [["Previous track", false], ["Pause", true], ["Next track", true]]);
  assert.deepEqual(d.sections.map((s) => s.title), ["Player 1", "Players"]);
  assert.deepEqual(d.sections[0]!.rows.map((r) => [r.kind, r.label, r.detail]), [["status", "Song 1", "Artist 1"]]);
  assert.deepEqual(d.sections[1]!.rows.map((r) => [r.label, r.detail, r.checked]), [["Player 1", "Playing", true], ["Player 2", "Paused", false]]);
});

test("the detail card: a press made for a player that's gone is refused and said, not sent to the next one", () => {
  const next = detailOf(emptyBook, "media", see([player(1)]), null, "").actions[2]!.action;
  const other = see([player(2)]);
  const r = invokeIn(emptyBook, "media", next.op, next.input, other, 0);
  assert.deepEqual([r.start, r.dispatch], [{ error: "stale" }, undefined]);
  const d = detailOf(r.book, "media", other, { op: next.op, input: next.input, reason: "stale" }, "");
  assert.equal(d.note, "player closed");
});

test("the detail card: no buttons with nothing playing, or when none would do anything", () => {
  const none = detailOf(emptyBook, "media", see([]), null, "");
  assert.deepEqual([none.status, none.reason, none.toggle, none.actions], ["unavailable", "Not playing", null, []]);
  const inert = { title: "", artist: "", status: "stopped", canPlay: false, canPause: false, canGoNext: false, canGoPrevious: false } as const;
  const d = detailOf(emptyBook, "media", see([player(1, inert)]), null, "");
  assert.deepEqual([d.toggle, d.actions, d.sections[0]!.rows[0]!.label], [null, [], "Not playing"]);
});

test("controls read: title, artist and opaque ids, no bus names", () => {
  const out = readOut(emptyBook, "media", see([player(1, { status: "playing", started: 1 })])) as { state: unknown };
  assert.deepEqual(out.state, { current: id(1), title: "Song 1", artist: "Artist 1", playing: true, players: [{ id: id(1), label: "Player 1", status: "playing" }] });
});
