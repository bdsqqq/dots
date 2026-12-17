/**
 * the registry index: the literal map of vertical ids, and the entry points
 * Registry.qml calls with plain data. every caller (views, ipc, launcher)
 * goes through `invoke` here, so they share one parser and one set of checks.
 */
import { adoptWith, begin, decode, failureOf, observe, pendingOf, statusOf, type AnyVertical, type Availability, type Begun, type Book } from "./vertical.ts";
import { driverLine, holdMs, needsCredentials, prune, radioGraceMs, rescanHoldMs, wifi, wifiMessage } from "./wifi.ts";

// other verticals join here.
export const verticals = { wifi } satisfies Record<string, AnyVertical>;
export type VerticalId = keyof typeof verticals;

export function verticalIds(): string[] {
  return Object.keys(verticals);
}

export function verticalOf(id: unknown): AnyVertical | undefined {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(verticals, id) ? (verticals as Record<string, AnyVertical>)[id] : undefined;
}

export function adoptIn(id: string, raw: unknown, generation: number): Availability<unknown> {
  const v = verticalOf(id);
  return v ? adoptWith(v, raw, generation) : { status: "unavailable", reason: "unknown vertical" };
}

export function invokeIn(book: Book, id: string, op: string, raw: unknown, avail: Availability<unknown>, now: number) {
  return begin(book, verticalOf(id), op, raw, avail, now);
}

/** the ipc form: the input is JSON text. */
export function invokeJson(book: Book, id: string, op: string, text: string, avail: Availability<unknown>, now: number): Begun {
  const d = decode(text);
  if (!d.ok) return { book, start: { error: "invalid" as const } };
  return begin(book, verticalOf(id), op, d.value, avail, now);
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
