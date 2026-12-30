/**
 * the registry index: the literal map of vertical ids, and the entry points
 * Registry.qml calls with plain data. every caller (views, ipc, launcher)
 * goes through `invoke` here, so they share one parser and one set of checks.
 */
import type { Choice } from "../launcher/results.ts";
import { adoptWith, type RangeControl, type Row, begin, decode, failureOf, observe, pendingOf, resume, routeOf, statusOf, type AnyVertical, type Availability, type Begun, type Book, type Request } from "./vertical.ts";
import { driverLine, holdMs, needsCredentials, prune, radioGraceMs, rescanHoldMs, wifi, wifiMessage } from "./wifi.ts";
import { bluetooth } from "./bluetooth.ts";
import { confirmEveryMs, confirmTries, sound, wpctlVolume } from "./sound.ts";
import { display } from "./display.ts";
import { battery, modeSymbol } from "./battery.ts";
import { adoptDisplays, builtinOf, ctlInit, ctlReadback, ctlStep, ddcOf, displays, gameWindows, isGameApp, listRows, outputLabel, resolve, revertLeft, swapConfirm, tileOf, tileShown, type Ctl, type CtlEvent, type Displays, type Revert } from "./displays.ts";
import { media } from "./media.ts";
import { mic } from "./mic.ts";
import { dnd } from "./dnd.ts";
import { rotate, type RotateHold, type RotatePanel } from "./rotate.ts";
import { night } from "./night.ts";
import { awake } from "./awake.ts";
import { record, type RecordState } from "./record.ts";
import { tailscale } from "./tailscale.ts";
import { syncthing } from "./syncthing.ts";

/** every definition, stubs included. */
const definitions = {
  wifi, bluetooth, sound, display, battery, displays,
  media, mic, dnd, rotate, night, awake, record, tailscale, syncthing,
} satisfies Record<string, AnyVertical>;
export type VerticalId = keyof typeof definitions;
export const allVerticals: readonly AnyVertical[] = Object.values(definitions);

/** the ones that exist: a stub is unknown to every caller, not present and broken. */
export function builtOnly(list: readonly AnyVertical[]): Record<string, AnyVertical> {
  const out: Record<string, AnyVertical> = {};
  for (const v of list) if (v.built !== false) out[v.id] = v;
  return out;
}
export const verticals: { readonly [id: string]: AnyVertical } = builtOnly(allVerticals);

export function verticalIds(): string[] {
  return Object.keys(verticals);
}

export function verticalOf(id: unknown): AnyVertical | undefined {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(verticals, id) ? verticals[id] : undefined;
}

export function adoptIn(id: string, raw: unknown, generation: number): Availability<unknown> {
  const v = verticalOf(id);
  return v ? adoptWith(v, raw, generation) : { status: "unavailable", reason: "unknown vertical" };
}

type Avails = { readonly [id: string]: Availability<unknown> | undefined };
/** `all`: every vertical's, for a call that goes on to another one (Op.route). */
export function invokeIn(book: Book, id: string, op: string, raw: unknown, avail: Availability<unknown>, now: number, all?: Avails): Begun {
  const r = routeOf(verticalOf(id), op, raw, avail);
  if (!r) return begin(book, verticalOf(id), op, raw, avail, now);
  const to = r.to.vertical ?? id;
  return begin(book, verticalOf(to), r.to.op, r.to.input, to === id ? avail : all?.[to] ?? { status: "loading" }, now, r.asked);
}

export function resumeIn(book: Book, id: string, avail: Availability<unknown>, now: number) {
  const v = verticalOf(id);
  return v ? resume(book, v, avail, now) : null;
}

/** the ipc form: the input is JSON text. */
export function invokeJson(book: Book, id: string, op: string, text: string, avail: Availability<unknown>, now: number, all?: Avails): Begun {
  const d = decode(text);
  if (!d.ok) return { book, start: { error: "invalid" as const } };
  return invokeIn(book, id, op, d.value, avail, now, all);
}

/**
 * what a request's event says of it (../primitives/events.ts), from checked
 * input only: ipc text that names nothing isn't repeated. `fromPercent`: what a
 * slider was let go from.
 */
export function requestContext(id: string, op: string, input: unknown, target: unknown, state: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = { vertical: id, action: op };
  const s = (state ?? {}) as Record<string, unknown>, asked = (input ?? {}) as Record<string, unknown>, sent = (target ?? {}) as Record<string, unknown>;
  const put = (key: string, value: unknown): void => { if (typeof value === "string" || typeof value === "number") out[key] = value; };
  if (id === "wifi" && op === "connect") put("ssid", sent["name"] ?? (Array.isArray(s["networks"]) ? (s["networks"] as { id: string; name: string }[]).find((n) => n.id === input)?.name : undefined));
  if (id === "displays" && Array.isArray(s["outputs"])) {
    const o = typeof asked["output"] === "string" ? resolve(asked["output"], state as Displays) : undefined;
    put("output", o?.name);
    if (op === "setBrightness" && o) put("fromPercent", ddcOf(state as Displays, o));
  }
  if (id === "sound" && op === "setVolume") put("fromPercent", s["volume"]);
  if (id === "display" && op === "setBrightness") put("fromPercent", s["percent"]);
  if (id === "night" && op === "setWarmth") put("fromPercent", s["warmth"]);
  if (op === "setVolume" || op === "setBrightness" || op === "setWarmth") put("toPercent", typeof input === "number" ? input : asked["percent"]);
  return out;
}

export function observeIn(book: Book, id: string, avail: Availability<unknown>): Book {
  const v = verticalOf(id);
  return v ? observe(book, v, avail) : book;
}

/** `controls read <id>`: state with opaque row ids, the pending request and the last failure. */
export function readOut(book: Book, id: string, avail: Availability<unknown> | undefined): unknown {
  const v = verticalOf(id);
  if (!v || !avail) return { error: "unknown" };
  const pending = pendingOf(book, id);
  const failed = failureOf(book, id);
  const extra = { pending: pending ? pending.id : null, failure: failed ? { request: failed.id, reason: failed.reason } : null };
  if (avail.status === "loading") return Object.assign({ status: "loading" }, extra);
  if (avail.status === "unavailable") return Object.assign({ status: "unavailable", reason: avail.reason }, extra);
  return Object.assign({ status: "ready", state: v.publish(avail.state) }, extra);
}

export function statusIn(book: Book, request: string): unknown {
  return statusOf(book, request);
}

/** the launcher's rows for a "vertical:<id>" source ("vertical:<id>:<list>" with `list`); none until the vertical is ready. */
export function choicesOf(id: string, avail: Availability<unknown> | undefined, list = ""): readonly Choice[] {
  const v = verticalOf(id);
  return v ? choicesIn(v, avail, list) : [];
}
export function choicesIn(v: AnyVertical, avail: Availability<unknown> | undefined, list = ""): readonly Choice[] {
  return v.choices && avail && avail.status === "ready" ? v.choices(avail.state, list) : [];
}

/** for views: whether a published wi-fi row can't be joined without credentials. */
export function wifiNeedsCredentials(row: unknown): boolean {
  return typeof row === "object" && row !== null && needsCredentials(row as { known: boolean; security: string });
}

/** for views: what to say about a refused or failed wi-fi request. */
export function wifiText(op: string, reason: string, hardware: boolean): string {
  return wifiMessage(op, reason, hardware);
}

/** for the wi-fi provider: one tagged busctl line, or null if it isn't the active run's. */
export function wifiDriverLine(line: string, active: string): unknown {
  return driverLine(line, active);
}

/** for the wi-fi provider: discovery holds still live at `now`. */
export function wifiPruneHolds(holds: Record<string, number>, now: number): Record<string, number> {
  return prune(holds, now);
}

/** for the wi-fi provider: timings wifi.ts settles against. */
export const wifiHoldMs = holdMs;
export const wifiRescanHoldMs = rescanHoldMs;
export const wifiRadioGraceMs = radioGraceMs;

/** for the sound provider: one `wpctl get-volume` output, parsed; and its retry cadence. */
export function soundWpctlVolume(text: string): unknown {
  return wpctlVolume(text);
}
export const soundConfirmEveryMs = confirmEveryMs;
export const soundConfirmTries = confirmTries;

/** what a view says about a refused or failed request of any vertical. */
export function failText(id: string, op: string, reason: string, s: unknown): string {
  const own = verticalOf(id)?.explain?.(op, reason, s ?? undefined);
  if (own !== undefined) return own;
  if (id === "wifi") return wifiMessage(op, reason, !(typeof s === "object" && s !== null && (s as { hardware?: boolean }).hardware === false));
  if (id === "displays" && reason === "denied") return "last display on";
  if (reason === "reverted") return "changed back";
  if (reason === "busy") return "busy";
  if (reason === "stale") return "gone · refreshing";
  if (reason === "disappeared") return "gone";
  if (reason === "timeout") return "timed out · tap to retry";
  if (reason === "denied") return "not allowed";
  if (reason === "unavailable" || reason === "invalid") return "unavailable";
  return "didn't apply · tap to retry";
}

/**
 * the failure a view tells of. one replaced by a newer request didn't go
 * wrong, unless the vertical has its own word for that (record: "stopped").
 */
function shownFailure(book: Book, id: string, s: unknown): Request | undefined {
  const f = failureOf(book, id);
  return f && f.reason === "replaced" && verticalOf(id)?.explain?.(f.op, f.reason, s ?? undefined) === undefined ? undefined : f;
}

/**
 * JSON with sorted keys: an input that crossed into QML comes back as a
 * QVariantMap, whose keys are sorted, so plain stringify can't compare it.
 */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(stableJson).join(",") + "]";
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>;
    return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + stableJson(o[k])).join(",") + "}";
  }
  return JSON.stringify(v) ?? "null";
}

/** a request as a view of `id` knows it: what was asked there, wherever it went. */
const askedOf = (r: Request, id: string): { op: string; input: unknown } => (r.asked && r.asked.vertical === id ? r.asked : r);
const sameCall = (a: { op: unknown; input: unknown }, r: Request | undefined, id: string): boolean => {
  const b = r && askedOf(r, id);
  return b !== undefined && a.op === b.op && stableJson(a.input) === stableJson(b.input);
};

/** what a range's change acts on, whatever the value: its call at `min`, as text. */
const rangeTarget = (r: RangeControl<any>): string => stableJson(r.change(r.min));
/** what a switch's press acts on: several verticals share `setEnabled`, and an input may not name its output. */
const toggleTarget = (id: string, action: { op: string; input: unknown }, of: string | undefined): string => stableJson([id, action, of ?? ""]);

export type DetailRow = {
  key: string;
  kind: "status" | "choice" | "button" | "range" | "toggle" | "segments";
  label: string;
  detail: string;
  checked: boolean;
  /** this row's request is in flight. */
  busy: boolean;
  /** an error (refusal or failure) shows instead of detail. */
  error: boolean;
  symbol: string;
  value: number;
  action: { op: string; input: unknown } | null;
  /** a range row's value and the op its changes send (busy/failure match on it). */
  /** `target`: Slider.qml's. */
  range: { percent: number; min: number; max: number; op: string; target: string } | null;
  /** a segments row's options; busy/error per option; `symbol` ("" for none) draws instead of the label. */
  options: { key: string; label: string; checked: boolean; busy: boolean; action: { op: string; input: unknown }; symbol: string; symbolRotation: number; again: boolean }[] | null;
  /** a toggle that asks first; null: it doesn't. */
  confirm: { title: string; detail: string; action: string } | null;
};
/** `fold`: draw collapsed to `summary` (the checked row) until opened. */
export type DetailSection = { title: string; rows: DetailRow[]; fold: boolean; summary: string };
export type Detail = {
  id: string;
  title: string;
  /** "loading" | "unavailable" | "ready" */
  status: string;
  reason: string;
  /** a refusal or failure not tied to a row still listed. */
  note: string;
  /** the header's switch; null when `actions` take its place. `target`: Switch.qml's. */
  toggle: { on: boolean; busy: boolean; target: string; action: { op: string; input: unknown } } | null;
  /** the header's glyph buttons, as in the tile; [] when none can be used. */
  actions: SlotAction[];
  sections: DetailSection[];
  /** "" | "empty": a ready list with nothing to show. */
  empty: string;
};

/** a decoration views draw beside a row: wifi bars by signal, a mode glyph. */
function rowSymbol(id: string, key: string, s: unknown): { symbol: string; value: number } {
  if (id === "wifi") {
    const n = (s as { networks: readonly { id: string; signal: number }[] }).networks.find((x) => x.id === key);
    if (n) return { symbol: "wifi", value: n.signal / 100 };
  }
  if (id === "battery") {
    const m = modeSymbol(key);
    if (m) return { symbol: m, value: -1 };
  }
  return { symbol: "", value: -1 };
}

/**
 * the plain view model a detail card renders: the vertical's detail sections,
 * its toggle, and per-row pending / failure text. `note` is a fresh refusal
 * from `invoke` the caller keeps ({ op, input, reason }), or null; `seen`
 * is the id of a failure the view already dismissed.
 */
export function detailOf(book: Book, id: string, avail: Availability<unknown> | undefined, note: { op: string; input: unknown; reason: string } | null, seen: string, scope = ""): Detail {
  const v = verticalOf(id);
  const scoped = id === "displays" && scope !== "" && avail && avail.status === "ready" ? (avail.state as Displays).outputs.find((o) => o.name === scope) : undefined;
  const base: Detail = { id, title: scoped ? outputLabel(scoped) : v ? v.title : id, status: "loading", reason: "", note: "", toggle: null, actions: [], sections: [], empty: "" };
  if (!v || !avail) return Object.assign(base, { status: "unavailable", reason: "unknown" });
  if (avail.status === "loading") return base;
  if (avail.status === "unavailable") return Object.assign(base, { status: "unavailable", reason: avail.reason });
  const s = avail.state;
  const pending = pendingOf(book, id);
  const f0 = shownFailure(book, id, s);
  const failed = f0 && f0.id !== seen ? f0 : undefined;
  const errorFor = (op: string, input: unknown): string => {
    if (note && note.op === op && stableJson(note.input) === stableJson(input)) return failText(id, op, note.reason, s);
    if (failed && sameCall({ op, input }, failed, id)) return failText(id, op, failed.reason ?? "driver", s);
    return "";
  };
  // the display a range is for (displays); the others have one range an op.
  const outputOf = (x: unknown): unknown => (typeof x === "object" && x !== null ? (x as { output?: unknown }).output : undefined);
  const rangeError = (op: string, output: unknown): string => {
    if (note && note.op === op) return failText(id, op, note.reason, s);
    if (failed && failed.op === op && outputOf(failed.target) === output) return failText(id, op, failed.reason ?? "driver", s);
    return "";
  };
  let claimed = false;
  const sections: DetailSection[] = [];
  for (const sec of v.sections(s, "detail", scope || undefined)) {
    const rows: DetailRow[] = [];
    for (const r of sec.rows as readonly Row<any>[]) {
      const action = r.kind === "choice" || r.kind === "button" || r.kind === "toggle" ? { op: String(r.action.op), input: r.action.input } : null;
      const options =
        r.kind === "segments"
          ? r.options.map((o) => {
              const a = { op: String(o.action.op), input: o.action.input };
              return { key: o.key, label: o.label, checked: o.checked, busy: sameCall(a, pending, id), action: a, symbol: o.symbol ?? "", symbolRotation: o.symbolRotation ?? 0, again: o.again === true };
            })
          : null;
      const segErr = options ? options.map((o) => errorFor(o.action.op, o.action.input)).filter((e) => e !== "")[0] ?? "" : "";
      // a range row stands for every value of its op: any pending or failed one is its.
      const ranged = r.kind === "range" ? (r.control.change(r.control.percent) as { op: unknown; input: unknown }) : null;
      const rangeOp = ranged ? String(ranged.op) : "", rangeOutput = ranged ? outputOf(ranged.input) : undefined;
      const busy = action !== null ? sameCall(action, pending, id)
        : options !== null ? options.some((o) => o.busy)
        : rangeOp !== "" && pending !== undefined && pending.op === rangeOp && outputOf(pending.target) === rangeOutput;
      const err = action ? errorFor(action.op, action.input) : options ? segErr : rangeOp ? rangeError(rangeOp, rangeOutput) : "";
      if (err) claimed = true;
      const deco = rowSymbol(id, r.key, s);
      rows.push({
        key: r.key,
        kind: r.kind,
        label: r.label,
        detail: err || (busy ? "…" : (r.detail ?? (id === "wifi" && r.kind === "choice" && r.key !== "power" && needsCredentials((s as { networks: readonly { id: string; known: boolean; security: string }[] }).networks.find((n) => n.id === r.key) ?? { known: true, security: "" }) ? "password" : ""))),
        checked: r.kind === "choice" || r.kind === "toggle" ? r.checked : false,
        busy,
        error: err !== "",
        symbol: deco.symbol,
        value: deco.value,
        action,
        range: r.kind === "range" ? { percent: r.control.percent, min: r.control.min, max: r.control.max, op: rangeOp, target: rangeTarget(r.control) } : null,
        options,
        confirm: r.kind === "toggle" && r.confirm ? { title: r.confirm.title, detail: r.confirm.detail, action: r.confirm.action } : null,
      });
    }
    const fold = sec.fold === true && rows.length > 1;
    const picked = rows.find((r) => r.kind === "choice" && r.checked);
    sections.push({ title: sec.title, rows, fold, summary: fold ? (picked ? picked.label : "") : "" });
  }
  // the toggle lives in the header: drop the section that only repeats it.
  // one that asks first stays a row, which can ask (vertical.ts `confirm`).
  // a vertical with glyph buttons gets those instead, as in its tile.
  const actions = actionsOf(v, s, pending);
  let toggle: Detail["toggle"] = null;
  const t = v.toggle ? v.toggle(s) : null;
  if (t && !t.confirm && actions.length === 0) {
    const c = t.change(!t.on) as { op: unknown; input: unknown };
    const action = { op: String(c.op), input: c.input };
    toggle = { on: t.on, busy: t.pending === true || (pending !== undefined && pending.op === action.op), target: toggleTarget(id, action, t.of), action };
    const err = errorFor(action.op, action.input);
    if (err) { claimed = true; base.note = err; }
    const first = sections[0];
    if (first && first.rows.length === 1 && first.rows[0]!.key === "power") sections.shift();
  }
  if (!claimed) {
    if (note) base.note = failText(id, note.op, note.reason, s);
    else if (failed) base.note = failText(id, failed.op, failed.reason ?? "driver", s);
  }
  const listed = sections.some((x) => x.rows.length > 0);
  // a radio switched off lists nothing on purpose; that isn't "empty".
  const radioOff = toggle !== null && !toggle.on && toggle.action.op === "setEnabled";
  return Object.assign(base, { status: "ready", toggle, actions: actions.some((a) => a.enabled) ? actions : [], sections: sections.filter((x) => x.rows.length > 0), empty: listed || radioOff ? "" : "empty" });
}

/** a range row's change, as a call: the view converts its 0..1 slider here. */
export function rangeCall(id: string, key: string, avail: Availability<unknown> | undefined, fraction: number, scope = ""): { op: string; input: unknown } | null {
  const v = verticalOf(id);
  if (!v || !avail || avail.status !== "ready") return null;
  for (const sec of v.sections(avail.state, "detail", scope || undefined))
    for (const r of sec.rows as readonly Row<any>[])
      if (r.key === key && r.kind === "range") {
        const c = r.control.change(r.control.min + (r.control.max - r.control.min) * Math.max(0, Math.min(1, fraction))) as { op: unknown; input: unknown };
        return { op: String(c.op), input: c.input };
      }
  return null;
}

/** a vertical's face (symbol, value, summary) for a member cell, or null while not ready. */
export function faceOf(id: string, avail: Availability<unknown> | undefined): unknown {
  const v = verticalOf(id);
  if (!v || !avail || avail.status !== "ready") return null;
  const f = v.face(avail.state);
  const t = v.toggle ? v.toggle(avail.state) : null;
  return { symbol: typeof f.symbol === "string" ? f.symbol : "", value: f.value ?? -1, summary: f.summary, on: t ? t.on : null };
}

export type SlotAction = { key: string; label: string; symbol: string; enabled: boolean; busy: boolean; action: { op: string; input: unknown } };
/** what a tile (controlcenter/Slot.qml, the group's cells) draws and sends, as plain data. */
export type SlotModel = {
  title: string;
  /** the state in words; the reason while unavailable, "…" while loading. */
  summary: string;
  /** the same for a pill. */
  short: string;
  symbol: string;
  value: number;
  ready: boolean;
  /** it has a toggle, but not now: which way it is isn't known, or there is nothing to switch. */
  unset: boolean;
  /** null: no toggle (or no state yet); a tap opens the detail. */
  toggle: { on: boolean; busy: boolean; asks: boolean; target: string; action: { op: string; input: unknown } } | null;
  range: { percent: number; min: number; max: number; target: string } | null;
  actions: SlotAction[];
};

const plainCall = (c: { op: unknown; input: unknown }): { op: string; input: unknown } => ({ op: String(c.op), input: c.input });

/** a vertical's glyph buttons, for its tile and its detail card alike. */
function actionsOf(v: AnyVertical, s: unknown, pending: Request | undefined): SlotAction[] {
  return (v.actions ? v.actions(s) : []).slice(0, 3).map((a) => {
    const action = plainCall(a.action);
    return { key: a.key, label: a.label, symbol: a.symbol, enabled: a.disabled !== true, busy: sameCall(action, pending, v.id), action };
  });
}

export function slotModel(v: AnyVertical, avail: Availability<unknown> | undefined, pending: Request | undefined): SlotModel {
  const model: SlotModel = { title: v.title, summary: "…", short: "…", symbol: v.symbol ?? "", value: -1, ready: false, unset: false, toggle: null, range: null, actions: [] };
  if (!avail || avail.status === "loading") return model;
  if (avail.status === "unavailable") return Object.assign(model, { summary: avail.reason, short: avail.reason });
  const s = avail.state;
  const f = v.face(s);
  const t = v.toggle ? v.toggle(s) : null;
  const change = t ? plainCall(t.change(!t.on)) : null;
  const r = v.range ? v.range(s) : null;
  return {
    title: f.title ?? v.title,
    summary: f.summary,
    short: f.short ?? f.summary,
    symbol: typeof f.symbol === "string" ? f.symbol : model.symbol,
    value: f.value ?? -1,
    ready: true,
    unset: v.toggle !== undefined && t === null,
    toggle: t && change ? { on: t.on, busy: t.pending === true || (pending !== undefined && pending.op === change.op), asks: t.confirm !== undefined, target: toggleTarget(v.id, change, t.of), action: change } : null,
    range: r ? { percent: r.percent, min: r.min, max: r.max, target: rangeTarget(r) } : null,
    actions: actionsOf(v, s, pending),
  };
}

/** the mark a hosted vertical leaves on its host's tile, or null: only from a state that's in. */
export function signOf(id: string, avail: Availability<unknown> | undefined): { symbol: string; label: string } | null {
  const v = verticalOf(id);
  return v && v.sign && avail && avail.status === "ready" ? v.sign(avail.state) : null;
}

export function slotOf(book: Book, id: string, avail: Availability<unknown> | undefined): SlotModel | null {
  const v = verticalOf(id);
  return v ? slotModel(v, avail, pendingOf(book, id)) : null;
}

/** a tile's slider let go at `fraction` (0..1): the vertical's own range, as a call. */
export function slotRangeCall(id: string, avail: Availability<unknown> | undefined, fraction: number): { op: string; input: unknown } | null {
  const v = verticalOf(id);
  if (!v || !v.range || !avail || avail.status !== "ready") return null;
  const r = v.range(avail.state);
  return plainCall(r.change(r.min + (r.max - r.min) * Math.max(0, Math.min(1, fraction))));
}

/** a detail card's single-choice ops: they return to the previous level once applied. */
export const singleChoiceOps = ["selectOutput", "selectInput", "setMode", "connect"] as const;
export type DetailRunState = { submitted: string; seen: string };
export type DetailRunOutcome = DetailRunState & { note: { op: string; input: unknown; reason: string } | null };

/**
 * what a detail card keeps after one `invoke`. `prior` is the vertical's
 * failure read BEFORE dispatch: a driver that fails synchronously records a
 * new failure, which must still show. a refusal (busy…) leaves the accepted
 * choice in flight (it returns once applied) and notes the refusal; an
 * accepted request owns the row, so the failure it replaces is seen.
 */
export function detailRun(
  prev: DetailRunState,
  action: { op: string; input: unknown },
  choice: boolean,
  result: { accepted?: string; error?: string } | null | undefined,
  prior: { id: string } | null | undefined,
): DetailRunOutcome {
  if (result && result.error) return { submitted: prev.submitted, seen: prev.seen, note: { op: action.op, input: action.input, reason: result.error } };
  const accepted = result && result.accepted ? result.accepted : "";
  const single = choice && accepted !== "" && (singleChoiceOps as readonly string[]).indexOf(action.op) >= 0;
  return { submitted: single ? accepted : "", seen: prior ? prior.id : prev.seen, note: null };
}

/**
 * what a detail card does once its single choice's request settles. only a
 * live card (shown, not collapsing or waiting behind another slot's card)
 * navigates back: a card on its way out must not cancel the route queued
 * after it. an applied choice is cleared either way.
 */
export function detailSettled(phase: string, live: boolean): { clear: boolean; back: boolean } {
  const applied = phase === "applied";
  return { clear: applied, back: applied && live };
}

/**
 * a grid header's line (sound mute/volume, the display level): an immediate
 * refusal (`note`, already worded) wins; else the failure of the request
 * this header sent (`mine`, its accepted id), worded like a refusal. a
 * failure of someone else's request (the detail card, ipc) isn't this
 * header's to show.
 */
export function gridText(book: Book, id: string, mine: string, note: string, s: unknown): string {
  if (note !== "") return note;
  // one that went on to another vertical is told as that one's.
  const at = book.requests.find((r) => r.id === mine)?.vertical ?? id, state = at === id ? s : null;
  const f = shownFailure(book, at, state);
  return mine !== "" && f !== undefined && f.id === mine ? failText(at, f.op, f.reason ?? "driver", state) : "";
}

// ---- displays: the provider's and the control center's entry points.

const displaysState = (avail: Availability<unknown> | undefined): Displays | null => (avail && avail.status === "ready" ? (avail.state as Displays) : null);

/** for the displays provider: the reconciler (displays.ts ctlStep), with plain data in and out. */
export function displaysInit(): Ctl {
  return ctlInit();
}
export function displaysStep(c: Ctl, e: CtlEvent): unknown {
  return ctlStep(c, e);
}
export function displaysReadback(c: Ctl): unknown {
  return ctlReadback(c);
}
/**
 * the built-in panel's transform in a readback, "" without one: lisgd turns
 * its edge gestures by it (modules/niri/home.nix lisgd-niri).
 */
export function displaysPanelTransform(rb: unknown): string {
  const a = adoptDisplays(rb);
  if (!a || !("state" in a)) return "";
  const b = builtinOf(a.state);
  return b && b.enabled ? b.transform : "";
}
export function displaysGameWindows(raw: unknown): number[] {
  return gameWindows(raw);
}
export function displaysRevertLeft(r: Revert, now: number): number {
  return revertLeft(r, now);
}
/** the swap tile's question before it turns the built-in off, or null to swap at once. */
export function displaysSwapConfirm(avail: Availability<unknown> | undefined): { title: string; detail: string; action: string } | null {
  return swapConfirm(displaysState(avail));
}
/** the swap row: shown with ≥2 outputs connected. */
export function displaysTileShown(avail: Availability<unknown> | undefined): boolean {
  return tileShown(displaysState(avail));
}
/** the displays list card's rows (displays.ts listRows), [] while not ready. */
export function displaysList(avail: Availability<unknown> | undefined): unknown[] {
  const s = displaysState(avail);
  return s ? listRows(s) : [];
}
/** the brightness tile: the primary display and the count, or null. */
export function displaysTile(avail: Availability<unknown> | undefined): unknown {
  return tileOf(displaysState(avail));
}

// ---- the sensors, auto-rotate and auto-brightness: their providers' entry points.

/**
 * what holds auto-rotate: a recording, from its start being asked for to its
 * file being closed; or what is focused: the active window's app, whether it
 * covers the output, and whether niri has said.
 */
export function rotateHold(ready: boolean, app: string, covers: boolean, recorder?: Availability<unknown>): RotateHold {
  if (recorder && recorder.status === "ready" && (recorder.state as RecordState).phase !== "off") return "record";
  return !ready ? "wait" : recorder && recorder.status === "loading" ? "recorder" : isGameApp(app) ? "game" : covers ? "fullscreen" : "";
}
export function rotatePanel(avail: Availability<unknown> | undefined): RotatePanel {
  if (!avail || avail.status === "loading") return "";
  const b = avail.status === "ready" ? builtinOf(avail.state as Displays) : undefined;
  return !b ? "none" : b.enabled ? "on" : "off";
}
