/**
 * the shape every vertical shares, and the request book the registry keeps
 * (docs/CONTROLS.md, "the vertical owns behavior").
 *
 * a vertical is data + checks, no I/O: it parses raw input, checks it against
 * the provider's current state, and later decides from a fresh readback
 * whether a request applied. the provider (a headless QML module) owns the
 * driver; Registry.qml wires the two. `accepted` is a request id, not success:
 * a request only becomes `applied` once a readback newer than the request
 * matches it.
 */
import type { Choice, Command } from "../launcher/results.ts";
import type { SymbolName } from "../symbols/names.ts";

export type Family = "disc" | "pill" | "member" | "card";

export type StartError = "invalid" | "busy" | "stale" | "denied" | "unavailable";
export type Start = { accepted: string } | { error: StartError };

/** why a submitted request didn't apply. "reverted": undone, or dropped with a change that was. */
export type FailReason = "denied" | "disappeared" | "timeout" | "driver" | "credentials" | "replaced" | "reverted" | "busy";

/** what a fresh readback says about one request. */
export type Settle = "pending" | "applied" | { failed: FailReason };

/**
 * what settle sees of its own request: the id the driver keys its readbacks
 * by, and the target resolved at submission (what the driver was sent).
 */
export type Submitted = { id: string; target?: unknown };

/**
 * one operation. `parse` returns undefined for anything it rejects (including
 * wrong types), so every entry path (view, ipc, launcher) runs the same
 * validation. `check` sees current state: membership, availability, denial.
 * `target` resolves what the driver needs (e.g. an opaque row id → the exact
 * network it named) so the driver never re-validates. `noop` says the state already is what was asked: applied, not dispatched.
 * `settle` reads a readback against its own request.
 */
export type Op<T, S> = {
  parse(raw: unknown): T | undefined;
  check?(input: T, s: S): StartError | undefined;
  target?(input: T, s: S): unknown;
  noop?(input: T, s: S): boolean;
  settle(input: T, s: S, r: Submitted): Settle;
  /** this request ends the one in flight ("replaced") instead of being refused as busy: a stop during a start. */
  replaces?(input: T, pending: Request): boolean;
  /** with another request in flight that it doesn't replace, this one waits for its end instead of being refused as busy. one waits per vertical, the latest. */
  during?: "wait";
  /** after `check`: another op that does this instead (of `vertical`, else this one), which then checks, records and settles it. one hop, never on from there. */
  route?(input: T, s: S): Route | undefined;
  /** it touches nothing the vertical's other ops do: it and they run side by side, and only its own kind can be in its way. */
  apart?: boolean;
  /** ms after which a still-pending request fails with "timeout". */
  timeoutMs: number;
};

export type Route = { vertical?: string; op: string; input: unknown };
export type Call<A> = { [K in keyof A]: { op: K; input: A[K] } }[keyof A];
export type RangeControl<A> = { percent: number; min: number; max: number; change(p: number): Call<A> };
export type Row<A> = { key: string; label: string; detail?: string } & (
  | { kind: "status" }
  | { kind: "choice"; checked: boolean; action: Call<A> }
  | { kind: "button"; action: Call<A> }
  | { kind: "range"; control: RangeControl<A> }
  /**
   * an on/off row drawn with a switch; `action` sets the other state.
   * `confirm`: the switch first asks inline (a destructive "turn off").
   */
  | { kind: "toggle"; checked: boolean; action: Call<A>; confirm?: Confirm }
  /**
   * a short single choice drawn as a segmented control: orientation, scale.
   * an option with a `symbol` draws it (turned `symbolRotation` degrees,
   * clockwise) instead of its label; the label stays its accessible name.
   * `again`: the checked one still does something when tapped.
   */
  | { kind: "segments"; options: readonly { key: string; label: string; checked: boolean; action: Call<A>; symbol?: SymbolName; symbolRotation?: number; again?: boolean }[] }
);
/** an inline confirmation: "Turn off Built-in?", a note under it, the destructive button's label. */
export type Confirm = { title: string; detail: string; action: string };
/**
 * `fold`: a long single choice (resolution, refresh rate) collapses to one
 * row, its title and the checked choice's label; tapping opens the list.
 */
export type Section<A> = { title: string; rows: readonly Row<A>[]; fold?: boolean };
/** `title` replaces the vertical's own where a tile has room for one (a track). `short`: the summary in a pill, where it would be cut off (some 16 letters). */
export type Face = { symbol: SymbolName | { mark: string }; value?: number; summary: string; title?: string; short?: string };
/** a glyph button a tile or a detail card's header draws trailing: media's transport. */
export type GlyphAction<A> = { key: string; label: string; symbol: SymbolName; disabled?: boolean; action: Call<A> };

export type Vertical<S, A> = {
  id: string;
  title: string;
  keywords: readonly string[];
  supports: readonly Family[];
  ops: { [K in keyof A]: Op<A[K], S> };
  /** provider readback → state; undefined while the provider has nothing yet. */
  adopt(raw: unknown): { state: S } | { unavailable: string } | undefined;
  /** state as `controls read` returns it: public choices, opaque ids. */
  publish(s: S): unknown;
  face(s: S): Face;
  /**
   * `confirm`: this change asks first. a tile has no room to ask, so its tap
   * opens the detail card instead; give that a "toggle" row with the same
   * confirm (the card's header then draws no switch of its own).
   * `pending`: which way it is isn't known yet; drawn like a change in flight.
   * null: nothing to switch right now (signed out, not running); a tap opens the detail.
   * `of`: what the change acts on, where its input doesn't say (the default output): a press doesn't outlive it.
   */
  toggle?: (s: S) => { on: boolean; pending?: boolean; change(next: boolean): Call<A>; confirm?: Confirm; of?: string } | null;
  range?: (s: S) => RangeControl<A>;
  /** up to three, in drawing order; a card and the detail card's header draw them instead of the switch, a pill only the first. */
  actions?: (s: S) => readonly GlyphAction<A>[];
  /** a small mark for the tile whose card hosts this one (controlcenter/layout.ts `with`); null: nothing to tell, or not sure. */
  sign?: (s: S) => { symbol: SymbolName; label: string } | null;
  /** the glyph while there's no state to draw a face from (loading, unavailable). */
  symbol?: SymbolName;
  /** what to say about a refused or failed request; undefined: the shared wording. */
  explain?(op: string, reason: string, s: S | undefined): string | undefined;
  /** launcher entries; they reach the launcher only once the vertical is built (commands.ts). */
  commands?: readonly Command[];
  /** live options for its own "choose" command, whose source is `{ provider: "vertical:<id>" }` (inputs, players), or "vertical:<id>:<list>" for one with several. */
  choices?: (s: S, list: string) => readonly Choice[];
  /** false: a stub holding the id's place. absent from the registry, so from every slot and ipc call. */
  built?: boolean;
  /** `scope`: a sub-page (displays: one connector); verticals without pages ignore it. */
  sections(s: S, view: "detail" | "settings", scope?: string): readonly Section<A>[];
};

// the registry erases A: ops are looked up by name at runtime; the literal registry keeps the types.
export type AnyVertical = Vertical<any, any>;

/** the placeholder a planned vertical's file exports until its slice lands. */
export function stub(id: string, title: string, symbol: SymbolName): AnyVertical {
  return {
    id,
    title,
    symbol,
    keywords: [],
    supports: ["disc", "pill", "member", "card"],
    ops: {},
    adopt: () => undefined,
    publish: () => null,
    face: () => ({ symbol, summary: "" }),
    sections: () => [],
    built: false,
  };
}

export type Availability<S> =
  | { status: "loading" }
  | { status: "unavailable"; reason: string }
  | { status: "ready"; state: S; generation: number };

export type Phase = "pending" | "applied" | "failed";
export type Request = {
  id: string;
  vertical: string;
  op: string;
  input: unknown;
  /** what was asked for, where a `route` made it this. */
  asked?: Asked;
  /** readback generation at submission; only later readbacks settle it. */
  after: number;
  /** what `target` resolved at submission; settle sees it. */
  target?: unknown;
  at: number;
  deadline: number;
  phase: Phase;
  /** pending, but not sent yet: `resume` sends it once the one in flight ended. */
  waits?: boolean;
  reason?: FailReason;
};
export type Asked = { vertical: string; op: string; input: unknown };
export type Book = { seq: number; requests: readonly Request[] };

export const emptyBook: Book = { seq: 0, requests: [] };
/** finished requests kept for `controls status`; pending ones are never dropped. */
export const keepFinished = 16;

export function adoptWith(v: AnyVertical, raw: unknown, generation: number): Availability<unknown> {
  const adopted = v.adopt(raw);
  if (adopted === undefined) return { status: "loading" };
  if ("unavailable" in adopted) return { status: "unavailable", reason: adopted.unavailable };
  return { status: "ready", state: adopted.state, generation };
}

function trim(requests: readonly Request[]): Request[] {
  const finished = requests.filter((r) => r.phase !== "pending");
  const drop = new Set(finished.slice(0, Math.max(0, finished.length - keepFinished)));
  return requests.filter((r) => !drop.has(r));
}

/** the request in flight, which a view should show as busy, if any. */
export function pendingOf(book: Book, vertical: string): Request | undefined {
  return book.requests.find((r) => r.vertical === vertical && r.phase === "pending" && !r.waits);
}
const waitingOf = (book: Book, vertical: string): Request | undefined => book.requests.find((r) => r.vertical === vertical && r.phase === "pending" && r.waits);

/** the latest finished request of a vertical that failed, if it's the latest finished. one a later request replaced didn't fail: that one answers. */
export function failureOf(book: Book, vertical: string): Request | undefined {
  let later = false;
  for (let i = book.requests.length - 1; i >= 0; i--) {
    const r = book.requests[i]!;
    if (r.vertical !== vertical) continue;
    if (r.phase !== "pending") return r.phase === "failed" && !(later && r.reason === "replaced") ? r : undefined;
    later = true;
  }
  return undefined;
}

/** one vertical's part of the book, with what it routed elsewhere; `last` itself while that holds the same requests. */
export function bookOf(last: Book | undefined, book: Book, vertical: string): Book {
  const requests = book.requests.filter((r) => r.vertical === vertical || r.asked?.vertical === vertical);
  const same = last !== undefined && last.requests.length === requests.length && requests.every((r, i) => r === last.requests[i]);
  return same ? last : { seq: book.seq, requests };
}

export type Begun = { book: Book; start: Start; dispatch?: { vertical: string; request: string; op: string; input: unknown; target: unknown } };

/** where a call the state allows goes on to (Op.route); undefined: `begin` takes it as it is, or says why not. */
export function routeOf(v: AnyVertical | undefined, op: string, raw: unknown, avail: Availability<unknown>): { to: Route; asked: Asked } | undefined {
  if (!v || avail.status !== "ready" || !Object.prototype.hasOwnProperty.call(v.ops, op)) return undefined;
  const def = v.ops[op] as Op<unknown, unknown>;
  const input = def.route ? def.parse(raw) : undefined;
  if (input === undefined || def.check?.(input, avail.state)) return undefined;
  const to = def.route!(input, avail.state);
  return to && { to, asked: { vertical: v.id, op, input } };
}

/**
 * the one checked path. unknown vertical/op and unparsable input are
 * "invalid"; not ready is "unavailable"; another request in flight on the
 * same provider is "busy" (writes are serialized per provider, but for ops
 * that are `apart`) unless the op replaces it or waits for it; then the op's
 * own check. accepted requests the current state already satisfies
 * (`noop`) are applied at once and not dispatched: reconnecting the
 * current network would drop it.
 */
export function begin(
  book: Book,
  v: AnyVertical | undefined,
  op: string,
  raw: unknown,
  avail: Availability<unknown>,
  now: number,
  asked?: Asked,
): Begun {
  const fail = (error: StartError): Begun => ({ book, start: { error } });
  if (!v || !Object.prototype.hasOwnProperty.call(v.ops, op)) return fail("invalid");
  const def = v.ops[op] as Op<unknown, unknown>;
  const input = def.parse(raw);
  if (input === undefined) return fail("invalid");
  if (avail.status !== "ready") return fail("unavailable");
  const inWay = book.requests.filter((r) => r.vertical === v.id && r.phase === "pending" && !r.waits && (r.op === op || (!def.apart && !v.ops[r.op]?.apart)));
  const ends = (r: Request): boolean => def.replaces !== undefined && def.replaces(input, r);
  const blocked = inWay.some((r) => !ends(r));
  const waits = blocked && def.during === "wait";
  if (blocked && !waits) return fail("busy");
  const refused = def.check?.(input, avail.state);
  if (refused) return fail(refused);
  const seq = book.seq + 1;
  const id = `${v.id}-${seq}`;
  // with a request it replaces in flight the state is about to change: never already there.
  const already = inWay.length === 0 && def.noop ? def.noop(input, avail.state) : false;
  const target = def.target ? def.target(input, avail.state) : input;
  const request: Request = {
    id,
    vertical: v.id,
    op,
    input,
    after: avail.generation,
    target,
    at: now,
    deadline: now + def.timeoutMs,
    phase: already ? "applied" : "pending",
  };
  if (asked) request.asked = asked;
  if (waits) request.waits = true;
  const waiting = waitingOf(book, v.id);
  let rest = book;
  if (!waits) for (const r of inWay) rest = failRequest(rest, r.id, "replaced");
  if (waiting && (waits || ends(waiting))) rest = failRequest(rest, waiting.id, "replaced");
  const begun: Begun = { book: { seq, requests: trim([...rest.requests, request]) }, start: { accepted: id } };
  if (!already && !waits) begun.dispatch = { vertical: v.id, request: id, op, input, target };
  return begun;
}

/**
 * nothing is in flight any more: the vertical's waiting request, if any, goes
 * through the op again, on the state as it is now. if what it was asked for is
 * gone, it fails instead of landing on another. its time runs from here.
 */
export function resume(book: Book, v: AnyVertical, avail: Availability<unknown>, now: number): Omit<Begun, "start"> | null {
  const r = waitingOf(book, v.id);
  if (!r || pendingOf(book, v.id)) return null;
  const fail = (reason: FailReason) => ({ book: failRequest(book, r.id, reason) });
  if (avail.status !== "ready") return fail("disappeared");
  const def = v.ops[r.op] as Op<unknown, unknown>;
  const refused = def.check?.(r.input, avail.state);
  if (refused) return fail(refused === "denied" ? "denied" : "disappeared");
  const s = def.settle(r.input, avail.state, { id: r.id, target: r.target });
  if (typeof s === "object") return fail(s.failed);
  const already = def.noop ? def.noop(r.input, avail.state) : false;
  const target = def.target ? def.target(r.input, avail.state) : r.input;
  const sent = Object.assign({}, r, { waits: false, target, after: avail.generation, deadline: now + def.timeoutMs, phase: already ? "applied" : "pending" });
  // last, as if asked now: a volume from while it waited is older news than how this ends.
  const next: Book = { seq: book.seq, requests: trim([...book.requests.filter((q) => q !== r), sent]) };
  return already ? { book: next } : { book: next, dispatch: { vertical: v.id, request: r.id, op: r.op, input: r.input, target } };
}

function update(book: Book, pick: (r: Request) => Request): Book {
  let changed = false;
  const requests = book.requests.map((r) => {
    const next = pick(r);
    if (next !== r) changed = true;
    return next;
  });
  return changed ? { seq: book.seq, requests: trim(requests) } : book;
}

/** settle a vertical's pending requests against a readback; older polls are ignored. */
export function observe(book: Book, v: AnyVertical, avail: Availability<unknown>): Book {
  if (avail.status !== "ready") return book;
  return update(book, (r) => {
    if (r.vertical !== v.id || r.phase !== "pending" || r.waits || avail.generation <= r.after) return r;
    const def = v.ops[r.op] as Op<unknown, unknown>;
    const s = def.settle(r.input, avail.state, { id: r.id, target: r.target });
    if (s === "pending") return r;
    if (s === "applied") return Object.assign({}, r, { phase: "applied" });
    return Object.assign({}, r, { phase: "failed", reason: s.failed });
  });
}

/**
 * the driver reported an error for one request, by id. a late report for a
 * request that already settled (or an unknown id) changes nothing: it never
 * lands on a newer request of the same vertical.
 */
export function failRequest(book: Book, request: string, reason: FailReason): Book {
  return update(book, (r) => (r.phase === "pending" && r.id === request ? Object.assign({}, r, { phase: "failed", reason }) : r));
}

/** ids pending in `before` that aren't pending in `after`: their driver-side watchers can go. */
export function settledBetween(before: Book, after: Book): string[] {
  if (before === after) return [];
  const still = new Set(after.requests.filter((r) => r.phase === "pending").map((r) => r.id));
  return before.requests.filter((r) => r.phase === "pending" && !still.has(r.id)).map((r) => r.id);
}

export function expire(book: Book, now: number): Book {
  return update(book, (r) => (r.phase === "pending" && !r.waits && now >= r.deadline ? Object.assign({}, r, { phase: "failed", reason: "timeout" }) : r));
}

export function hasPending(book: Book): boolean {
  return book.requests.some((r) => r.phase === "pending");
}

export type Status = { request: string; vertical: string; op: string; phase: Phase; reason?: FailReason } | { error: "unknown" };

export function statusOf(book: Book, id: string): Status {
  const r = book.requests.find((q) => q.id === id);
  if (!r) return { error: "unknown" };
  return r.reason
    ? { request: r.id, vertical: r.vertical, op: r.op, phase: r.phase, reason: r.reason }
    : { request: r.id, vertical: r.vertical, op: r.op, phase: r.phase };
}

/**
 * ipc arguments arrive as JSON text. blank text means JSON `null` (an op
 * without input); anything else unparsable is a decode failure, rejected as
 * invalid before any op sees it.
 */
export function decode(text: string): { ok: true; value: unknown } | { ok: false } {
  if (typeof text !== "string") return { ok: false };
  if (text.trim() === "") return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (_) {
    return { ok: false };
  }
}
