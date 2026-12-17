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
import type { SymbolName } from "../symbols/names.ts";

export type Family = "disc" | "pill" | "member" | "card";

export type StartError = "invalid" | "busy" | "stale" | "denied" | "unavailable";
export type Start = { accepted: string } | { error: StartError };

/** why a submitted request didn't apply. */
export type FailReason = "denied" | "disappeared" | "timeout" | "driver" | "credentials";

/** what a fresh readback says about one request. */
export type Settle = "pending" | "applied" | { failed: FailReason };

/**
 * one operation. `parse` returns undefined for anything it rejects (including
 * wrong types), so every entry path (view, ipc, launcher) runs the same
 * validation. `check` sees current state: membership, availability, denial.
 * `target` resolves what the driver needs (e.g. an opaque row id → its name)
 * so the driver never re-validates. `settle` reads a readback.
 */
export type Op<T, S> = {
  parse(raw: unknown): T | undefined;
  check?(input: T, s: S): StartError | undefined;
  target?(input: T, s: S): unknown;
  settle(input: T, s: S): Settle;
  /** ms after which a still-pending request fails with "timeout". */
  timeoutMs: number;
};

export type Call<A> = { [K in keyof A]: { op: K; input: A[K] } }[keyof A];
export type RangeControl<A> = { percent: number; min: number; max: number; change(p: number): Call<A> };
export type Row<A> = { key: string; label: string; detail?: string } & (
  | { kind: "status" }
  | { kind: "choice"; checked: boolean; action: Call<A> }
  | { kind: "button"; action: Call<A> }
  | { kind: "range"; control: RangeControl<A> }
);
export type Section<A> = { title: string; rows: readonly Row<A>[] };
export type Face = { symbol: SymbolName | { mark: string }; value?: number; summary: string };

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
  toggle?: (s: S) => { on: boolean; change(next: boolean): Call<A> };
  range?: (s: S) => RangeControl<A>;
  sections(s: S, view: "detail" | "settings"): readonly Section<A>[];
};

// the registry erases A: ops are looked up by name at runtime; the literal registry keeps the types.
export type AnyVertical = Vertical<any, any>;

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
  /** readback generation at submission; only later readbacks settle it. */
  after: number;
  at: number;
  deadline: number;
  phase: Phase;
  reason?: FailReason;
};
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

/** the request a view should show as busy, if any. */
export function pendingOf(book: Book, vertical: string): Request | undefined {
  return book.requests.find((r) => r.vertical === vertical && r.phase === "pending");
}

/** the latest finished request of a vertical that failed, if it's the latest finished. */
export function failureOf(book: Book, vertical: string): Request | undefined {
  for (let i = book.requests.length - 1; i >= 0; i--) {
    const r = book.requests[i]!;
    if (r.vertical !== vertical || r.phase === "pending") continue;
    return r.phase === "failed" ? r : undefined;
  }
  return undefined;
}

export type Begun = { book: Book; start: Start; dispatch?: { vertical: string; request: string; op: string; input: unknown; target: unknown } };

/**
 * the one checked path. unknown vertical/op and unparsable input are
 * "invalid"; not ready is "unavailable"; another request in flight on the
 * same provider is "busy" (writes are serialized per provider); then the
 * op's own check. accepted requests that the current readback already
 * satisfies are applied at once and not dispatched: reconnecting the
 * current network would drop it.
 */
export function begin(
  book: Book,
  v: AnyVertical | undefined,
  op: string,
  raw: unknown,
  avail: Availability<unknown>,
  now: number,
): Begun {
  const fail = (error: StartError): Begun => ({ book, start: { error } });
  if (!v || !Object.prototype.hasOwnProperty.call(v.ops, op)) return fail("invalid");
  const def = v.ops[op] as Op<unknown, unknown>;
  const input = def.parse(raw);
  if (input === undefined) return fail("invalid");
  if (avail.status !== "ready") return fail("unavailable");
  if (pendingOf(book, v.id)) return fail("busy");
  const refused = def.check?.(input, avail.state);
  if (refused) return fail(refused);
  const seq = book.seq + 1;
  const id = `${v.id}-${seq}`;
  const already = def.settle(input, avail.state) === "applied";
  const request: Request = {
    id,
    vertical: v.id,
    op,
    input,
    after: avail.generation,
    at: now,
    deadline: now + def.timeoutMs,
    phase: already ? "applied" : "pending",
  };
  const begun: Begun = { book: { seq, requests: trim([...book.requests, request]) }, start: { accepted: id } };
  if (!already) begun.dispatch = { vertical: v.id, request: id, op, input, target: def.target ? def.target(input, avail.state) : input };
  return begun;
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
    if (r.vertical !== v.id || r.phase !== "pending" || avail.generation <= r.after) return r;
    const def = v.ops[r.op] as Op<unknown, unknown>;
    const s = def.settle(r.input, avail.state);
    if (s === "pending") return r;
    if (s === "applied") return Object.assign({}, r, { phase: "applied" });
    return Object.assign({}, r, { phase: "failed", reason: s.failed });
  });
}

/** the driver reported an error for a request (or for the vertical's pending one). */
export function failRequest(book: Book, idOrVertical: string, reason: FailReason): Book {
  return update(book, (r) =>
    r.phase === "pending" && (r.id === idOrVertical || r.vertical === idOrVertical) ? Object.assign({}, r, { phase: "failed", reason }) : r,
  );
}

export function expire(book: Book, now: number): Book {
  return update(book, (r) => (r.phase === "pending" && now >= r.deadline ? Object.assign({}, r, { phase: "failed", reason: "timeout" }) : r));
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

/** ipc arguments arrive as JSON text; anything unparsable is undefined, so it's rejected as invalid. */
export function decode(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (_) {
    return undefined;
  }
}
