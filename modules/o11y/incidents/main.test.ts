import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Axiom, DISK_KINDS } from "./axiom.ts";
import { IncidentStore } from "./state.ts";
import { main } from "./main.ts";
import { createEventLogger, type ServiceEvent } from "../../service-events/events.ts";

test("evaluation completion carries outcome, timing and counts without credentials or raw errors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "incident-events-"));
  const previous = process.exitCode;
  try {
    const rulesPath = join(directory, "rules.json");
    await writeFile(rulesPath, "[]");
    const database = join(directory, "incidents.sqlite");
    new IncidentStore(database).close();
    const config = { disks: {}, rulesPath, database };
    const records: ServiceEvent[] = [];
    const events = createEventLogger("host-incidents", { sink: event => records.push(event) });
    const client = new Axiom({ query: "secret-query", ingest: "secret-ingest", org: "secret-org" }, async url => {
      return new Response(JSON.stringify(String(url).includes("/ingest") ? { ingested: 1, failed: 0 } : { series: [] }));
    });
    await main("poll", config, client, events);
    assert.equal(records.length, 1);
    assert.equal(records[0].operation, "incidents.evaluate");
    assert.equal(records[0].outcome, "succeeded");
    assert.equal(records[0].context.observationCount, 0);
    assert.equal(records[0].context.queryErrorCount, 0);
    assert.equal(records[0].context.transitionCount, 0);
    assert.equal(records[0].context.ready, true);
    assert.ok(!JSON.stringify(records).includes("secret"));

    const offline = new Axiom({ query: "secret-query", ingest: "secret-ingest", org: "secret-org" }, async () => {
      throw new Error("private transport detail and secret-query");
    });
    await assert.rejects(main("poll", config, offline, events));
    assert.equal(records.length, 2);
    assert.equal(records[1].outcome, "failed");
    assert.equal(records[1].context.queryErrorCount, 1);
    assert.equal(records[1].context.errorCode, "UNEXPECTED_ERROR");
    assert.ok(!JSON.stringify(records).includes("private transport"));
    assert.ok(!JSON.stringify(records).includes(directory));
    assert.ok(!JSON.stringify(records).includes("secret"));
  } finally {
    process.exitCode = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("a disk condition no host declares any more closes as no longer monitored; other kinds wait for measurement", async () => {
  const directory = await mkdtemp(join(tmpdir(), "incident-retire-"));
  try {
    const rulesPath = join(directory, "rules.json");
    await writeFile(rulesPath, "[]");
    const database = join(directory, "incidents.sqlite");
    const seed = new IncidentStore(database);
    const at = Date.now() - 60_000;
    const disk = JSON.stringify(["hosts: filesystem nearly full (below 10% free)", "laptop.local", "/System/Volumes/Data"]);
    const other = JSON.stringify(["hosts: service readiness (hue)", "mmn-m4"]);
    for (const key of [disk, other]) {
      const opened = seed.observe({ key, kind: JSON.parse(key)[0], host: JSON.parse(key)[1], status: "bad", critical: true, observedAt: at, sampleAt: at, detail: {} })!;
      // both opens were already delivered; only the retirement is new.
      seed.noteAttempt(opened.eventId, at);
      seed.acknowledge(opened.eventId);
    }
    seed.close();
    const ingested: any[] = [];
    const client = new Axiom({ query: "q", ingest: "i", org: "o" }, async (url, init) => {
      if (String(url).includes("/ingest")) { ingested.push(...JSON.parse(init!.body as string)); return Response.json({ ingested: 1, failed: 0 }); }
      return Response.json({ series: [] });
    });
    await main("poll", { disks: {}, rulesPath, database }, client, createEventLogger("host-incidents", { sink: () => {} }));
    const closed = ingested.filter(event => event.source === "host-incidents");
    assert.equal(closed.length, 1);
    assert.equal(closed[0].action, "Closed");
    assert.equal(closed[0].condition, "hosts: filesystem nearly full (below 10% free)");
    assert.match(closed[0].title, /^no longer monitored:/);
    const store = new IncidentStore(database);
    try { assert.deepEqual(store.openKeys(), [other]); } finally { store.close(); }
  } finally { await rm(directory, { recursive: true }); }
});

const miniMaintenance = [{ host: "mmn-m4", metricsHost: "mmn-m4.local", reason: "offline" }];
const silent = createEventLogger("host-incidents", { sink: () => {} });

test("init adopts immediate conditions only for hosts not in maintenance", async () => {
  const directory = await mkdtemp(join(tmpdir(), "incident-init-"));
  try {
    const rulesPath = join(directory, "rules.json");
    await writeFile(rulesPath, "[]");
    const database = join(directory, "incidents.sqlite");
    const GiB = 1024 ** 3;
    const at = Date.now() - 30_000;
    const client = new Axiom({ query: "q", ingest: "i", org: "o" }, async () => Response.json({ series: [
      { tags: { "host.name": "server", mountpoint: "/" }, start: at / 1000, resolution: 30, data: [GiB] },
      { tags: { "host.name": "mmn-m4.local", mountpoint: "/" }, start: at / 1000, resolution: 30, data: [GiB] },
      { tags: { "host.name": "laptop.local", mountpoint: "/System/Volumes/Data" }, start: at / 1000, resolution: 30, data: [GiB] },
    ] }));
    const immediate = { profile: "server", mounts: { "/": { critical: { below: 2 * GiB, recover: 3 * GiB, afterMinutes: 0 }, low: null, capacity: null } } };
    const disks = {
      server: immediate, "mmn-m4.local": immediate,
      "laptop.local": { profile: "workstation", mounts: { "/System/Volumes/Data": { critical: { below: 2 * GiB, recover: 3 * GiB, afterMinutes: 30 }, low: null, capacity: null } } },
    };
    const log = console.log;
    console.log = () => {};
    try { await main("init", { disks, rulesPath, database, maintenance: miniMaintenance }, client, silent); }
    finally { console.log = log; }
    const store = new IncidentStore(database);
    try { assert.deepEqual(store.openKeys().map(key => JSON.parse(key)[1]), ["server"]); } finally { store.close(); }
  } finally { await rm(directory, { recursive: true }); }
});

test("maintenance keeps measuring but suppresses both host names and restarts open qualification", async t => {
  const directory = await mkdtemp(join(tmpdir(), "incident-maintenance-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const start = Date.parse("2026-12-01T15:00:00Z");
  const minute = 60_000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const rulesPath = join(directory, "rules.json");
  await writeFile(rulesPath, JSON.stringify(["mmn-m4", "relay"].map(host => ({
    name: `hosts: telemetry missing (${host})`, type: "Threshold", mplQuery: `where \`host.name\` == "${host}"`,
  }))));
  const database = join(directory, "incidents.sqlite");
  new IncidentStore(database).close();
  const disks = {
    "mmn-m4": { profile: "workstation", mounts: {} }, relay: { profile: "server", mounts: {} },
    "mmn-m4.local": { profile: "workstation", mounts: { "/": {
      critical: null, low: { below: 10, recover: 20, afterMinutes: 1 }, capacity: null,
    } } },
  };
  const base = { database, rulesPath, disks };
  const ingested: { source: string; action: string; host: string; observations: number }[] = [];
  const client = new Axiom({ query: "q", ingest: "i", org: "o" }, async (url, init) => {
    const request = JSON.parse(init!.body as string);
    if (String(url).includes("/ingest")) { ingested.push(...request); return Response.json({ ingested: 1, failed: 0 }); }
    const series = request.mpl.includes("filesystem") ? [
      { tags: { "host.name": "mmn-m4.local", mountpoint: "/" }, start: (Date.now() - 30_000) / 1000, resolution: 30, data: [1] },
    ] : Date.now() === start ? [
      { tags: { "host.name": "mmn-m4" }, start: (Date.now() - 30_000) / 1000, resolution: 30, data: [10] },
    ] : [];
    return Response.json({ series });
  });
  const hosts = () => ingested.filter(event => event.source === "host-incidents").map(event => [event.action, event.host]);
  await main("poll", base, client, silent); // one bad disk sample before maintenance
  for (let i = 1; i <= 3; i++) {
    t.mock.timers.setTime(start + i * minute);
    await main("poll", { ...base, maintenance: miniMaintenance }, client, silent);
  }
  assert.deepEqual(hosts(), [["Open", "relay"]]);
  assert.equal(ingested.at(-1)?.observations, 3);
  t.mock.timers.setTime(start + 4 * minute);
  await main("poll", base, client, silent);
  assert.deepEqual(hosts(), [["Open", "relay"], ["Open", "mmn-m4"]]);
  t.mock.timers.setTime(start + 5 * minute);
  await main("poll", base, client, silent);
  assert.deepEqual(hosts(), [["Open", "relay"], ["Open", "mmn-m4"], ["Open", "mmn-m4.local"]]);
});

test("maintenance holds an existing Open and a measured Closed in order without aging the watchdog", async t => {
  const directory = await mkdtemp(join(tmpdir(), "incident-maintenance-recovery-"));
  const previous = process.exitCode;
  t.after(async () => { process.exitCode = previous; await rm(directory, { recursive: true, force: true }); });
  const start = Date.parse("2026-12-01T15:00:00Z");
  const minute = 60_000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const rulesPath = join(directory, "rules.json");
  const telemetryKind = "hosts: telemetry missing (mmn-m4)";
  await writeFile(rulesPath, JSON.stringify([{ name: telemetryKind, type: "Threshold", mplQuery: 'where `host.name` == "mmn-m4.local"' }]));
  const database = join(directory, "incidents.sqlite");
  const host = "mmn-m4.local";
  const kind = DISK_KINDS.critical;
  const key = JSON.stringify([kind, host, "/"]);
  const seed = new IncidentStore(database);
  const opened = seed.observe({ key, kind, host, mount: "/", status: "bad", critical: true, observedAt: start - minute, detail: {} })!;
  const telemetry = seed.observe({ key: JSON.stringify([telemetryKind, host]), kind: telemetryKind, host,
    status: "bad", critical: true, observedAt: start - 2 * minute, detail: {} })!;
  seed.noteAttempt(telemetry.eventId, start - 2 * minute);
  seed.close();
  const disks = { [host]: { profile: "workstation", mounts: { "/": {
    critical: { below: 10, recover: 20, afterMinutes: 0 }, low: null, capacity: null,
  } } } };
  const base = { database, rulesPath, disks };
  let values: number[] = [];
  const ingested: { source: string; action: string; healthy: boolean; incidentId: string; eventId: string }[] = [];
  const client = new Axiom({ query: "q", ingest: "i", org: "o" }, async (url, init) => {
    if (String(url).includes("/ingest")) {
      ingested.push(...JSON.parse(init!.body as string));
      return Response.json({ ingested: 1, failed: 0 });
    }
    if (String(url).includes("/_apl")) {
      return Date.now() === start ? new Response(null, { status: 500 })
        : Response.json({ status: { isPartial: false }, matches: [{ data: { accepted: 1 } }] });
    }
    const { mpl } = JSON.parse(init!.body as string);
    return Response.json({ series: mpl.includes("filesystem") ? [{ tags: { "host.name": host, mountpoint: "/" },
      start: (Date.now() - 30_000) / 1000, resolution: 30, data: values }] : [] });
  });
  const config = { ...base, maintenance: [{ ...miniMaintenance[0], until: new Date(start + 28 * minute).toISOString() }] };
  const poll = () => main("poll", config, client, silent);
  await poll();
  t.mock.timers.setTime(start + 16 * minute);
  await poll();
  let ledger = new IncidentStore(database);
  try {
    assert.deepEqual(new Set(ledger.openKeys()), new Set([key, telemetry.key])); // missing samples never close
    assert.deepEqual(ledger.pending().map(event => event.eventId), [opened.eventId]);
    assert.deepEqual(ledger.uncertain(), []); // the already-sent telemetry Open reconciled during the pause
  } finally { ledger.close(); }
  values = [30];
  for (let i = 17; i <= 27; i++) {
    t.mock.timers.setTime(start + i * minute);
    await poll();
  }
  ledger = new IncidentStore(database);
  try {
    assert.deepEqual(ledger.openKeys(), [telemetry.key]);
    assert.deepEqual(ledger.pending().map(event => event.action), ["Open", "Closed"]);
  } finally { ledger.close(); }
  assert.ok(ingested.every(event => event.source === "host-incidents-heartbeat" && event.healthy));
  t.mock.timers.setTime(start + 28 * minute);
  await poll(); // expiry is exclusive; no duplicate Open for the still-bad telemetry incident
  const delivered = ingested.filter(event => event.source === "host-incidents");
  assert.deepEqual(delivered.map(event => [event.action, event.incidentId]), [["Open", opened.incidentId], ["Closed", opened.incidentId]]);
  assert.equal(delivered[0].eventId, opened.eventId);
});

test("invalid maintenance fails before measuring or initializing", async () => {
  const client = new Axiom({ query: "q", ingest: "i", org: "o" }, async () => { assert.fail("unexpected query"); });
  const base = { disks: {}, rulesPath: "unused.json", database: "unused.sqlite" };
  for (const maintenance of [null, {}, [null], [{ reason: "offline" }], [{ host: "mmn-m4", reason: " " }],
    [{ ...miniMaintenance[0], metricsHost: "mmn-m4.local\n" }], [{ ...miniMaintenance[0], until: "2026-02-30T12:00:00Z" }],
    [{ ...miniMaintenance[0], untill: "2026-12-01T15:00:00Z" }], [...miniMaintenance, { host: "mmn-m4.local", reason: "overlap" }]]) {
    await assert.rejects(main("init", { ...base, maintenance } as Parameters<typeof main>[1], client, silent), /invalid maintenance/);
  }
});

test("maintenance accepts fractional-second UTC expiries and rejects calendar-invalid ones", async () => {
  const client = new Axiom({ query: "q", ingest: "i", org: "o" }, async url =>
    Response.json(String(url).includes("/ingest") ? { ingested: 1, failed: 0 } : { series: [] }));
  const directory = await mkdtemp(join(tmpdir(), "incident-until-"));
  try {
    const rulesPath = join(directory, "rules.json");
    await writeFile(rulesPath, "[]");
    for (const until of ["2099-12-01T18:00:00.1Z", "2099-12-01T18:00:00Z", "2099-12-01T18:00:00.123Z"]) {
      const database = join(directory, `${until.length}-${Math.random()}.sqlite`);
      new IncidentStore(database).close();
      await main("poll", { disks: {}, rulesPath, database, maintenance: [{ ...miniMaintenance[0], until }] }, client, silent);
    }
    await assert.rejects(main("poll", { disks: {}, rulesPath, database: join(directory, "x.sqlite"), maintenance: [{ ...miniMaintenance[0], until: "2099-02-30T12:00:00.1Z" }] }, client, silent), /invalid maintenance/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a mounts-only config never retires a disk incident, since it can't express every declared level", async () => {
  const directory = await mkdtemp(join(tmpdir(), "incident-no-retire-"));
  try {
    const rulesPath = join(directory, "rules.json");
    await writeFile(rulesPath, "[]");
    const database = join(directory, "incidents.sqlite");
    const seed = new IncidentStore(database);
    const at = Date.now() - 60_000;
    const key = JSON.stringify(["hosts: storage capacity running low", "relay", "/mnt/storage-01"]);
    const opened = seed.observe({ key, kind: "hosts: storage capacity running low", host: "relay", mount: "/mnt/storage-01", status: "bad", critical: true, observedAt: at, sampleAt: at, detail: {} })!;
    seed.noteAttempt(opened.eventId, at);
    seed.acknowledge(opened.eventId);
    seed.close();
    const client = new Axiom({ query: "q", ingest: "i", org: "o" }, async url =>
      Response.json(String(url).includes("/ingest") ? { ingested: 1, failed: 0 } : { series: [] }));
    await main("poll", { mounts: { relay: ["/", "/mnt/storage-01"] }, rulesPath, database }, client, createEventLogger("host-incidents", { sink: () => {} }));
    const store = new IncidentStore(database);
    try { assert.deepEqual(store.openKeys(), [key]); } finally { store.close(); }
  } finally { await rm(directory, { recursive: true }); }
});
