import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  type Device,
  type Machine,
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
const stranger: Device = {
  id: "103",
  nodeId: "nStranger",
  name: "laptop.example.ts.net",
  hostname: "laptop",
};

const machine = (name: string, retag = true, tag = "tag:service-host"): Machine =>
  ({ name, tag, retag });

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

test("parseMachines defaults retag to false and accepts the current file", () => {
  const file = JSON.parse(
    readFileSync(new URL("./machines.json", import.meta.url), "utf8"),
  );
  for (const parsed of parseMachines(file)) assert.equal(typeof parsed.retag, "boolean");
  assert.deepEqual(
    parseMachines({ machines: { a: { tag: "tag:x" }, b: { tag: "tag:y", retag: true } } }),
    [machine("a", false, "tag:x"), machine("b", true, "tag:y")],
  );
});

test("parseMachines rejects a non-boolean retag and a malformed tag", () => {
  assert.throws(() => parseMachines({ machines: { a: { tag: "tag:x", retag: "true" } } }), /retag/);
  assert.throws(() => parseMachines({ machines: { a: { tag: "server" } } }), /tag/);
});

test("an untagged opted-in device is planned for its declared tag", () => {
  const [step] = plan([machine("htz-relay")], [relay, lab, stranger]);
  assert.equal(step.kind, "retag");
  assert.ok(step.kind === "retag");
  assert.equal(step.device.nodeId, "nRelay");
  assert.deepEqual(step.currentTags, []);
  assert.deepEqual(step.desiredTags, ["tag:service-host"]);
});

test("a device that already carries its tag is a no-op, extra tags included", () => {
  const extra = { ...lab, tags: ["tag:service-host", "tag:exit-client"] };
  const [step] = plan([machine("htz-lab")], [extra]);
  assert.equal(step.kind, "ok");
});

test("a retag keeps the device's other tags", () => {
  const other = { ...relay, tags: ["tag:exit-client"] };
  const [step] = plan([machine("htz-relay")], [other]);
  assert.ok(step.kind === "retag");
  assert.deepEqual(step.desiredTags, ["tag:exit-client", "tag:service-host"]);
});

test("matches on MagicDNS short name when the OS hostname differs", () => {
  const renamed = { ...relay, hostname: "ubuntu" };
  assert.equal(plan([machine("htz-relay")], [renamed])[0].kind, "retag");
});

test("two devices for one name is ambiguous", () => {
  const stale = { ...relay, id: "99", nodeId: "nStale", name: "htz-relay-1.example.ts.net" };
  const [step] = plan([machine("htz-relay")], [relay, stale]);
  assert.equal(step.kind, "error");
  assert.ok(step.kind === "error");
  assert.match(step.reason, /2 devices/);
});

test("a missing device is an error", () => {
  const [step] = plan([machine("htz-relay")], [lab, stranger]);
  assert.equal(step.kind, "error");
  assert.ok(step.kind === "error");
  assert.match(step.reason, /no device/);
});

test("an opted-out machine is skipped even when its device is untagged", () => {
  assert.deepEqual(plan([machine("htz-relay", false)], [relay]), [
    { kind: "skip", machine: "htz-relay", reason: "opted-out" },
  ]);
});

test("dry-run reports the change and never writes", async () => {
  const { api, writes } = fakeApi([{ ...relay }, { ...lab }, { ...stranger }]);
  const result = await run([machine("htz-relay"), machine("htz-lab")], api, false);
  assert.equal(result.ok, true);
  assert.deepEqual(writes, []);
  assert.ok(result.lines.some((line) => /retag {2}htz-relay: .*nRelay.*\[\] -> \[tag:service-host\]/.test(line)));
  assert.ok(result.lines.some((line) => /would be retagged/.test(line)));
});

test("apply writes only opted-in mismatches, then is idempotent", async () => {
  const devices = [{ ...relay }, { ...lab }, { ...stranger }];
  const { api, writes } = fakeApi(devices);
  const machines = [machine("htz-relay"), machine("htz-lab"), machine("laptop", false)];
  const first = await run(machines, api, true);
  assert.equal(first.ok, true, first.lines.join("\n"));
  assert.deepEqual(writes, [{ id: "nRelay", tags: ["tag:service-host"] }]);
  const second = await run(machines, api, true);
  assert.equal(second.ok, true);
  assert.equal(writes.length, 1, "second run writes nothing");
  assert.ok(second.lines.includes("nothing to retag"));
});

test("apply writes nothing when any opted-in machine is ambiguous", async () => {
  const stale = { ...relay, id: "99", nodeId: "nStale", name: "htz-relay-1.example.ts.net" };
  const untaggedLab = { ...lab, tags: undefined };
  const { api, writes } = fakeApi([relay, stale, untaggedLab]);
  const result = await run([machine("htz-lab"), machine("htz-relay")], api, true);
  assert.equal(result.ok, false);
  assert.deepEqual(writes, [], "the valid htz-lab retag is held back too");
});

test("apply fails when a write does not stick", async () => {
  const { api, writes } = fakeApi([{ ...relay }]);
  const ignoring: TailscaleApi = { ...api, setTags: async (id, tags) => void writes.push({ id, tags }) };
  const result = await run([machine("htz-relay")], ignoring, true);
  assert.equal(result.ok, false);
  assert.ok(result.lines.some((line) => /still not at their declared tag/.test(line)));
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
