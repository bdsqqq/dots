import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSpans, parseOtlp, percentiles, summarize, tree } from "./store.ts";

const sp = (spanId: string, parent: string | undefined, name: string, start: number, end: number, code = 1) => ({
  traceId: "t1", spanId, ...(parent ? { parentSpanId: parent } : {}), name,
  startTimeUnixNano: String(start * 1e6), endTimeUnixNano: String(end * 1e6), status: { code },
  attributes: [{ key: "seq", value: { intValue: "3" } }],
});
const body = { resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] }, scopeSpans: [{ spans: [sp("a", undefined, "root", 0, 100), sp("b", "a", "child", 10, 40, 2)] }] }] };

test("parses otlp json and builds tree", () => {
  const spans = parseOtlp(body);
  assert.equal(spans.length, 2);
  assert.equal(spans[0]!.service, "api");
  assert.equal(spans[1]!.status, "error");
  assert.equal(spans[0]!.attributes.seq, 3);
  assert.match(tree(spans, "t1"), /^root 100\.00ms \[api\] seq=3\n {2}child 30\.00ms ERROR/);
  assert.deepEqual(summarize(spans)[0], { traceId: "t1", root: "root", spans: 2, errors: 1, durationMs: 100, startNs: 0 });
});

test("stats and assertions", () => {
  const spans = parseOtlp(body);
  assert.equal(percentiles(spans).length, 2);
  assert.deepEqual(assertSpans(spans, [{ name: "root", minCount: 1, maxMedianMs: 200, minSamples: 1 }]), { failures: [], skipped: [] });
  assert.equal(assertSpans(spans, [{ name: "child", noErrors: true }, { name: "nope", minCount: 1 }]).failures.length, 2);
});

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { after } from "node:test";
import { createEventLogger, type ServiceEvent } from "../service-events/events.ts";
import { ingest, pull, type AxiomRow } from "./ops.ts";
import { append, load } from "./store.ts";

// child CLIs must not inherit the host's collector or trace context: a developer machine with a
// collector (or a dead one) would otherwise change what these fixtures observe.
const cleanEnv = (extra: Record<string, string> = {}) => {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  for (const k of ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "TRACEPARENT", "AXIOM_TOKEN", "AXIOM_TRACES_TOKEN", "AXIOM_TRACES_DATASET", "AXIOM_URL", "TRACE_CLI_RUNNER", "GITHUB_SHA"]) delete env[k];
  // an empty config home: a developer's real ~/.config/trace-cli token file must not make a test export to Axiom.
  env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "trace-cli-xdg-"));
  return env as NodeJS.ProcessEnv;
};

const servers: Server[] = [];
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } });

const harness = () => {
  const emitted: ServiceEvent[] = [];
  return { emitted, events: createEventLogger("trace-cli", { sink: (e) => emitted.push(e) }), store: join(mkdtempSync(join(tmpdir(), "trace-cli-")), "spans.jsonl") };
};

test("ingest stores spans and emits one event without span content", async () => {
  const h = harness();
  const r = await ingest(h, Buffer.from(JSON.stringify(body)));
  assert.deepEqual(r, { status: "ingested", spanCount: 2, forwarded: false });
  assert.equal(load(h.store).length, 2);
  assert.equal(h.emitted.length, 1);
  assert.equal(h.emitted[0]!.operation, "ingest.batch");
  assert.equal(h.emitted[0]!.context.itemCount, 2);
  assert.doesNotMatch(JSON.stringify(h.emitted), /root|child|seq/);
});

test("ingest rejects protobuf and bad json without writing", async () => {
  const h = harness();
  assert.deepEqual(await ingest(h, Buffer.from("x"), "application/x-protobuf"), { status: "rejected", reasonCode: "PROTOBUF_UNSUPPORTED" });
  assert.deepEqual(await ingest(h, Buffer.from("{nope")), { status: "rejected", reasonCode: "INVALID_JSON" });
  assert.equal(load(h.store).length, 0);
  assert.deepEqual(h.emitted.map((e) => e.outcome), ["failed", "failed"]);
});

test("failed relay degrades but keeps the local spans", async () => {
  const h = harness();
  const r = await ingest({ ...h, forward: async () => { throw Object.assign(new Error("PRIVATE_CANARY"), { code: "ECONNREFUSED" }); } }, Buffer.from(JSON.stringify(body)));
  assert.deepEqual(r, { status: "ingested", spanCount: 2, forwarded: false });
  assert.equal(load(h.store).length, 2);
  assert.equal(h.emitted[0]!.outcome, "degraded");
  assert.equal(h.emitted[0]!.context.errorCode, "ECONNREFUSED");
  assert.doesNotMatch(JSON.stringify(h.emitted), /PRIVATE_CANARY/);
});

test("pull maps rows into the same store, and failure is a resolved failure", () => {
  const h = harness();
  const rows: AxiomRow[] = [{ trace_id: "t9", span_id: "s1", name: "db", _time: "2026-11-26T00:00:00Z", duration_ns: 5e6, "status.code": "ERROR" }];
  assert.deepEqual(pull({ ...h, query: () => rows }, "traces", "1h"), { status: "pulled", spanCount: 1 });
  assert.equal(load(h.store)[0]!.status, "error");
  const bad = pull({ ...h, query: () => { throw new Error("PRIVATE_CANARY"); } }, "traces", "1h");
  assert.deepEqual(bad, { status: "failed", reasonCode: "QUERY_FAILED" });
  assert.doesNotMatch(JSON.stringify(h.emitted), /PRIVATE_CANARY/);
});

test("http adapter and cli ingest reach the same operation", async () => {
  const store = join(mkdtempSync(join(tmpdir(), "trace-cli-")), "spans.jsonl");
  const env = cleanEnv({ TRACE_CLI_STORE: store });
  const port = await new Promise<number>((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
  const child = spawn("node", [new URL("./trace-cli.ts", import.meta.url).pathname, "serve", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  try {
    // node may print warnings first; only the listen message means the server is up
    await new Promise<void>((ok) => { let seen = ""; child.stderr.on("data", (c) => { seen += c; if (seen.includes("receiver on")) ok(); }); });
    const post = (type: string, data: string) => fetch(`http://127.0.0.1:${port}/v1/traces`, { method: "POST", headers: { "content-type": type }, body: data });
    assert.equal((await post("application/json", JSON.stringify(body))).status, 200);
    assert.equal((await post("application/x-protobuf", "x")).status, 415);
    assert.equal((await post("application/json", "{")).status, 400);
    assert.equal(load(store).length, 2);
    let log = "";
    child.stdout.on("data", (c) => { log += c; });
    for (let i = 0; i < 50 && log.trim().split("\n").filter(Boolean).length < 3; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(log.trim().split("\n").filter(Boolean).map((l: string) => JSON.parse(l).outcome).join(), "succeeded,failed,failed");

    // cli path: same operation, same store, nonzero exit on a resolved rejection
    const good = join(mkdtempSync(join(tmpdir(), "trace-cli-in-")), "in.json");
    writeFileSync(good, JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [sp("z", undefined, "cli", 0, 1)] }] }] }).replace('"t1"', '"t2"'));
    const bad = join(mkdtempSync(join(tmpdir(), "trace-cli-in-")), "bad.json");
    writeFileSync(bad, "{");
    const bin = new URL("./trace-cli.ts", import.meta.url).pathname;
    assert.equal(spawnSync("node", [bin, "ingest", good], { env }).status, 0);
    assert.equal(spawnSync("node", [bin, "ingest", bad], { env }).status, 1);
    assert.equal(load(store).length, 3);
  } finally { child.kill(); }
});

import { run } from "./ops.ts";

test("run nests under TRACEPARENT, hides argv, and records failing exits", async () => {
  const h = harness();
  let t = 0, ids = 0;
  const seen: Record<string, string | undefined>[] = [];
  const deps = { store: h.store, events: h.events, now: () => (t += 1e6), id: (n: number) => (++ids).toString(16).padStart(n * 2, "0"), exec: (_a: string[], env: Record<string, string | undefined>) => { seen.push(env); return seen.length === 1 ? 0 : 3; } };
  const outer = await run(deps, "outer", ["echo", "PRIVATE_CANARY"], {});
  assert.equal(outer.status, "ran");
  const child = await run(deps, "inner", ["false"], { TRACEPARENT: seen[0]!.TRACEPARENT });
  assert.equal(child.status === "ran" && child.exitCode, 3);
  const spans = load(h.store);
  assert.equal(spans[1]!.parentSpanId, spans[0]!.spanId);
  assert.equal(spans[1]!.traceId, spans[0]!.traceId);
  assert.equal(spans[1]!.status, "error");
  assert.doesNotMatch(JSON.stringify([spans, h.emitted]), /PRIVATE_CANARY/);
  assert.deepEqual(await run(deps, "x", [], {}), { status: "failed", reasonCode: "EMPTY_COMMAND" });
});

import { parseAxiomRows } from "./ops.ts";

test("axiom ndjson: zero, one, two rows, strings with braces, truncation", () => {
  assert.deepEqual(parseAxiomRows("[]\n"), []);
  assert.deepEqual(parseAxiomRows(""), []);
  assert.equal(parseAxiomRows('{"name":"a"}\n').length, 1);
  assert.equal(parseAxiomRows('{"name":"a"}\n{\n  "name": "b } \\" {"\n}\n').length, 2);
  assert.throws(() => parseAxiomRows('{"name":"a"'), /truncated/);
  assert.throws(() => parseAxiomRows("oops"), /unrecognized/);
});

test("ingest rejects spans readers cannot render, and a failed append is a resolved failure", async () => {
  const h = harness();
  const noIds = { resourceSpans: [{ scopeSpans: [{ spans: [{ name: "x", startTimeUnixNano: "1", endTimeUnixNano: "2" }] }] }] };
  assert.deepEqual(await ingest(h, Buffer.from(JSON.stringify(noIds))), { status: "rejected", reasonCode: "INVALID_SPAN" });
  assert.equal(load(h.store).length, 0);
  const dirStore = mkdtempSync(join(tmpdir(), "trace-cli-dir-")); // a directory is not appendable
  const r = await ingest({ ...h, store: dirStore }, Buffer.from(JSON.stringify(body)));
  assert.deepEqual(r, { status: "failed", reasonCode: "STORE_WRITE_FAILED" });
  assert.equal(h.emitted.at(-1)!.outcome, "failed");
  assert.doesNotMatch(JSON.stringify(h.emitted), /trace-cli-dir/);
});

test("baseline fails on an empty store", () => {
  const baseline = JSON.parse(readFileSync(new URL("./baseline.json", import.meta.url), "utf8"));
  assert.ok(assertSpans([], baseline).failures.length >= 3);
});

test("cli: run emits its event on stderr, serve refuses forwarding without a token, receiver survives a bad store", async () => {
  const store = join(mkdtempSync(join(tmpdir(), "trace-cli-")), "spans.jsonl");
  const bin = new URL("./trace-cli.ts", import.meta.url).pathname;
  const env = cleanEnv({ TRACE_CLI_STORE: store, AXIOM_TOKEN: "" });
  const ran = spawnSync("node", [bin, "run", "echoer", "--", "echo", "hello"], { env, encoding: "utf8" });
  assert.equal(ran.stdout, "hello\n");
  assert.match(ran.stderr, /"operation":"run.command".*"outcome":"succeeded"/);
  const fwd = spawnSync("node", [bin, "serve", "--forward-axiom", "ds"], { env, encoding: "utf8" });
  assert.equal(fwd.status, 2);
  assert.match(fwd.stderr, /AXIOM_TOKEN/);

  const dirStore = mkdtempSync(join(tmpdir(), "trace-cli-dir-"));
  const port = await new Promise<number>((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
  const child = spawn("node", [bin, "serve", "--port", String(port)], { env: { ...env, TRACE_CLI_STORE: dirStore }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise<void>((ok) => { let seen = ""; child.stderr.on("data", (c) => { seen += c; if (seen.includes("receiver on")) ok(); }); });
    const post = () => fetch(`http://127.0.0.1:${port}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post()).status, 500);
    assert.equal((await post()).status, 500); // still up
  } finally { child.kill(); }
});

test("axiom rows: trailing garbage and an unclosed array are rejected, arrays parse whole", () => {
  assert.throws(() => parseAxiomRows('{"name":"a"}\ngarbage'), /unrecognized/);
  assert.throws(() => parseAxiomRows('[{"name":"a"}'));
  assert.throws(() => parseAxiomRows('[1]'), /unrecognized/);
  assert.throws(() => parseAxiomRows('{"name":"a"}"extra"'), /unrecognized/);
  assert.throws(() => parseAxiomRows('{"name":"a"}}{'), /unrecognized/);
  assert.equal(parseAxiomRows('{"name":"a"}{"name":"b"}').length, 2);
  assert.equal(parseAxiomRows('[{"name":"a"},{"name":"b"}]').length, 2);
});

test("ingest rejects null and unformattable timestamps", async () => {
  const h = harness();
  const batch = (start: unknown, end: unknown) => Buffer.from(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "t", spanId: "s", name: "x", startTimeUnixNano: start, endTimeUnixNano: end }] }] }] }));
  for (const [a, b] of [[null, "2"], ["1", null], ["9".repeat(30), "9".repeat(30)], [undefined, undefined], ["  ", "2"], ["1", "\n"]]) {
    assert.deepEqual(await ingest(h, batch(a, b)), { status: "rejected", reasonCode: "INVALID_SPAN" });
  }
  assert.equal(load(h.store).length, 0);
  assert.equal((await ingest(h, batch("1700000000000000000", "1700000001000000000"))).status, "ingested");
});

test("run reports a store write failure with the command's exit code and an event", async () => {
  const h = harness();
  const dirStore = mkdtempSync(join(tmpdir(), "trace-cli-dir-"));
  const r = await run({ store: dirStore, events: h.events, exec: () => 0 }, "x", ["true"], {});
  assert.deepEqual(r, { status: "failed", reasonCode: "STORE_WRITE_FAILED", exitCode: 0 });
  assert.equal(h.emitted[0]!.outcome, "failed");
  assert.equal(h.emitted[0]!.context.reasonCode, "STORE_WRITE_FAILED");
  const bin = new URL("./trace-cli.ts", import.meta.url).pathname;
  const cli = spawnSync("node", [bin, "run", "x", "--", "true"], { env: cleanEnv({ TRACE_CLI_STORE: dirStore }), encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /"reasonCode":"STORE_WRITE_FAILED"/);
});

const span = (i: number, ms: number, status: "ok" | "error" = "ok") => ({ traceId: `t${i}`, spanId: `s${i}`, name: "step", startNs: i * 1e12, endNs: i * 1e12 + ms * 1e6, status, attributes: {} });

test("latency gate: a cold-start outlier does not fail, a sustained regression does, too few samples skip", () => {
  const gate = [{ name: "step", maxMedianMs: 1000, window: 5 }];
  const cold = [span(1, 6000), span(2, 800), span(3, 820), span(4, 790), span(5, 810)];
  assert.deepEqual(assertSpans(cold, gate), { failures: [], skipped: [] });
  const slow = [span(1, 800), span(2, 2000), span(3, 2100), span(4, 2200), span(5, 790)];
  assert.match(assertSpans(slow, gate).failures[0]!, /median 2000ms over the last 5 runs/);
  const few = assertSpans([span(1, 9999)], gate);
  assert.deepEqual(few.failures, []);
  assert.match(few.skipped[0]!, /needs 5 runs, have 1/);
});

test("noErrors looks at the recent window, so an old failure ages out", () => {
  const spans = [span(1, 10, "error"), ...[2, 3, 4, 5, 6].map((i) => span(i, 10))];
  assert.deepEqual(assertSpans(spans, [{ name: "step", noErrors: true, window: 5 }]).failures, []);
  assert.equal(assertSpans(spans, [{ name: "step", noErrors: true, window: 6 }]).failures.length, 1);
});

test("run does not block: two commands overlap", async () => {
  const h = harness();
  // deterministic: each command waits until BOTH have started. If run() serialized them, the second would never
  // start and the first would wait for the safety timeout, which is reported as a failure. No wall-clock bound.
  let started = 0, release!: () => void;
  const bothStarted = new Promise<void>((r) => (release = r));
  const exec = async () => {
    if (++started === 2) release();
    const gate = await Promise.race([bothStarted.then(() => "both"), new Promise((r) => setTimeout(() => r("timeout"), 5000))]);
    assert.equal(gate, "both", "the second command never started while the first was running: run() serialized them");
    return 0;
  };
  await Promise.all([run({ store: h.store, events: h.events, exec }, "a", ["x"], {}), run({ store: h.store, events: h.events, exec }, "b", ["x"], {})]);
  assert.equal(started, 2);
  assert.equal(load(h.store).length, 2);
});

// captured from a live Axiom OTel traces dataset (axiom query --format json) on 2026-12-01:
// NDJSON, duration_ns derived with tolong(duration), missing parent is null.
const realAxiom = [
  '{"_time":"2026-12-01T21:54:39.697927936Z","attributes.custom":{"seq":7},"duration_ns":120000000,"name":"e2e.root","parent_span_id":null,"service.name":"trace-cli-e2e","span_id":"a1a1a1a1a1a1a1a1","status.code":"OK","trace_id":"a21d000189078476296ef99135aa93d6"}',
  '{"_time":"2026-12-01T21:54:39.707927936Z","attributes.custom":{"cache.hit":true,"label":"ok"},"duration_ns":50000000,"name":"e2e.child","parent_span_id":"a1a1a1a1a1a1a1a1","service.name":"trace-cli-e2e","span_id":"b2b2b2b2b2b2b2b2","status.code":"ERROR","trace_id":"a21d000189078476296ef99135aa93d6"}',
].join("\n") + "\n";

test("pull imports real Axiom rows into a renderable trace", () => {
  const h = harness();
  const r = pull({ ...h, query: () => parseAxiomRows(realAxiom) }, "t", "1h");
  assert.deepEqual(r, { status: "pulled", spanCount: 2 });
  const out = tree(load(h.store), "a21d0001");
  assert.match(out, /^e2e\.root 120\.00ms \[trace-cli-e2e\] seq=7\n {2}e2e\.child 50\.00ms ERROR/);
});

test("pull fails instead of silently dropping rows it cannot read", () => {
  const h = harness();
  // Axiom's raw `duration` is a string like "120ms", which is what pull used to assume was a number
  const stringDuration = parseAxiomRows(realAxiom.replaceAll("duration_ns\":120000000", "duration\":\"120ms\""));
  const r = pull({ ...h, query: () => stringDuration }, "t", "1h");
  assert.deepEqual(r, { status: "failed", reasonCode: "ROWS_REJECTED" });
  assert.equal(load(h.store).length, 0, "nothing stored from a partial import");
  assert.equal(h.emitted.at(-1)!.outcome, "failed");
  assert.equal(h.emitted.at(-1)!.context.missingCount, 1);
});

import { MAX_EXPORT_INPUT_BYTES, axiomOrigin, buildAttributes, exportSpans, exporterFromEnv, otlpExporter, toOtlp, tokenFilePath, withoutTraceCredentials, BUILD_TRACES_DATASET } from "./ops.ts";

test("toOtlp is the inverse of parseOtlp, including 19-digit nanosecond timestamps", () => {
  const span = { traceId: "a".repeat(32), spanId: "b".repeat(16), parentSpanId: "c".repeat(16), name: "step", service: "trace-cli", startNs: 1796162079697927936, endNs: 1796162079817927936, status: "error" as const, attributes: { exitCode: 1, mode: "parallel", "cache.hit": true, ratio: 0.5 } };
  const [back] = parseOtlp(toOtlp(span));
  assert.equal(back!.traceId, span.traceId);
  assert.equal(back!.parentSpanId, span.parentSpanId);
  assert.equal(back!.status, "error");
  assert.equal(back!.service, "trace-cli");
  assert.deepEqual(back!.attributes, span.attributes);
  assert.ok(Math.abs(back!.endNs - back!.startNs - 120e6) < 1e4);
  assert.equal(typeof toOtlp(span).resourceSpans[0]!.scopeSpans[0]!.spans[0]!.startTimeUnixNano, "string");
  assert.equal(parseOtlp(toOtlp({ ...span, parentSpanId: undefined }))[0]!.parentSpanId, undefined);
});

test("otlpExporter reads the standard env vars and is absent without them", () => {
  assert.equal(otlpExporter({}), undefined);
  assert.equal(typeof otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318/" }), "function");
  assert.equal(typeof otlpExporter({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://x/v1/traces" }), "function");
});

test("otlpExporter posts the span to <endpoint>/v1/traces and surfaces a rejection", async () => {
  const got: { url?: string; type?: string; body?: string }[] = [];
  const port = await new Promise<number>((ok) => {
    const s = createHttpServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got.push({ url: req.url, type: req.headers["content-type"], body: b }); res.writeHead(got.length === 1 ? 200 : 503).end("{}"); }); });
    s.listen(0, "127.0.0.1", () => { servers.push(s); ok((s.address() as AddressInfo).port); });
  });
  const span = { traceId: "d".repeat(32), spanId: "e".repeat(16), name: "x", startNs: 1e18, endNs: 1e18 + 5e6, status: "ok" as const, attributes: {} };
  const send = otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` })!;
  await send(span);
  assert.equal(got[0]!.url, "/v1/traces");
  assert.equal(got[0]!.type, "application/json");
  assert.equal(parseOtlp(JSON.parse(got[0]!.body!))[0]!.traceId, span.traceId);
  await assert.rejects(send(span), /collector rejected/);
});

test("run keeps the local span and the command's exit code when the collector is down, and says so", async () => {
  const h = harness();
  const exporter = otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" }, 300)!;
  const t0 = Date.now();
  const r = await run({ store: h.store, events: h.events, exec: () => 0, export: exporter }, "x", ["true"], {});
  assert.ok(Date.now() - t0 < 5000, "a dead collector is bounded by the exporter timeout (300ms here), it must not stall the timed command");
  assert.equal(r.status === "ran" && r.exitCode, 0);
  assert.equal(load(h.store).length, 1);
  const e = h.emitted[0]!;
  assert.equal(e.outcome, "degraded");
  assert.equal(e.context.reasonCode, "EXPORT_FAILED");
  assert.equal(e.context.traceId, (r as { traceId: string }).traceId);
  assert.doesNotMatch(JSON.stringify(e), /127\.0\.0\.1/);
});

test("run's event carries the span's traceId, so event and span join", async () => {
  const h = harness();
  const r = await run({ store: h.store, events: h.events, exec: () => 3 }, "x", ["false"], {});
  assert.equal(h.emitted[0]!.context.traceId, (r as { traceId: string }).traceId);
  assert.equal(h.emitted[0]!.outcome, "failed");
});

test("S14: the CLI fixtures pass whatever collector the host has configured", () => {
  const store = join(mkdtempSync(join(tmpdir(), "trace-cli-")), "spans.jsonl");
  const r = spawnSync("node", [new URL("./trace-cli.ts", import.meta.url).pathname, "run", "x", "--", "true"], { env: cleanEnv({ TRACE_CLI_STORE: store }), encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /"outcome":"succeeded"/, "a dead host collector must not turn this into degraded");
});

test("S16: deferExport returns once the span is stored; settled covers the export and the event", async () => {
  const h = harness();
  let finishExport!: () => void;
  const pendingExport = () => new Promise<void>((r) => (finishExport = r));
  // run() must come back while the export is still pending; if it waited, this race would time out instead of hanging the suite.
  const winner = await Promise.race([
    run({ store: h.store, events: h.events, exec: () => 0, export: pendingExport, deferExport: true }, "x", ["true"], {}),
    new Promise<"stalled">((r) => setTimeout(() => r("stalled"), 5000)),
  ]);
  assert.notEqual(winner, "stalled", "run() must not wait for the export");
  const r = winner as { settled: Promise<void> };
  assert.equal(h.emitted.length, 0, "the completion event waits for the export outcome");
  assert.equal(load(h.store).length, 1, "the span is stored before the export finishes");
  finishExport();
  await r.settled;
  assert.equal(h.emitted.length, 1);
  assert.equal(h.emitted[0]!.outcome, "succeeded");
});

const listen = (handler: (req: IncomingMessage, res: ServerResponse) => void) => new Promise<number>((ok) => {
  const s = createHttpServer(handler);
  s.listen(0, "127.0.0.1", () => { servers.push(s); ok((s.address() as AddressInfo).port); });
});
const probeSpan = { traceId: "a".repeat(32), spanId: "b".repeat(16), name: "x", startNs: 1e18, endNs: 1e18 + 1, status: "ok" as const, attributes: {} };

test("S17: HTTP 200 with partialSuccess.rejectedSpans is an export failure", async () => {
  const port = await listen((req, res) => { req.resume(); req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ partialSuccess: { rejectedSpans: "1", errorMessage: "PRIVATE_CANARY" } }))); });
  const h = harness();
  const exporter = otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` })!;
  await assert.rejects(exporter(probeSpan), /rejected spans/);
  await run({ store: h.store, events: h.events, exec: () => 0, export: exporter }, "x", ["true"], {});
  assert.equal(h.emitted[0]!.outcome, "degraded");
  assert.equal(h.emitted[0]!.context.reasonCode, "EXPORT_PARTIAL");
  assert.doesNotMatch(JSON.stringify(h.emitted), /PRIVATE_CANARY/);
});

test("S17: an empty 200 body and rejectedSpans 0 are success", async () => {
  for (const body of ["", "{}", '{"partialSuccess":{}}', '{"partialSuccess":{"rejectedSpans":"0"}}']) {
    const port = await listen((req, res) => { req.resume(); req.on("end", () => res.writeHead(200).end(body)); });
    await otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` })!(probeSpan);
  }
});

test("S18: a failing command still reports that its export failed", async () => {
  const h = harness();
  const exporter = otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" }, 300)!;
  const r = await run({ store: h.store, events: h.events, exec: () => 7, export: exporter }, "x", ["false"], {});
  assert.equal(r.status === "ran" && r.exitCode, 7);
  assert.equal(load(h.store).length, 1);
  assert.equal(h.emitted[0]!.outcome, "failed");
  assert.equal(h.emitted[0]!.context.reasonCode, "EXPORT_FAILED");
  assert.equal(h.emitted[0]!.context.statusCode, 7);
});

test("S19: the event names its own span, so parallel steps in one trace stay distinguishable", async () => {
  const h = harness();
  const [a, b] = await Promise.all([
    run({ store: h.store, events: h.events, exec: () => 0 }, "a", ["x"], {}),
    run({ store: h.store, events: h.events, exec: () => 0 }, "b", ["x"], {}),
  ]);
  const ids = h.emitted.map((e) => e.context.spanId).sort();
  assert.deepEqual(ids, [(a as { spanId: string }).spanId, (b as { spanId: string }).spanId].sort());
  assert.ok(h.emitted.every((e) => /^[0-9a-f]{16}$/.test(String(e.context.spanId))));
});

test("S20: on a startNs tie the span stored later wins the window", () => {
  const a = { ...span(1, 10, "ok"), startNs: 5e12, spanId: "old" };
  const b = { ...span(2, 10, "error"), startNs: 5e12, spanId: "new" };
  assert.equal(assertSpans([a, b], [{ name: "step", noErrors: true, window: 1 }]).failures.length, 1, "the later error is the one inside the window");
  assert.equal(assertSpans([b, a], [{ name: "step", noErrors: true, window: 1 }]).failures.length, 0, "and the later ok replaces it");
});

test("S21: a window or minSamples that would silently disable a gate is a failure", () => {
  const spans = [span(1, 10), span(2, 10)];
  for (const bad of [{ window: 0 }, { window: 1.5 }, { window: -1 }, { window: 3, minSamples: 4 }, { window: 3, minSamples: 0 }]) {
    const r = assertSpans(spans, [{ name: "step", noErrors: true, maxMedianMs: 1, ...bad }]);
    assert.equal(r.failures.length, 1, JSON.stringify(bad));
    assert.match(r.failures[0]!, /invalid window/);
  }
  assert.deepEqual(assertSpans(spans, [{ name: "step", maxMedianMs: 1000, window: 3, minSamples: 2 }]), { failures: [], skipped: [] });
});

test("S24: a collector that sends 200 and stalls mid-body is an export failure, not success", async () => {
  const port = await listen((req, res) => { req.resume(); req.on("end", () => { res.writeHead(200, { "content-length": "100" }); res.write('{"par'); /* never ends */ }); });
  const h = harness();
  const exporter = otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` }, 300)!;
  await assert.rejects(exporter(probeSpan));
  await run({ store: h.store, events: h.events, exec: () => 0, export: exporter }, "x", ["true"], {});
  assert.equal(h.emitted[0]!.outcome, "degraded");
  assert.equal(h.emitted[0]!.context.reasonCode, "EXPORT_FAILED");
});

test("S26: a collector response is read with a cap, and the stream is cancelled past it", async () => {
  const total = 64 * 1024 * 1024;
  let sent = 0;
  const port = await listen((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      const chunk = Buffer.alloc(64 * 1024, 32);
      const pump = () => { while (sent < total) { sent += chunk.length; if (!res.write(chunk)) return void res.once("drain", pump); } res.end(); };
      res.on("close", () => { sent = total; }); // client went away: stop
      pump();
    });
  });
  const exporter = otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` }, 1500)!;
  await assert.rejects(exporter(probeSpan), /too large/);
  assert.ok(sent < total, "the exporter must stop reading instead of buffering the whole body");
});

test("S25: an exporter that rejects with null or undefined still yields a completion event, in both modes", async () => {
  for (const reason of [null, undefined, 0, "", "boom", { code: 7 }]) {
    for (const deferExport of [false, true]) {
      const h = harness();
      const r = await run({ store: h.store, events: h.events, exec: () => 0, export: () => Promise.reject(reason), deferExport }, "x", ["true"], {});
      await (r as { settled: Promise<void> }).settled; // must resolve, never reject
      assert.equal(h.emitted.length, 1, `reason ${JSON.stringify(reason)} deferExport=${deferExport}`);
      assert.equal(h.emitted[0]!.outcome, "degraded", `reason ${JSON.stringify(reason)} is a failure even when falsy`);
      assert.equal(h.emitted[0]!.context.reasonCode, "EXPORT_FAILED");
    }
  }
});

test("S27: a duplicated span counts at its latest stored position for the tie-break", () => {
  const store = join(mkdtempSync(join(tmpdir(), "trace-cli-")), "spans.jsonl");
  const A = { ...span(1, 10, "error"), startNs: 5e12, traceId: "tA", spanId: "sA" };
  const B = { ...span(2, 10, "ok"), startNs: 5e12, traceId: "tB", spanId: "sB" };
  append(store, [A]); append(store, [B]); append(store, [A]);
  const r = assertSpans(load(store), [{ name: "step", noErrors: true, window: 1 }]);
  assert.equal(r.failures.length, 1, "A was stored last, so the one-span window is A (error)");
});

test("S28: an explicit null window or minSamples fails validation instead of taking the default", () => {
  const spans = [span(1, 10), span(2, 10)];
  for (const bad of [{ window: null }, { minSamples: null }]) {
    const r = assertSpans(spans, [{ name: "step", noErrors: true, ...(bad as object) } as never]);
    assert.equal(r.failures.length, 1, JSON.stringify(bad));
    assert.match(r.failures[0]!, /invalid window/);
  }
});

test("S29: an exporter that rejects with hostile getters still yields exactly one completion event", async () => {
  const hostile = [
    Object.defineProperty({}, "code", { get() { throw new Error("PRIVATE_CANARY code getter"); } }),
    { code: "X", get cause() { return Object.defineProperty({}, "code", { get() { throw new Error("PRIVATE_CANARY cause getter"); } }); } },
    new Proxy({}, { get() { throw new Error("PRIVATE_CANARY proxy"); } }),
  ];
  for (const reason of hostile) {
    for (const deferExport of [false, true]) {
      const h = harness();
      const r = await run({ store: h.store, events: h.events, exec: () => 0, export: () => Promise.reject(reason), deferExport }, "x", ["true"], {});
      await (r as { settled: Promise<void> }).settled;
      assert.equal(h.emitted.length, 1, `deferExport=${deferExport}`);
      assert.equal(h.emitted[0]!.outcome, "degraded");
      assert.equal(h.emitted[0]!.context.reasonCode, "EXPORT_FAILED");
      assert.doesNotMatch(JSON.stringify(h.emitted), /PRIVATE_CANARY/);
    }
  }
});

test("S30: a truncated gzip response is an export failure, not success", async () => {
  const full = gzipSync(JSON.stringify({ partialSuccess: { rejectedSpans: "1" } }));
  const truncated = full.subarray(0, Math.floor(full.length / 2));
  const port = await listen((req, res) => { req.resume(); req.on("end", () => res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip", "content-length": String(truncated.length) }).end(truncated)); });
  const h = harness();
  const exporter = otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` }, 500)!;
  await assert.rejects(exporter(probeSpan));
  await run({ store: h.store, events: h.events, exec: () => 0, export: exporter }, "x", ["true"], {});
  assert.equal(h.emitted[0]!.outcome, "degraded");
});

test("S30: the exporter asks for an uncompressed response", async () => {
  let seen: string | string[] | undefined;
  const port = await listen((req, res) => { seen = req.headers["accept-encoding"]; req.resume(); req.on("end", () => res.writeHead(200).end("{}")); });
  await otlpExporter({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` })!(probeSpan);
  assert.equal(seen, "identity");
});

const TOKEN = "xaat-00000000-0000-0000-0000-000000000000";


/** An injected transport: Axiom is never reached, and the bearer can never go to a real listener. */
function fakeFetch() {
  const got: { url: string; body: string; headers: Record<string, string> }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    got.push({ url: String(url), body: String(init?.body ?? ""), headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])) });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  return { got, impl };
}

async function capture() {
  const got: { url?: string; headers: Record<string, string | string[] | undefined> }[] = [];
  const port = await listen((req, res) => { req.resume(); req.on("end", () => { got.push({ url: req.url, headers: req.headers }); res.writeHead(200).end("{}"); }); });
  return { got, port };
}

test("build-traces: AXIOM_TRACES_TOKEN + dataset send to Axiom's traces endpoint with the dataset header", async () => {
  const { got, impl } = fakeFetch();
  await otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl)!(probeSpan);
  assert.equal(got[0]!.url, "https://api.axiom.co/v1/traces");
  assert.equal(got[0]!.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(got[0]!.headers["x-axiom-dataset"], "build-traces");
});

test("build-traces: Axiom credentials win over a generic collector, so build spans never land in the host dataset", async () => {
  const { got, impl } = fakeFetch();
  await otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces", OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" }, 1500, impl)!(probeSpan);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.url, "https://api.axiom.co/v1/traces", "went to Axiom, not the collector");
});

test("build-traces: an explicit OTEL traces endpoint still wins, and a malformed token or dataset disables export instead of building a header", () => {
  assert.equal(typeof otlpExporter({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://x/v1/traces", AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "d" }), "function");
  for (const bad of [{ AXIOM_TRACES_TOKEN: "tok en", AXIOM_TRACES_DATASET: "d" }, { AXIOM_TRACES_TOKEN: "a\nb", AXIOM_TRACES_DATASET: "d" }, { AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "../x" }, { AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "a b" }]) {
    assert.equal(otlpExporter(bad), undefined, JSON.stringify(bad));
  }
});

test("build-traces: a user-written token file selects the build-traces dataset; no file, no export", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trace-cli-xdg-"));
  assert.equal(exporterFromEnv({ XDG_CONFIG_HOME: dir }), undefined, "no file, no export");
  const file = tokenFilePath({ XDG_CONFIG_HOME: dir });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${TOKEN}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  const { got, impl } = fakeFetch();
  await exporterFromEnv({ XDG_CONFIG_HOME: dir }, impl)!(probeSpan);
  assert.equal(got[0]!.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(got[0]!.headers["x-axiom-dataset"], BUILD_TRACES_DATASET);
  writeFileSync(file, "\n");
  assert.equal(exporterFromEnv({ XDG_CONFIG_HOME: dir }), undefined, "an empty file is not a token");
});

test("build-traces: the timed command never inherits the export credentials, though the exporter itself uses them", async () => {
  assert.deepEqual(withoutTraceCredentials({ PATH: "/bin", AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces", KEEP: "1" }), { PATH: "/bin", KEEP: "1" });
  // 1. the real CLI: the credentials are added AFTER cleanEnv, which strips them. AXIOM_URL points at loopback, which the exporter
  //    refuses, so nothing is sent anywhere; the timed child must still see neither variable.
  const store = join(mkdtempSync(join(tmpdir(), "trace-cli-")), "spans.jsonl");
  const bin = new URL("./trace-cli.ts", import.meta.url).pathname;
  const childEnv = { ...cleanEnv({ TRACE_CLI_STORE: store }), AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces", AXIOM_URL: "http://127.0.0.1:9" };
  const r = spawnSync("node", [bin, "run", "x", "--", "bash", "-c", 'printf "%s|%s" "${AXIOM_TRACES_TOKEN-unset}" "${AXIOM_TRACES_DATASET-unset}"'], { env: childEnv, encoding: "utf8" });
  assert.equal(r.stdout, "unset|unset", "the timed command must not see the credentials");
  assert.doesNotMatch(r.stderr, new RegExp(TOKEN), "and the token must not reach the event stream");
  // 2. the exporter itself does get them (injected transport).
  const { got, impl } = fakeFetch();
  await otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl)!(probeSpan);
  assert.equal(got[0]!.headers.authorization, `Bearer ${TOKEN}`);
});

test("S32: the git lookup for git.sha does not inherit the token", () => {
  const dir = mkdtempSync(join(tmpdir(), "trace-cli-git-"));
  const bin = join(dir, "bin"); mkdirSync(bin);
  const probe = join(dir, "seen");
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s' "\${AXIOM_TRACES_TOKEN-unset}" > ${probe}\nexit 1\n`, { mode: 0o755 });
  buildAttributes({ PATH: `${bin}:${process.env.PATH}`, AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, dir);
  assert.equal(readFileSync(probe, "utf8"), "unset");
});

test("S33/S38: the token is only ever sent to https on an axiom.co host, never to loopback or anything else", () => {
  const ok = [undefined, "https://api.axiom.co", "https://eu-central-1.aws.edge.axiom.co", "https://AXIOM.co/"];
  for (const u of ok) assert.ok(axiomOrigin(u), String(u));
  const bad = ["http://127.0.0.1:4318", "http://localhost:9", "http://[::1]:1", "https://127.0.0.1", "https://evil.example", "http://api.axiom.co", "https://api.axiom.co.evil.com", "https://evilaxiom.co", "https://user:pw@api.axiom.co", "https://api.axiom.co:8443", "https://api.axiom.co/some/path", "https://api.axiom.co/?x=1", "ftp://api.axiom.co", "not a url", "https://127.0.0.1.evil.com", "https://api.axiom.co."];
  for (const u of bad) assert.equal(axiomOrigin(u), undefined, u);
  for (const u of ["https://evil.example", "http://127.0.0.1:4318"]) {
    assert.equal(otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces", AXIOM_URL: u }), undefined, `${u}: a hostile or stale AXIOM_URL disables export, it never receives the token`);
  }
});

test("S34: in CI an empty secret never falls through to a token file, and a file is read outside CI", () => {
  const dir = mkdtempSync(join(tmpdir(), "trace-cli-xdg-"));
  const file = tokenFilePath({ XDG_CONFIG_HOME: dir });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, TOKEN, { mode: 0o600 }); chmodSync(file, 0o600);
  assert.equal(typeof exporterFromEnv({ XDG_CONFIG_HOME: dir }), "function", "control: the file works locally");
  for (const ci of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
    assert.equal(exporterFromEnv({ XDG_CONFIG_HOME: dir, AXIOM_TRACES_TOKEN: "", AXIOM_TRACES_DATASET: "build-traces", ...ci }), undefined, JSON.stringify(ci));
  }
});

test("S35: a file-backed token always targets build-traces, whatever AXIOM_TRACES_DATASET says", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trace-cli-xdg-"));
  const file = tokenFilePath({ XDG_CONFIG_HOME: dir });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, TOKEN, { mode: 0o600 }); chmodSync(file, 0o600);
  const { got, impl } = fakeFetch();
  await exporterFromEnv({ XDG_CONFIG_HOME: dir, AXIOM_TRACES_DATASET: "papertrail-traces" }, impl)!(probeSpan);
  assert.equal(got[0]!.headers["x-axiom-dataset"], BUILD_TRACES_DATASET);
});

test("S36: a token file that is a symlink, too open, a directory, a FIFO, oversized, or garbled is ignored and never throws", () => {
  const mk = () => { const d = mkdtempSync(join(tmpdir(), "trace-cli-xdg-")); const f = tokenFilePath({ XDG_CONFIG_HOME: d }); mkdirSync(dirname(f), { recursive: true }); return { d, f }; };
  const env = (d: string) => ({ XDG_CONFIG_HOME: d });
  { const { d, f } = mk(); writeFileSync(f, TOKEN, { mode: 0o644 }); chmodSync(f, 0o644); assert.equal(exporterFromEnv(env(d)), undefined, "group/world readable"); }
  { const { d, f } = mk(); const real = join(d, "real"); writeFileSync(real, TOKEN, { mode: 0o600 }); chmodSync(real, 0o600); symlinkSync(real, f); assert.equal(exporterFromEnv(env(d)), undefined, "symlink"); }
  { const { d, f } = mk(); mkdirSync(f); assert.equal(exporterFromEnv(env(d)), undefined, "directory"); }
  { const { d, f } = mk(); assert.equal(spawnSync("mkfifo", [f]).status, 0); assert.equal(exporterFromEnv(env(d)), undefined, "fifo must not block"); }
  { const { d, f } = mk(); writeFileSync(f, "x".repeat(5000), { mode: 0o600 }); chmodSync(f, 0o600); assert.equal(exporterFromEnv(env(d)), undefined, "oversized"); }
  { const { d, f } = mk(); writeFileSync(f, "tok\nen: x", { mode: 0o600 }); chmodSync(f, 0o600); assert.equal(exporterFromEnv(env(d)), undefined, "newline in the middle of a token"); }
  { const { d, f } = mk(); writeFileSync(f, TOKEN, { mode: 0o600 }); chmodSync(f, 0o600); assert.equal(typeof exporterFromEnv(env(d)), "function", "control: a private regular file works"); }
});

test("build attributes: runner defaults to local, TRACE_CLI_RUNNER and GITHUB_SHA are honored, a bad sha is dropped", () => {
  const sha = "a".repeat(40);
  assert.deepEqual(buildAttributes({ TRACE_CLI_RUNNER: "depot-macos", GITHUB_SHA: sha }, "/nonexistent"), { runner: "depot-macos", "git.sha": sha });
  assert.equal(buildAttributes({}, "/nonexistent").runner, "local");
  assert.equal("git.sha" in buildAttributes({ GITHUB_SHA: "not-a-sha" }, "/nonexistent"), false);
});

const sampleSpan = (i: number, over: Record<string, unknown> = {}) => ({ traceId: "a".repeat(32), spanId: i.toString(16).padStart(16, "0"), name: "step", service: "trace-cli", startNs: 1e18, endNs: 1e18 + 5e6, status: "ok", attributes: { runner: "depot-linux" }, ...over });
const b64 = (spans: unknown[]) => Buffer.from(spans.map((s) => JSON.stringify(s)).join("\n") + "\n").toString("base64");

test("S39: export-spans exports recorded spans with the token, and the CLI path reads them from stdin", async () => {
  const h = harness();
  const { got, impl } = fakeFetch();
  const exporter = otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl);
  const r = await exportSpans({ events: h.events, export: exporter }, b64([sampleSpan(1), sampleSpan(2), sampleSpan(1)]));
  assert.deepEqual(r, { status: "exported", spanCount: 2 }, "a repeated span id is exported once");
  assert.equal(got.length, 2);
  assert.equal(h.emitted[0]!.operation, "export.spans");
  assert.equal(h.emitted[0]!.outcome, "succeeded");
  assert.doesNotMatch(JSON.stringify(h.emitted), /depot-linux|step|xaat-/, "no span content or token in the event");
  // the real CLI, reading stdin, with no usable exporter: nothing is sent, and the step does not fail
  const cli = spawnSync("node", [new URL("./trace-cli.ts", import.meta.url).pathname, "export-spans"], { env: cleanEnv(), input: b64([sampleSpan(1)]), encoding: "utf8" });
  assert.equal(cli.status, 0);
  assert.match(cli.stderr, /"reasonCode":"NO_EXPORTER"/);
});

test("S39: export-spans treats its input as untrusted: bad base64, bad JSON, a bad span, too many spans, oversized lines all reject the whole batch", async () => {
  const h = harness();
  const { got, impl } = fakeFetch();
  const exporter = otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl);
  const bad = [
    "not base64!!",
    Buffer.from("{nope\n").toString("base64"),
    b64([sampleSpan(1), { ...sampleSpan(2), traceId: "short" }]),
    b64([sampleSpan(1), { ...sampleSpan(2), spanId: "ZZZZZZZZZZZZZZZZ" }]),
    b64([sampleSpan(1), { ...sampleSpan(2), startNs: null }]),
    b64([sampleSpan(1), { ...sampleSpan(2), attributes: null }]),
    b64(Array.from({ length: 201 }, (_, i) => sampleSpan(i + 1))),
    b64([sampleSpan(1, { name: "x".repeat(20_000) })]),
  ];
  for (const input of bad) {
    const r = await exportSpans({ events: h.events, export: exporter }, input);
    assert.deepEqual(r, { status: "rejected", reasonCode: "INVALID_INPUT" });
  }
  assert.equal(got.length, 0, "a rejected batch exports nothing, not even its valid prefix");
  assert.ok(h.emitted.every((e) => e.outcome === "failed"));
});

test("S39: export-spans skips empty input, and reports a failing export as degraded, never as a thrown error", async () => {
  const h = harness();
  assert.deepEqual(await exportSpans({ events: h.events, export: () => Promise.resolve() }, ""), { status: "skipped", reasonCode: "NO_SPANS", spanCount: 0 });
  assert.deepEqual(await exportSpans({ events: h.events, export: () => Promise.resolve() }, b64([])), { status: "skipped", reasonCode: "NO_SPANS", spanCount: 0 });
  const r = await exportSpans({ events: h.events, export: () => Promise.reject(new Error("PRIVATE_CANARY")) }, b64([sampleSpan(1), sampleSpan(2)]));
  assert.deepEqual(r, { status: "degraded", reasonCode: "EXPORT_FAILED", spanCount: 2, failedCount: 2 });
  assert.equal(h.emitted.at(-1)!.outcome, "degraded");
  assert.doesNotMatch(JSON.stringify(h.emitted), /PRIVATE_CANARY/);
});

test("S43: export-spans rejects the whole batch before sending anything when a later span would break OTLP", async () => {
  const h = harness();
  const { got, impl } = fakeFetch();
  const exporter = otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl);
  const bad: Record<string, unknown>[] = [
    { traceId: "0".repeat(32) }, { spanId: "0".repeat(16) }, { parentSpanId: "nothex!!nothex!!" }, { parentSpanId: "0".repeat(16) },
    { startNs: 1.9e19, endNs: 2e19 }, { startNs: -1 }, { startNs: 5e18, endNs: 1e18 }, { name: "" }, { name: "x".repeat(300) },
    { status: "weird" }, { service: 5 }, { attributes: { k: { nested: 1 } } }, { attributes: null }, { attributes: [1, 2] }, { attributes: { k: "v".repeat(2000) } },
    { attributes: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i])) },
  ];
  for (const over of bad) {
    const r = await exportSpans({ events: h.events, export: exporter }, b64([sampleSpan(1), sampleSpan(2, over)]));
    assert.deepEqual(r, { status: "rejected", reasonCode: "INVALID_INPUT" }, JSON.stringify(over));
  }
  assert.equal(got.length, 0, "no valid prefix may be exported from a rejected batch");
  // the line cap is bytes, not UTF-16 units: 6 attributes of 1000 euro signs are 6000 UTF-16 units but 18000 bytes.
  const euro = "\u20ac".repeat(1000);
  const wide = await exportSpans({ events: h.events, export: exporter }, b64([sampleSpan(1, { attributes: { a: euro, b: euro, c: euro, d: euro, e: euro, f: euro } })]));
  assert.equal(wide.status, "rejected");
});

test("S44: export-spans accepts only canonical base64 within the byte cap, and the CLI refuses oversized stdin without buffering it", async () => {
  const h = harness();
  const good = b64([sampleSpan(1)]);
  assert.equal((await exportSpans({ events: h.events }, good)).status, "skipped", "control: valid input parses (no exporter configured)");
  for (const bad of [good.slice(0, -1), good.slice(0, -2), good + "A", "QUJDQ", good.replace(/=+$/, "") + "=="]) {
    assert.equal((await exportSpans({ events: h.events }, bad)).status, "rejected", bad.slice(-8));
  }
  assert.equal((await exportSpans({ events: h.events }, "A".repeat(MAX_EXPORT_INPUT_BYTES + 4))).status, "rejected");
  const cli = spawnSync("node", [new URL("./trace-cli.ts", import.meta.url).pathname, "export-spans"], { env: cleanEnv(), input: "A".repeat(MAX_EXPORT_INPUT_BYTES * 4), encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /rejected \(INVALID_INPUT\)/);
});

test("S42: the cap fits inside one Linux environment variable, and the publish step enforces it", () => {
  assert.ok(MAX_EXPORT_INPUT_BYTES + "SPANS=".length + 1 <= 128 * 1024, "MAX_ARG_STRLEN is 131072 bytes");
  for (const f of ["module-tests", "module-tests-macos", "repo-checks"]) {
    const yml = readFileSync(new URL(`../../.depot/workflows/${f}.yml`, import.meta.url), "utf8");
    assert.match(yml, /\$\{#spans\}" -gt 98304/, `${f}: publish step enforces the same 96 KiB cap`);
    assert.match(yml, /environment: build-traces-export/, `${f}: the export job runs in the secret's environment`);
    assert.equal((yml.match(/AXIOM_TRACES_TOKEN/g) ?? []).length, 1, `${f}: the token is mapped in exactly one place`);
    const exportJob = yml.slice(yml.indexOf("  export-spans:"));
    assert.match(exportJob, /AXIOM_TRACES_TOKEN: \$\{\{ secrets\.AXIOM_BUILD_TRACES_TOKEN \}\}/, `${f}: and that place is the export job`);
    assert.doesNotMatch(yml.slice(0, yml.indexOf("  export-spans:")), /AXIOM_|secrets\./, `${f}: nothing before the export job mentions secrets`);
  }
});

test("S45: timestamps are checked on the rounded value, in range for uint64, before anything is sent", async () => {
  const h = harness();
  const { got, impl } = fakeFetch();
  const exporter = otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl);
  // 2 ** 64 is the first value that does NOT fit; the literal 18446744073709551615 rounds up to it, so `n > literal` accepted it.
  for (const over of [{ startNs: 1e18, endNs: 2 ** 64 }, { startNs: 0.25, endNs: 1 }, { startNs: 0.4, endNs: 0.45 }, { startNs: 2 ** 64, endNs: 2 ** 64 }]) {
    const r = await exportSpans({ events: h.events, export: exporter }, b64([sampleSpan(1), sampleSpan(2, over)]));
    assert.deepEqual(r, { status: "rejected", reasonCode: "INVALID_INPUT" }, JSON.stringify(over));
  }
  assert.equal(got.length, 0, "no valid prefix was sent");
  // and the largest value that does fit is accepted and serialized exactly
  const r = await exportSpans({ events: h.events, export: exporter }, b64([sampleSpan(1, { startNs: 1e18, endNs: 2 ** 64 - 2048 })]));
  assert.equal(r.status, "exported");
  assert.match(got[0]!.body, /"endTimeUnixNano":"18446744073709549568"/);
});

test("S46: integer attributes serialize exactly as int64 strings, and out-of-range integers become doubles instead of wrong integers", async () => {
  const attr = (v: number) => (toOtlp({ ...sampleSpan(1), attributes: { n: v } } as never).resourceSpans[0]!.scopeSpans[0]!.spans[0]!.attributes[0]!.value) as Record<string, unknown>;
  assert.deepEqual(attr(2 ** 62), { intValue: "4611686018427387904" }, "String(2**62) is 4611686018427388000, which is not the number");
  assert.deepEqual(attr(-(2 ** 63)), { intValue: "-9223372036854775808" });
  assert.deepEqual(attr(7), { intValue: "7" });
  assert.deepEqual(attr(0.5), { doubleValue: 0.5 });
  assert.deepEqual(attr(2 ** 63), { doubleValue: 2 ** 63 }, "does not fit int64: sent as a double, never as a rounded integer");
  assert.deepEqual(attr(1e300), { doubleValue: 1e300 });
  const h = harness();
  const { got, impl } = fakeFetch();
  const r = await exportSpans({ events: h.events, export: otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl) }, b64([sampleSpan(1, { attributes: { a: 2 ** 63, b: 2 ** 62 } })]));
  assert.equal(r.status, "exported");
  assert.doesNotMatch(got[0]!.body, /"intValue":"9223372036854776000"/, "never as a rounded integer string");
  assert.match(got[0]!.body, /"doubleValue":9223372036854776000/, "as a double");
  assert.match(got[0]!.body, /"intValue":"4611686018427387904"/);
});

test("S47: malformed UTF-8 and lone surrogates reject the whole batch before anything is sent", async () => {
  const h = harness();
  const { got, impl } = fakeFetch();
  const exporter = otlpExporter({ AXIOM_TRACES_TOKEN: TOKEN, AXIOM_TRACES_DATASET: "build-traces" }, 1500, impl);
  const good = JSON.stringify(sampleSpan(1));
  const invalidUtf8 = Buffer.concat([Buffer.from(`${good}\n{"traceId":"`), Buffer.from([0xff, 0xfe]), Buffer.from('"}\n')]).toString("base64");
  const surrogate = (field: string) => {
    const s = JSON.stringify(sampleSpan(2)).replace(field === "name" ? '"name":"step"' : '"runner"', field === "name" ? '"name":"\\ud800"' : '"run\\udc00ner"');
    return Buffer.from(`${good}\n${s}\n`).toString("base64");
  };
  const inputs = [invalidUtf8, surrogate("name"), surrogate("key"), Buffer.from(`${good}\n${JSON.stringify(sampleSpan(2, { attributes: { k: "ok" } })).replace('"ok"', '"x\\ud83dy"')}\n`).toString("base64")];
  for (const input of inputs) assert.deepEqual(await exportSpans({ events: h.events, export: exporter }, input), { status: "rejected", reasonCode: "INVALID_INPUT" });
  assert.equal(got.length, 0);
  // a valid surrogate PAIR (an emoji) is fine
  const r = await exportSpans({ events: h.events, export: exporter }, b64([sampleSpan(1, { name: "build \u{1F680}" })]));
  assert.equal(r.status, "exported");
});
