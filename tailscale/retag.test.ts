import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  type Device,
  type Machine,
  type MachineEvent,
  type RunEvent,
  type TailscaleApi,
  httpApi,
  parseMachines,
  plan,
  run,
} from "./retag.ts";

const relay: Device = {
  id: "101",
  nodeId: "nRelay",
  name: "htz-relay.example.ts.net",
  hostname: "htz-relay",
};
const lab: Device = {
  id: "102",
  nodeId: "nLab",
  name: "htz-lab.example.ts.net",
  hostname: "htz-lab",
  tags: ["tag:service-host"],
};
const xfs: Device = {
  id: "104",
  nodeId: "nXfs",
  name: "htz-xfs-lab.example.ts.net",
  hostname: "htz-xfs-lab",
  tags: ["tag:exit-client", "tag:service-host"],
};
const stranger: Device = {
  id: "103",
  nodeId: "nStranger",
  name: "laptop.example.ts.net",
  hostname: "laptop",
};

const machine = (name: string, ...tags: string[]): Machine => ({
  name,
  tags: (tags.length ? tags : ["tag:service-host"]).sort(),
});

const machineEvents = (events: Array<MachineEvent | RunEvent>) =>
  events.filter((e): e is MachineEvent => e.event === "tailscale.retag.machine");
const runEvent = (events: Array<MachineEvent | RunEvent>) =>
  events.find((e): e is RunEvent => e.event === "tailscale.retag.run")!;
const outcomes = (events: Array<MachineEvent | RunEvent>) =>
  Object.fromEntries(machineEvents(events).map((e) => [e.machine, e.outcome]));

/** an in-memory tailnet that records writes and applies them to later reads. */
function fakeApi(devices: Device[]) {
  const writes: Array<{ id: string; tags: string[] }> = [];
  const api: TailscaleApi = {
    async listDevices() {
      return devices.map((device) => ({ ...device }));
    },
    async setTags(id, tags) {
      writes.push({ id, tags });
      const device = devices.find((d) => d.nodeId === id || d.id === id);
      assert.ok(device, `write to unknown device ${id}`);
      device.tags = tags;
    },
  };
  return { api, writes };
}

test("parseMachines reads tag and extraTags into one sorted, unique set", () => {
  assert.deepEqual(
    parseMachines({
      machines: {
        a: { tag: "tag:service-host" },
        b: { tag: "tag:service-host", extraTags: ["tag:exit-client", "tag:service-host"] },
      },
    }),
    [
      { name: "a", tags: ["tag:service-host"] },
      { name: "b", tags: ["tag:exit-client", "tag:service-host"] },
    ],
  );
});

test("parseMachines accepts the current machines.json", () => {
  const file = JSON.parse(readFileSync(new URL("./machines.json", import.meta.url), "utf8"));
  const parsed = parseMachines(file);
  assert.ok(parsed.length > 0);
  for (const { tags } of parsed) assert.ok(tags.length > 0);
});

test("parseMachines rejects malformed tags", () => {
  assert.throws(() => parseMachines({ machines: { a: { tag: "service-host" } } }), /tag/);
  assert.throws(
    () => parseMachines({ machines: { a: { tag: "tag:x", extraTags: "tag:y" } } }),
    /extraTags/,
  );
  assert.throws(
    () => parseMachines({ machines: { a: { tag: "tag:x", extraTags: ["nope"] } } }),
    /extraTags/,
  );
});

test("an untagged device drifts and a matching one is in sync", () => {
  const steps = plan([machine("htz-relay"), machine("htz-lab")], [relay, lab]);
  assert.deepEqual(steps.map((s) => s.kind), ["drift", "in-sync"]);
});

test("a device with extra tags beyond the declared set drifts (replace)", () => {
  const extra = { ...lab, tags: ["tag:exit-client", "tag:service-host"] };
  assert.equal(plan([machine("htz-lab")], [extra])[0].kind, "drift");
  assert.equal(plan([machine("htz-xfs-lab", "tag:service-host", "tag:exit-client")], [xfs])[0].kind, "in-sync");
});

test("tag order never matters", () => {
  const shuffled = { ...xfs, tags: ["tag:service-host", "tag:exit-client"] };
  assert.equal(plan([machine("htz-xfs-lab", "tag:exit-client", "tag:service-host")], [shuffled])[0].kind, "in-sync");
});

test("matches on MagicDNS short name when the OS hostname differs", () => {
  const renamed = { ...relay, hostname: "ubuntu" };
  assert.equal(plan([machine("htz-relay")], [renamed])[0].kind, "drift");
});

test("two devices for one name is ambiguous", () => {
  const stale = { ...relay, id: "99", nodeId: "nStale", name: "htz-relay-1.example.ts.net", hostname: "htz-relay" };
  const [step] = plan([machine("htz-relay")], [relay, stale]);
  assert.equal(step.kind, "ambiguous");
});

test("a missing device is reported as missing", () => {
  assert.equal(plan([machine("htz-relay")], [lab, stranger])[0].kind, "missing");
});

test("dry-run reports drift per machine and never writes", async () => {
  const { api, writes } = fakeApi([{ ...relay }, { ...lab }, { ...stranger }]);
  const { ok, events } = await run([machine("htz-relay"), machine("htz-lab")], api, false);
  assert.equal(ok, true);
  assert.deepEqual(writes, []);
  const [relayEvent] = machineEvents(events).filter((e) => e.machine === "htz-relay");
  assert.equal(relayEvent.outcome, "drift");
  assert.equal(relayEvent.mode, "dry-run");
  assert.equal(relayEvent.deviceId, "nRelay");
  assert.deepEqual(relayEvent.currentTags, []);
  assert.deepEqual(relayEvent.desiredTags, ["tag:service-host"]);
  assert.equal(relayEvent.matched, 1);
});

test("apply replaces tags, then a second run writes nothing", async () => {
  const devices = [{ ...relay }, { ...lab, tags: ["tag:exit-client", "tag:service-host"] }, { ...stranger }];
  const { api, writes } = fakeApi(devices);
  const machines = [machine("htz-relay"), machine("htz-lab")];
  const first = await run(machines, api, true);
  assert.equal(first.ok, true, JSON.stringify(first.events));
  assert.deepEqual(writes, [
    { id: "nRelay", tags: ["tag:service-host"] },
    { id: "nLab", tags: ["tag:service-host"] },
  ]);
  assert.deepEqual(outcomes(first.events), { "htz-relay": "applied", "htz-lab": "applied" });
  const second = await run(machines, api, true);
  assert.equal(second.ok, true);
  assert.equal(writes.length, 2, "second run writes nothing");
  assert.deepEqual(outcomes(second.events), { "htz-relay": "in-sync", "htz-lab": "in-sync" });
});

test("devices not in machines.json are never written", async () => {
  const { api, writes } = fakeApi([{ ...relay }, { ...stranger }]);
  await run([machine("htz-relay")], api, true);
  assert.deepEqual(writes.map((w) => w.id), ["nRelay"]);
});

test("a missing device warns but does not fail or block other machines", async () => {
  const { api, writes } = fakeApi([{ ...relay }]);
  const { ok, events } = await run([machine("htz-relay"), machine("decommissioned")], api, true);
  assert.equal(ok, true);
  assert.deepEqual(writes.map((w) => w.id), ["nRelay"]);
  assert.deepEqual(outcomes(events), { "htz-relay": "applied", decommissioned: "missing" });
  const missing = machineEvents(events).find((e) => e.machine === "decommissioned")!;
  assert.equal(missing.matched, 0);
});

test("apply writes nothing when any machine is ambiguous", async () => {
  const stale = { ...relay, id: "99", nodeId: "nStale", name: "htz-relay-1.example.ts.net" };
  const untaggedLab = { ...lab, tags: undefined };
  const { api, writes } = fakeApi([relay, stale, untaggedLab]);
  const { ok, events } = await run([machine("htz-lab"), machine("htz-relay")], api, true);
  assert.equal(ok, false);
  assert.deepEqual(writes, [], "the valid htz-lab retag is held back too");
  assert.deepEqual(outcomes(events), { "htz-lab": "drift", "htz-relay": "ambiguous" });
  assert.equal(machineEvents(events).find((e) => e.machine === "htz-relay")!.matched, 2);
});

test("a rejected write is reported with the error and fails the run", async () => {
  const { api } = fakeApi([{ ...relay }, { ...lab, tags: undefined }]);
  const rejecting: TailscaleApi = {
    ...api,
    async setTags(id, tags) {
      if (id === "nRelay") throw new Error("HTTP 403: tag not permitted");
      return api.setTags(id, tags);
    },
  };
  const { ok, events } = await run([machine("htz-relay"), machine("htz-lab")], rejecting, true);
  assert.equal(ok, false);
  assert.deepEqual(outcomes(events), { "htz-relay": "write-failed", "htz-lab": "applied" });
  assert.match(machineEvents(events)[0].error!, /403/);
});

test("apply fails when a write does not stick", async () => {
  const { api, writes } = fakeApi([{ ...relay }]);
  const ignoring: TailscaleApi = { ...api, setTags: async (id, tags) => void writes.push({ id, tags }) };
  const { ok, events } = await run([machine("htz-relay")], ignoring, true);
  assert.equal(ok, false);
  assert.deepEqual(outcomes(events), { "htz-relay": "verify-failed" });
});

test("the run event summarises outcomes and duration", async () => {
  const { api } = fakeApi([{ ...relay }, { ...lab }]);
  let t = 1000;
  const { events } = await run([machine("htz-relay"), machine("htz-lab"), machine("gone")], api, false, () => (t += 5));
  const summary = runEvent(events);
  assert.equal(summary.mode, "dry-run");
  assert.equal(summary.machines, 3);
  assert.equal(summary.counts.drift, 1);
  assert.equal(summary.counts["in-sync"], 1);
  assert.equal(summary.counts.missing, 1);
  assert.equal(summary.durationMs, 5);
});

test("every event is JSON-serialisable and self-contained", async () => {
  const { api } = fakeApi([{ ...relay }]);
  const { events } = await run([machine("htz-relay")], api, false);
  for (const e of events) assert.deepEqual(JSON.parse(JSON.stringify(e)), e);
});

test("http client calls the documented endpoints and keeps the token out of errors", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const token = "tskey-secret";
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/devices")) return Response.json({ devices: [relay] });
    return Response.json({ message: "tag not permitted" }, { status: 403 });
  }) as typeof fetch;
  const api = httpApi("example.com", token, fetchImpl);
  assert.deepEqual(await api.listDevices(), [relay]);
  await assert.rejects(api.setTags("nRelay", ["tag:service-host"]), (error: Error) => {
    assert.match(error.message, /HTTP 403: tag not permitted/);
    assert.ok(!error.message.includes(token));
    return true;
  });
  assert.equal(calls[0].url, "https://api.tailscale.com/api/v2/tailnet/example.com/devices");
  assert.equal(calls[1].url, "https://api.tailscale.com/api/v2/device/nRelay/tags");
  assert.equal(calls[1].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { tags: ["tag:service-host"] });
});
