import { safeErrorCode, type createEventLogger } from "../service-events/events.ts";
import { append, parseOtlp, type Span } from "./store.ts";

export type Events = ReturnType<typeof createEventLogger>;

export interface Deps {
  store: string;
  events: Events;
  /** best-effort relay of the raw batch; absent when forwarding is off. */
  forward?: (raw: Buffer) => Promise<void>;
}

export type IngestResult =
  | { status: "ingested"; spanCount: number; forwarded: boolean }
  | { status: "rejected"; reasonCode: "PROTOBUF_UNSUPPORTED" | "INVALID_JSON" | "INVALID_SPAN" }
  | { status: "failed"; reasonCode: "STORE_WRITE_FAILED" };

/** the fields every reader (show, grep, tail, stats) dereferences. */
export const validSpan = (s: Span) =>
  typeof s.traceId === "string" && s.traceId !== "" && typeof s.spanId === "string" && s.spanId !== "" &&
  typeof s.name === "string" && Number.isFinite(s.startNs) && Number.isFinite(s.endNs) &&
  Number.isFinite(new Date(s.startNs / 1e6).getTime()); // readers format the start time as a date

/**
 * One OTLP/HTTP JSON batch into the local store. Shared by the HTTP receiver and
 * `trace-cli ingest`. Emits one event; span names and attributes stay out of it
 * because spans can carry values the event contract forbids.
 */
export async function ingest(deps: Deps, raw: Buffer, contentType = "application/json"): Promise<IngestResult> {
  const op = deps.events.begin("ingest.batch", "background", { requestBytes: raw.length });
  if (contentType.includes("protobuf")) {
    op.finish("failed", { reasonCode: "PROTOBUF_UNSUPPORTED" });
    return { status: "rejected", reasonCode: "PROTOBUF_UNSUPPORTED" };
  }
  let spans: Span[];
  try {
    spans = parseOtlp(JSON.parse(raw.toString()));
  } catch {
    op.finish("failed", { reasonCode: "INVALID_JSON" });
    return { status: "rejected", reasonCode: "INVALID_JSON" };
  }
  if (!spans.every(validSpan)) {
    op.finish("failed", { reasonCode: "INVALID_SPAN", itemCount: spans.length });
    return { status: "rejected", reasonCode: "INVALID_SPAN" };
  }
  try {
    append(deps.store, spans);
  } catch (error) {
    op.finish("failed", { errorCode: safeErrorCode(error), reasonCode: "STORE_WRITE_FAILED", itemCount: spans.length });
    return { status: "failed", reasonCode: "STORE_WRITE_FAILED" };
  }
  if (!deps.forward) {
    op.finish("succeeded", { itemCount: spans.length });
    return { status: "ingested", spanCount: spans.length, forwarded: false };
  }
  try {
    await deps.forward(raw);
    op.finish("succeeded", { itemCount: spans.length });
    return { status: "ingested", spanCount: spans.length, forwarded: true };
  } catch (error) {
    // local store is the source of truth; a failed relay degrades, it does not reject.
    op.finish("degraded", { itemCount: spans.length, errorCode: safeErrorCode(error), reasonCode: "FORWARD_FAILED" });
    return { status: "ingested", spanCount: spans.length, forwarded: false };
  }
}

export interface AxiomRow {
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  name: string;
  "service.name"?: string;
  _time: string;
  /** nanoseconds: `pull` derives it with tolong(duration), because Axiom's own `duration` is a string like "120ms". */
  duration_ns?: number | string;
  "status.code"?: string;
  "attributes.custom"?: Span["attributes"];
}

/**
 * `axiom query --format json` prints one JSON object per row, or `[]` when empty
 * (axiomhq/cli internal/cmd/query/query.go). Accept a JSON array too, and indented
 * objects: scan top-level values rather than splitting on newlines.
 */
export function parseAxiomRows(out: string): AxiomRow[] {
  const text = out.trim();
  if (text === "") return [];
  if (text.startsWith("[")) {
    const all = JSON.parse(text);
    if (!Array.isArray(all) || !all.every((x) => x && typeof x === "object" && !Array.isArray(x))) throw new Error("unrecognized axiom output");
    return all;
  }
  const rows: AxiomRow[] = [];
  let depth = 0, start = -1, inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (depth === 0) {
      // between rows only whitespace or the start of the next object is valid
      if (c === "{") { depth = 1; start = i; } else if (!/\s/.test(c)) throw new Error("unrecognized axiom output");
      continue;
    }
    if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) rows.push(JSON.parse(text.slice(start, i + 1)));
  }
  if (depth !== 0 || inString) throw new Error("truncated axiom output");
  return rows;
}

export function rowsToSpans(rows: AxiomRow[]): Span[] {
  return rows.map((x): Span => {
    const startNs = Date.parse(x._time) * 1e6;
    return {
      traceId: x.trace_id,
      spanId: x.span_id,
      parentSpanId: x.parent_span_id || undefined,
      name: x.name,
      service: x["service.name"],
      startNs,
      endNs: startNs + Number(x.duration_ns ?? NaN),
      status: x["status.code"] === "ERROR" ? "error" : "unset",
      attributes: x["attributes.custom"] ?? {},
    };
  }).filter(validSpan);
}

export interface PullDeps {
  store: string;
  events: Events;
  /** runs an APL query and returns rows; the CLI binds this to `axiom query`. */
  query: (apl: string) => AxiomRow[];
}

export type PullResult =
  | { status: "pulled"; spanCount: number }
  | { status: "failed"; reasonCode: "QUERY_FAILED" | "ROWS_REJECTED" };

export function pull(deps: PullDeps, dataset: string, since: string): PullResult {
  const op = deps.events.begin("pull.axiom", "background");
  // field names verified against a live OTel traces dataset (2026-12-01): `duration` is a
  // string such as "120ms", so nanoseconds come from tolong(duration).
  const apl = `['${dataset}'] | where _time > ago(${since}) | extend duration_ns = tolong(duration) | project trace_id, span_id, parent_span_id, name, ['service.name'], _time, duration_ns, ['status.code'], ['attributes.custom']`;
  try {
    const rows = deps.query(apl);
    const spans = rowsToSpans(rows);
    if (spans.length !== rows.length) {
      // dropping rows silently would report a smaller trace as a complete import.
      op.finish("failed", { reasonCode: "ROWS_REJECTED", itemCount: spans.length, missingCount: rows.length - spans.length });
      return { status: "failed", reasonCode: "ROWS_REJECTED" };
    }
    append(deps.store, spans);
    op.finish("succeeded", { itemCount: spans.length });
    return { status: "pulled", spanCount: spans.length };
  } catch (error) {
    op.finish("failed", { errorCode: safeErrorCode(error), reasonCode: "QUERY_FAILED" });
    return { status: "failed", reasonCode: "QUERY_FAILED" };
  }
}

export type SpanExporter = (span: Span) => Promise<void>;

const otlpValue = (v: string | number | boolean) =>
  typeof v === "string" ? { stringValue: v } : typeof v === "boolean" ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };

/** One span as an OTLP/HTTP JSON export; the inverse of parseOtlp. */
export function toOtlp(s: Span) {
  const nanos = (n: number) => BigInt(Math.round(n)).toString();
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: s.service ?? "trace-cli" } }] },
      scopeSpans: [{
        scope: { name: "trace-cli" },
        spans: [{
          traceId: s.traceId,
          spanId: s.spanId,
          ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
          name: s.name,
          kind: 1,
          startTimeUnixNano: nanos(s.startNs),
          endTimeUnixNano: nanos(s.endNs),
          status: { code: s.status === "error" ? 2 : s.status === "ok" ? 1 : 0 },
          attributes: Object.entries(s.attributes).map(([key, value]) => ({ key, value: otlpValue(value) })),
        }],
      }],
    }],
  };
}

const MAX_RESPONSE_BYTES = 64 * 1024;

/** Reads a response body without buffering more than the cap: an OTLP response is a few bytes. */
async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("collector response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Sends finished spans to an OTLP/HTTP collector, configured with the standard
 * OTEL_EXPORTER_OTLP_TRACES_ENDPOINT or OTEL_EXPORTER_OTLP_ENDPOINT. Undefined when neither is set.
 * The timeout is short on purpose: a missing collector must not slow the command being timed.
 */
export function otlpExporter(env: Record<string, string | undefined>, timeoutMs = 1500): SpanExporter | undefined {
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/+$/, "");
  const url = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || (base ? `${base}/v1/traces` : undefined);
  if (!url) return undefined;
  return async (span) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "accept-encoding": "identity" }, body: JSON.stringify(toOtlp(span)), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw Object.assign(new Error("collector rejected the batch"), { code: "EXPORT_REJECTED" });
    // OTLP lets a collector answer 200 and still reject spans: partialSuccess.rejectedSpans (int64, so a string).
    // The body is read under the request's deadline and a size cap. A read that fails or stalls is an export
    // failure; an empty or non-JSON body is tolerated only once it has been read to the end.
    // fetch decodes gzip itself and can finish a truncated stream without an error, which would read as an
    // empty body and so as success. An OTLP response is a few bytes: ask for identity, and fail on anything else.
    const encoding = res.headers.get("content-encoding");
    if (encoding && encoding.toLowerCase() !== "identity") throw Object.assign(new Error("collector sent a compressed response"), { code: "EXPORT_REJECTED" });
    const text = await readCapped(res);
    let body: { partialSuccess?: { rejectedSpans?: string | number } } | undefined;
    try { body = text.trim() ? JSON.parse(text) : undefined; } catch { body = undefined; }
    if (Number(body?.partialSuccess?.rejectedSpans ?? 0) > 0) throw Object.assign(new Error("collector rejected spans"), { code: "EXPORT_PARTIAL" });
  };
}

export interface RunDeps {
  store: string;
  events: Events;
  /** best-effort: the local store stays the source of truth if the collector is down. */
  export?: SpanExporter;
  /**
   * Return as soon as the span is stored and let the caller await `settled`. A parent that times child
   * runs sets this so its own span does not include its children's export waits.
   */
  deferExport?: boolean;
  now?: () => number;
  id?: (bytes: number) => string;
  /** runs argv with env; resolves to the exit code (null when killed by a signal). */
  exec: (argv: string[], env: Record<string, string | undefined>) => number | null | Promise<number | null>;
}

export type RunResult =
  /** `settled` resolves once the span is exported (or the export failed) and the completion event is emitted. */
  | { status: "ran"; exitCode: number; traceId: string; spanId: string; settled: Promise<void> }
  | { status: "failed"; reasonCode: "EMPTY_COMMAND" }
  /** the command ran but its span could not be stored; exitCode is the command's. */
  | { status: "failed"; reasonCode: "STORE_WRITE_FAILED"; exitCode: number };

const traceparent = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

/**
 * Time one command as a span. A TRACEPARENT in `env` makes it a child; the command gets its own
 * TRACEPARENT, so nested `trace-cli run` calls (or OTel-aware tools) join the same trace.
 * Argv is never recorded: commands can carry secrets. The caller supplies a name.
 */
export async function run(deps: RunDeps, name: string, argv: string[], env: Record<string, string | undefined>, attributes: Span["attributes"] = {}): Promise<RunResult> {
  const op = deps.events.begin("run.command", "background");
  if (!argv.length) { op.finish("failed", { reasonCode: "EMPTY_COMMAND" }); return { status: "failed", reasonCode: "EMPTY_COMMAND" }; }
  const now = deps.now ?? (() => Date.now() * 1e6);
  const id = deps.id ?? ((n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join(""));
  const parent = traceparent.exec(env.TRACEPARENT ?? "");
  const traceId = parent?.[1] ?? id(16);
  const spanId = id(8);
  const startNs = now();
  const code = await deps.exec(argv, { ...env, TRACEPARENT: `00-${traceId}-${spanId}-01` });
  const exitCode = code ?? 128;
  const span: Span = { traceId, spanId, parentSpanId: parent?.[2], name, service: "trace-cli", startNs, endNs: now(), status: exitCode === 0 ? "ok" : "error", attributes: { ...attributes, exitCode } };
  try {
    append(deps.store, [span]);
  } catch (error) {
    op.finish("failed", { statusCode: exitCode, errorCode: safeErrorCode(error), reasonCode: "STORE_WRITE_FAILED", traceId, spanId });
    return { status: "failed", reasonCode: "STORE_WRITE_FAILED", exitCode };
  }
  const settle = async () => {
    // a rejection is tracked apart from its value: `null`, `undefined` and `0` are still failures.
    let exportFailed = false;
    let exportReason: unknown;
    if (deps.export) {
      try { await deps.export(span); } catch (error) { exportFailed = true; exportReason = error; }
    }
    // classifying an arbitrary rejection value can itself throw (hostile getters, proxies): fall back to
    // fixed codes so the completion event is always emitted.
    let exportContext: { reasonCode?: string; errorCode?: string } = {};
    if (exportFailed) {
      exportContext = { reasonCode: "EXPORT_FAILED", errorCode: "UNEXPECTED_ERROR" };
      try {
        const code = exportReason && typeof exportReason === "object" ? (exportReason as { code?: unknown }).code : undefined;
        const cause = exportReason && typeof exportReason === "object" ? (exportReason as { cause?: unknown }).cause : undefined;
        exportContext = {
          reasonCode: code === "EXPORT_REJECTED" || code === "EXPORT_PARTIAL" ? code : "EXPORT_FAILED",
          errorCode: safeErrorCode(cause ?? exportReason),
        };
      } catch { /* keep the fixed fallback */ }
    }
    op.finish(exitCode !== 0 ? "failed" : exportFailed ? "degraded" : "succeeded", { statusCode: exitCode, traceId, spanId, ...exportContext });
  };
  if (deps.deferExport) return { status: "ran", exitCode, traceId, spanId, settled: settle() };
  await settle();
  return { status: "ran", exitCode, traceId, spanId, settled: Promise.resolve() };
}
