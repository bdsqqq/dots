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
  warning,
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
/** the documented shape of a replaced machine: the old node keeps the name. */
const staleRelay: Device = { ...relay };
const newRelay: Device = {
  id: "201",
  nodeId: "nRelayNew",
  name: "htz-relay-1.example.ts.net",
  hostname: "htz-relay-1",
};

const pins: Record<string, string> = {
  "htz-relay": "nRelay",
  "htz-lab": "nLab",
  "htz-xfs-lab": "nXfs",
};
/** a machine pinned to its fixture's node ID. */
const machine = (name: string, ...tags: string[]): Machine => ({
  name,
  tags: (tags.length ? tags : ["tag:service-host"]).sort(),
  ...(pins[name] && { nodeId: pins[name] }),
});
const unpinned = (name: string): Machine => ({ name, tags: ["tag:service-host"] });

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
      const device = devices.find((d) => d.nodeId === id);
      assert.ok(device, `write to unknown device ${id}`);
      device.tags = tags;
    },
  };
  return { api, writes };
}

test("parseMachines reads tag, extraTags and nodeId", () => {
  assert.deepEqual(
    parseMachines({
      machines: {
        a: { tag: "tag:service-host" },
        b: { tag: "tag:service-host", extraTags: ["tag:exit-client", "tag:service-host"], nodeId: "nB" },
      },
    }),
    [
      { name: "a", tags: ["tag:service-host"] },
      { name: "b", tags: ["tag:exit-client", "tag:service-host"], nodeId: "nB" },
    ],
  );
});

test("parseMachines accepts the current machines.json", () => {
  const file = JSON.parse(readFileSync(new URL("./machines.json", import.meta.url), "utf8"));
  const parsed = parseMachines(file);
  assert.ok(parsed.length > 0);
  for (const { tags } of parsed) assert.ok(tags.length > 0);
});

test("parseMachines rejects malformed tags and node IDs", () => {
  assert.throws(() => parseMachines({ machines: { a: { tag: "service-host" } } }), /tag/);
  assert.throws(
    () => parseMachines({ machines: { a: { tag: "tag:x", extraTags: "tag:y" } } }),
    /extraTags/,
  );
  assert.throws(
    () => parseMachines({ machines: { a: { tag: "tag:x", extraTags: ["nope"] } } }),
    /extraTags/,
  );
  assert.throws(() => parseMachines({ machines: { a: { tag: "tag:x", nodeId: "" } } }), /nodeId/);
  assert.throws(() => parseMachines({ machines: { a: { tag: "tag:x", nodeId: 7 } } }), /nodeId/);
});

test("an untagged pinned device drifts and a matching one is in sync", () => {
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

test("a machine without a nodeId is unpinned and lists candidates", () => {
  const [step] = plan([unpinned("htz-relay")], [relay, lab]);
  assert.ok(step.kind === "unpinned");
  assert.deepEqual(step.candidates.map((d) => d.nodeId), ["nRelay"]);
});

test("a pinned node ID that is gone, or an unpinned name nobody has, is missing", () => {
  assert.equal(plan([machine("htz-relay")], [lab, stranger])[0].kind, "missing");
  assert.equal(plan([unpinned("htz-relay")], [lab, stranger])[0].kind, "missing");
});

test("a pin pointing at a device with another name is a mismatch", () => {
  const wrong: Machine = { name: "htz-relay", tags: ["tag:service-host"], nodeId: "nStranger" };
  assert.equal(plan([wrong], [relay, stranger])[0].kind, "mismatch");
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
  assert.equal(relayEvent.pinnedNodeId, "nRelay");
  assert.deepEqual(relayEvent.currentTags, []);
  assert.deepEqual(relayEvent.desiredTags, ["tag:service-host"]);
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

test("an unpinned machine is never written, even in apply mode", async () => {
  const { api, writes } = fakeApi([{ ...relay }, { ...lab, tags: undefined }]);
  const { ok, events } = await run([unpinned("htz-relay"), machine("htz-lab")], api, true);
  assert.equal(ok, true);
  assert.deepEqual(writes.map((w) => w.id), ["nLab"]);
  assert.deepEqual(outcomes(events), { "htz-relay": "unpinned", "htz-lab": "applied" });
  assert.deepEqual(machineEvents(events)[0].candidateNodeIds, ["nRelay"]);
});

test("a replaced machine: the stale node keeping the name is not written by name", async () => {
  const { api, writes } = fakeApi([{ ...staleRelay }, { ...newRelay }]);
  const byName = await run([unpinned("htz-relay")], api, true);
  assert.deepEqual(writes, []);
  assert.deepEqual(outcomes(byName.events), { "htz-relay": "unpinned" });
  // pinning the replacement while it is still called htz-relay-1 fails closed.
  const pinned: Machine = { name: "htz-relay", tags: ["tag:service-host"], nodeId: "nRelayNew" };
  const result = await run([pinned], api, true);
  assert.equal(result.ok, false);
  assert.deepEqual(writes, []);
  assert.deepEqual(outcomes(result.events), { "htz-relay": "mismatch" });
});

test("devices not in machines.json are never written", async () => {
  const { api, writes } = fakeApi([{ ...relay }, { ...stranger }]);
  await run([machine("htz-relay")], api, true);
  assert.deepEqual(writes.map((w) => w.id), ["nRelay"]);
});

test("a missing device warns but does not fail or block other machines", async () => {
  const { api, writes } = fakeApi([{ ...relay }]);
  const { ok, events } = await run([machine("htz-relay"), unpinned("decommissioned")], api, true);
  assert.equal(ok, true);
  assert.deepEqual(writes.map((w) => w.id), ["nRelay"]);
  assert.deepEqual(outcomes(events), { "htz-relay": "applied", decommissioned: "missing" });
});

test("apply writes nothing when any pin mismatches", async () => {
  const wrong: Machine = { name: "htz-relay", tags: ["tag:service-host"], nodeId: "nStranger" };
  const { api, writes } = fakeApi([{ ...relay }, { ...stranger }, { ...lab, tags: undefined }]);
  const { ok, events } = await run([machine("htz-lab"), wrong], api, true);
  assert.equal(ok, false);
  assert.deepEqual(writes, [], "the valid htz-lab retag is held back too");
  assert.deepEqual(outcomes(events), { "htz-lab": "drift", "htz-relay": "mismatch" });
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

test("verification checks the written node ID, not another device with the name", async () => {
  // the write is dropped, and a different node shows up with the name and tags.
  const twin: Device = { ...relay, id: "301", nodeId: "nTwin", tags: ["tag:service-host"] };
  let reads = 0;
  const api: TailscaleApi = {
    async listDevices() {
      return reads++ === 0 ? [{ ...relay }] : [{ ...relay }, twin];
    },
    async setTags() {},
  };
  const { ok, events } = await run([machine("htz-relay")], api, true);
  assert.equal(ok, false);
  assert.deepEqual(outcomes(events), { "htz-relay": "verify-failed" });
});

test("a failed verification read still reports every write and fails", async () => {
  const { api, writes } = fakeApi([{ ...relay }]);
  let reads = 0;
  const flaky: TailscaleApi = {
    ...api,
    async listDevices() {
      if (reads++ > 0) throw new Error("HTTP 500: try again");
      return api.listDevices();
    },
  };
  const { ok, events } = await run([machine("htz-relay")], flaky, true);
  assert.equal(writes.length, 1);
  assert.equal(ok, false);
  assert.deepEqual(outcomes(events), { "htz-relay": "verify-failed" });
  assert.match(machineEvents(events)[0].error!, /500/);
  assert.equal(runEvent(events).ok, false);
});

test("the run event summarises outcomes and duration", async () => {
  const { api } = fakeApi([{ ...relay }, { ...lab }]);
  let t = 1000;
  const { events } = await run([machine("htz-relay"), machine("htz-lab"), unpinned("gone")], api, false, () => (t += 5));
  const summary = runEvent(events);
  assert.equal(summary.mode, "dry-run");
  assert.equal(summary.machines, 3);
  assert.equal(summary.counts.drift, 1);
  assert.equal(summary.counts["in-sync"], 1);
  assert.equal(summary.counts.missing, 1);
  assert.equal(summary.durationMs, 5);
});

test("warnings cover missing and unpinned machines only", async () => {
  const { api } = fakeApi([{ ...relay }, { ...lab }]);
  const { events } = await run([unpinned("htz-relay"), machine("htz-lab"), unpinned("gone")], api, false);
  const texts = machineEvents(events).map(warning);
  assert.match(texts[0]!, /no nodeId.*nRelay/);
  assert.equal(texts[1], undefined);
  assert.match(texts[2]!, /not enrolled yet/);
});

test("candidates list only real node IDs, never the legacy id", async () => {
  const legacy: Device = { id: "555", name: "htz-relay.example.ts.net", hostname: "htz-relay" };
  const { api } = fakeApi([legacy]);
  const { events } = await run([unpinned("htz-relay")], api, false);
  const [e] = machineEvents(events);
  assert.equal(e.outcome, "unpinned");
  assert.deepEqual(e.candidateNodeIds, []);
  assert.match(warning(e)!, /none reported/);
});

test("every event is JSON-serialisable and self-contained", async () => {
  const { api } = fakeApi([{ ...relay }]);
  const { events } = await run([machine("htz-relay"), unpinned("htz-relay")], api, false);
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
