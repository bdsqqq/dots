import { safeErrorCode, type createEventLogger } from "../service-events/events.ts";
import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

const INT64_MIN = -(2 ** 63);
const INT64_END = 2 ** 63; // first value that does NOT fit in a signed 64-bit integer

/**
 * OTLP JSON carries int64 as a decimal string. `String(n)` is wrong for large doubles (String(2 ** 62) is
 * "4611686018427388000"), so integers go through BigInt, which is exact. An integer that does not fit int64 is
 * sent as a double instead of as a rounded, wrong integer.
 */
const otlpValue = (v: string | number | boolean) =>
  typeof v === "string" ? { stringValue: v }
    : typeof v === "boolean" ? { boolValue: v }
    : Number.isInteger(v) && v >= INT64_MIN && v < INT64_END ? { intValue: BigInt(v).toString() }
    : { doubleValue: v };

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

/** Where build spans go by default. Separate from the host/service traces the collector ships. */
export const BUILD_TRACES_DATASET = "build-traces";
const AXIOM_API = "https://api.axiom.co";

const AXIOM_HOST = /^(?:[a-z0-9-]+\.)*axiom\.co$/;

/**
 * The only place an Axiom bearer token may be sent: https on an axiom.co host (the API and its regional
 * edges). Loopback is NOT allowed here: a stale AXIOM_URL left over from a mock run would hand the real token
 * to whatever listens on that port. Tests inject a transport instead (see `fetchImpl`). Credentials in the URL,
 * a path or query, a port, or any other host: no export, never a guess.
 */
export function axiomOrigin(raw: string | undefined): string | undefined {
  let u: URL;
  try { u = new URL(raw || AXIOM_API); } catch { return undefined; }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return undefined;
  return u.protocol === "https:" && u.port === "" && AXIOM_HOST.test(u.hostname.toLowerCase()) ? u.origin : undefined;
}

const headerSafe = /^[\x21-\x7e]+$/; // printable, no whitespace or newlines: nothing that can split a header
const datasetName = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Sends finished spans over OTLP/HTTP JSON. The destination, first match wins:
 *   1. OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: an explicit URL, the standard variable.
 *   2. AXIOM_TRACES_TOKEN + AXIOM_TRACES_DATASET: straight to Axiom (AXIOM_URL overrides the API host).
 *      This wins over a generic collector on purpose: the host collector routes every trace into the
 *      host-traces dataset, and build spans belong in their own.
 *   3. OTEL_EXPORTER_OTLP_ENDPOINT + /v1/traces: a collector.
 * Undefined when none is set. The timeout is short on purpose: a missing collector must not slow the
 * command being timed. The token only ever goes into a request header, never into an event or an error.
 */
export function otlpExporter(env: Record<string, string | undefined>, timeoutMs = 1500, fetchImpl: typeof fetch = fetch): SpanExporter | undefined {
  const headers: Record<string, string> = { "content-type": "application/json", "accept-encoding": "identity" };
  let url = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || undefined;
  if (!url && env.AXIOM_TRACES_TOKEN && env.AXIOM_TRACES_DATASET) {
    if (!headerSafe.test(env.AXIOM_TRACES_TOKEN) || !datasetName.test(env.AXIOM_TRACES_DATASET)) return undefined;
    const origin = axiomOrigin(env.AXIOM_URL);
    if (!origin) return undefined;
    url = `${origin}/v1/traces`;
    headers.authorization = `Bearer ${env.AXIOM_TRACES_TOKEN}`;
    headers["x-axiom-dataset"] = env.AXIOM_TRACES_DATASET;
  }
  if (!url) {
    const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/+$/, "");
    url = base ? `${base}/v1/traces` : undefined;
  }
  if (!url) return undefined;
  const target = url;
  return async (span) => {
    const res = await fetchImpl(target, { method: "POST", headers, body: JSON.stringify(toOtlp(span)), signal: AbortSignal.timeout(timeoutMs) });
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

/** The environment for a timed command: everything except the credentials used to export its span. */
export function withoutTraceCredentials(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const { AXIOM_TRACES_TOKEN: _token, AXIOM_TRACES_DATASET: _dataset, ...rest } = env;
  return rest;
}

/** Where `~/.config/trace-cli/axiom-build-ingest.token` lives, honoring XDG_CONFIG_HOME. */
export const tokenFilePath = (env: Record<string, string | undefined>) =>
  join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "trace-cli", "axiom-build-ingest.token");

/**
 * Reads the user-written ingest token without trusting the path (this checks Unix mode bits and ownership only:
 * on macOS an inherited ACL can still grant another user read access, so the file and its directory need private
 * ACLs, and a process running as you can always read it, so it is not a boundary against code you run): no symlinks, a regular file owned by this
 * user and not readable by group or others, small, and header-safe. Any failure is "no token", never a throw,
 * so a bad file cannot stop the command being timed.
 */
function readTokenFile(path: string): string | undefined {
  let fd: number | undefined;
  try {
    // O_NONBLOCK so a FIFO cannot block the open; fstat on the opened descriptor, so nothing is swapped in between.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size === 0 || st.size > 4096 || (st.mode & 0o077) !== 0) return undefined;
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) return undefined;
    const buf = Buffer.alloc(st.size);
    readSync(fd, buf, 0, st.size, 0);
    const token = buf.toString("utf8").trim();
    return headerSafe.test(token) ? token : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* nothing to do */ } }
  }
}

/**
 * The exporter the CLIs use: `otlpExporter(env)`, plus a local convenience. With no Axiom token in the
 * environment, an ingest-only token file written once by the user is read, and spans always go to the
 * build-traces dataset (an ambient AXIOM_TRACES_DATASET cannot redirect a token that is only valid there).
 * CI gets its credential from a secret only: an empty secret (a fork, a ref the secret is not scoped to)
 * must not fall through to a file, so nothing is read when CI is set.
 */
export function exporterFromEnv(env: Record<string, string | undefined> = process.env, fetchImpl: typeof fetch = fetch): SpanExporter | undefined {
  if (env.AXIOM_TRACES_TOKEN || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return otlpExporter(env, 1500, fetchImpl);
  if (!env.CI && !env.GITHUB_ACTIONS) {
    const token = readTokenFile(tokenFilePath(env));
    if (token) return otlpExporter({ ...env, AXIOM_TRACES_TOKEN: token, AXIOM_TRACES_DATASET: BUILD_TRACES_DATASET }, 1500, fetchImpl);
  }
  return otlpExporter(env, 1500, fetchImpl);
}

/**
 * What a build span was measured on, so a query can split by machine kind and commit:
 * `runner` (TRACE_CLI_RUNNER, default "local") and `git.sha` (GITHUB_SHA in CI, else `git rev-parse`).
 * Both are optional, and a missing git binary is not an error.
 */
export function buildAttributes(env: Record<string, string | undefined>, cwd: string): Span["attributes"] {
  const fromCi = env.GITHUB_SHA && /^[0-9a-f]{40}$/.test(env.GITHUB_SHA) ? env.GITHUB_SHA : "";
  const sha = fromCi || (spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8", env: withoutTraceCredentials(env) }).stdout ?? "").trim();
  return { runner: env.TRACE_CLI_RUNNER || "local", ...(/^[0-9a-f]{40}$/.test(sha) ? { "git.sha": sha } : {}) };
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

export interface ExportSpansDeps {
  events: Events;
  export?: SpanExporter;
}

export type ExportSpansResult =
  | { status: "exported"; spanCount: number }
  | { status: "skipped"; reasonCode: "NO_EXPORTER" | "NO_SPANS"; spanCount: number }
  | { status: "degraded"; reasonCode: "EXPORT_FAILED"; spanCount: number; failedCount: number }
  | { status: "rejected"; reasonCode: "INVALID_INPUT" };

const MAX_EXPORT_SPANS = 200;
const MAX_EXPORT_LINE_BYTES = 16 * 1024;
/**
 * Cap on the base64 text handed to `export-spans`. It must stay below Linux's per-string limit for one environment
 * variable (128 KiB including `SPANS=` and the terminator), because the CI export job receives the spans that way.
 */
export const MAX_EXPORT_INPUT_BYTES = 96 * 1024;
const UINT64_END = 2 ** 64; // first value that does NOT fit in an unsigned 64-bit integer; the literal 2**64-1 rounds up to it
const zeros = (s: string) => /^0+$/.test(s);
/** A lone surrogate is valid in a JS string and in JSON escapes, but not in the protobuf strings OTLP carries. */
const wellFormed = (s: string) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);

/** Everything toOtlp will put on the wire, checked up front so a bad span rejects the batch before anything is sent. */
function otlpSafe(s: Span): boolean {
  if (!/^[0-9a-f]{32}$/.test(s.traceId) || zeros(s.traceId)) return false;
  if (!/^[0-9a-f]{16}$/.test(s.spanId) || zeros(s.spanId)) return false;
  if (s.parentSpanId !== undefined && (typeof s.parentSpanId !== "string" || !/^[0-9a-f]{16}$/.test(s.parentSpanId) || zeros(s.parentSpanId))) return false;
  if (typeof s.name !== "string" || s.name.length === 0 || s.name.length > 256 || !wellFormed(s.name)) return false;
  if (s.service !== undefined && (typeof s.service !== "string" || s.service.length > 128 || !wellFormed(s.service))) return false;
  // checked on the value toOtlp will actually send (BigInt(Math.round(n))): 0.25 sends "0", and 2**64 sends a value that does not fit.
  for (const n of [s.startNs, s.endNs]) {
    if (typeof n !== "number" || !Number.isFinite(n)) return false;
    const r = Math.round(n);
    if (r < 1 || r >= UINT64_END) return false;
  }
  if (Math.round(s.endNs) < Math.round(s.startNs)) return false;
  if (s.status !== undefined && s.status !== "ok" && s.status !== "error" && s.status !== "unset") return false;
  // attributes must be a plain object: `null` or an array would pass a `?? {}` and then throw inside toOtlp, mid-batch.
  if (!s.attributes || typeof s.attributes !== "object" || Array.isArray(s.attributes)) return false;
  const entries = Object.entries(s.attributes);
  if (entries.length > 32) return false;
  return entries.every(([k, v]) => k.length > 0 && k.length <= 128 && wellFormed(k) && (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 1024 && wellFormed(v))));
}

/**
 * Exports spans another job recorded. Input is base64 of the local JSONL store: spans move between CI jobs as a
 * job output, so the job that runs repo code never holds the ingest token and this one never runs repo code.
 * The input is untrusted (a PR could shape it), so it is capped, each line is validated like an ingested span,
 * and a bad line rejects the whole batch instead of exporting a partial, misleading trace. Failures to export
 * are `degraded`, not fatal: build timing is best-effort and must not turn CI red.
 */
export async function exportSpans(deps: ExportSpansDeps, base64Jsonl: string): Promise<ExportSpansResult> {
  const op = deps.events.begin("export.spans", "background", { requestBytes: base64Jsonl.length });
  const reject = (): ExportSpansResult => { op.finish("failed", { reasonCode: "INVALID_INPUT" }); return { status: "rejected", reasonCode: "INVALID_INPUT" }; };
  const trimmed = base64Jsonl.replace(/\s+/g, "");
  if (trimmed === "") { op.finish("skipped", { reasonCode: "NO_SPANS", itemCount: 0 }); return { status: "skipped", reasonCode: "NO_SPANS", spanCount: 0 }; }
  if (trimmed.length > MAX_EXPORT_INPUT_BYTES || !/^[A-Za-z0-9+/]*={0,2}$/.test(trimmed)) return reject();
  const decoded = Buffer.from(trimmed, "base64");
  // canonical only: Buffer.from silently drops a dangling character or padding mistakes, which would hide truncation.
  if (decoded.toString("base64") !== trimmed) return reject();
  // strict UTF-8: a plain toString() replaces malformed bytes with U+FFFD and would export altered text.
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(decoded); } catch { return reject(); }
  const spans: Span[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (Buffer.byteLength(line) > MAX_EXPORT_LINE_BYTES || spans.length >= MAX_EXPORT_SPANS) return reject();
    let s: Span;
    try { s = JSON.parse(line) as Span; } catch { return reject(); }
    if (!s || typeof s !== "object" || Array.isArray(s) || !validSpan(s) || !otlpSafe(s)) return reject();
    const key = `${s.traceId}/${s.spanId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    spans.push(s);
  }
  if (!spans.length) { op.finish("skipped", { reasonCode: "NO_SPANS", itemCount: 0 }); return { status: "skipped", reasonCode: "NO_SPANS", spanCount: 0 }; }
  if (!deps.export) { op.finish("skipped", { reasonCode: "NO_EXPORTER", itemCount: spans.length }); return { status: "skipped", reasonCode: "NO_EXPORTER", spanCount: spans.length }; }
  let failed = 0;
  for (const s of spans) {
    try { await deps.export(s); } catch { failed++; }
  }
  if (failed) { op.finish("degraded", { reasonCode: "EXPORT_FAILED", itemCount: spans.length, missingCount: failed }); return { status: "degraded", reasonCode: "EXPORT_FAILED", spanCount: spans.length, failedCount: failed }; }
  op.finish("succeeded", { itemCount: spans.length });
  return { status: "exported", spanCount: spans.length };
}
