/**
 * retags already-enrolled tailnet devices to the tag `machines.json` declares.
 *
 * bootstrap auth keys only tag a node when it first joins, so a node enrolled
 * some other way (e.g. by a user login) never picks up its declared tag. this
 * closes that gap for machines that opt in with `"retag": true`.
 *
 * dry-run unless `--apply`. the whole plan is computed before any write, and
 * any opted-in machine without exactly one matching device fails the run, so
 * nothing is written when a match is ambiguous. tags are only ever added: a
 * device that already carries its declared tag is left alone, and a retag keeps
 * the device's other tags.
 *
 *   node --experimental-strip-types tailscale/retag.ts \
 *     --machines tailscale/machines.json --tailnet <tailnet> [--apply]
 *
 * reads the API token from TS_API_TOKEN and never prints it.
 */

import { readFileSync } from "node:fs";

export interface Machine {
  name: string;
  tag: string;
  retag: boolean;
}

/** the subset of the list-devices response this program reads. */
export interface Device {
  id: string;
  nodeId?: string;
  name: string;
  hostname: string;
  tags?: string[];
}

export type Step =
  | { kind: "skip"; machine: string; reason: "opted-out" }
  | { kind: "ok"; machine: string; device: Device; tags: string[] }
  | {
      kind: "retag";
      machine: string;
      device: Device;
      currentTags: string[];
      desiredTags: string[];
    }
  | { kind: "error"; machine: string; reason: string };

const TAG = /^tag:[a-z0-9-]+$/u;

export function parseMachines(json: unknown): Machine[] {
  const machines = (json as { machines?: unknown })?.machines;
  if (!machines || typeof machines !== "object" || Array.isArray(machines))
    throw new Error("machines.json: `machines` must be an object");
  return Object.entries(machines as Record<string, unknown>).map(([name, value]) => {
    const { tag, retag = false } = (value ?? {}) as { tag?: unknown; retag?: unknown };
    if (typeof tag !== "string" || !TAG.test(tag))
      throw new Error(`machines.json: ${name}.tag must match ${TAG}`);
    if (typeof retag !== "boolean")
      throw new Error(`machines.json: ${name}.retag must be a boolean`);
    return { name, tag, retag };
  });
}

/** the device's MagicDNS short name: `htz-relay.tailnet.ts.net` → `htz-relay`. */
const shortName = (device: Device) => device.name.split(".")[0];

/**
 * a device matches a machine when either its OS hostname or its MagicDNS
 * short name equals the machine's key. checking both means a stale duplicate
 * (`htz-relay` next to a renamed `htz-relay-1`) shows up as ambiguity instead
 * of silently picking one.
 */
export const matches = (machine: string, device: Device) =>
  device.hostname === machine || shortName(device) === machine;

export function plan(machines: readonly Machine[], devices: readonly Device[]): Step[] {
  return machines.map((machine): Step => {
    if (!machine.retag) return { kind: "skip", machine: machine.name, reason: "opted-out" };
    const found = devices.filter((device) => matches(machine.name, device));
    if (found.length !== 1) {
      const ids = found.map((device) => `${device.name} (${deviceId(device)})`).join(", ");
      return {
        kind: "error",
        machine: machine.name,
        reason: found.length === 0
          ? "no device matches this hostname"
          : `${found.length} devices match this hostname: ${ids}`,
      };
    }
    const device = found[0];
    const currentTags = [...(device.tags ?? [])].sort();
    if (currentTags.includes(machine.tag))
      return { kind: "ok", machine: machine.name, device, tags: currentTags };
    return {
      kind: "retag",
      machine: machine.name,
      device,
      currentTags,
      desiredTags: [...new Set([...currentTags, machine.tag])].sort(),
    };
  });
}

/** the stable node ID when the API returns one, else the legacy numeric ID. */
export const deviceId = (device: Device) => device.nodeId || device.id;

export function describe(step: Step): string {
  switch (step.kind) {
    case "skip":
      return `skip   ${step.machine}: retag not enabled`;
    case "ok":
      return `ok     ${step.machine}: ${step.device.name} (${deviceId(step.device)}) has ${step.tags.join(",")}`;
    case "retag":
      return `retag  ${step.machine}: ${step.device.name} (${deviceId(step.device)}) ` +
        `[${step.currentTags.join(",")}] -> [${step.desiredTags.join(",")}]`;
    case "error":
      return `error  ${step.machine}: ${step.reason}`;
  }
}

export interface TailscaleApi {
  listDevices(): Promise<Device[]>;
  setTags(deviceId: string, tags: string[]): Promise<void>;
}

export interface RunResult {
  ok: boolean;
  lines: string[];
  applied: string[];
}

/**
 * plans, then (with apply) writes every retag and re-reads the device list to
 * confirm nothing is still pending. never writes when the plan has an error.
 */
export async function run(
  machines: readonly Machine[],
  api: TailscaleApi,
  apply: boolean,
): Promise<RunResult> {
  const steps = plan(machines, await api.listDevices());
  const lines = [`mode: ${apply ? "apply" : "dry-run"}`, ...steps.map(describe)];
  const applied: string[] = [];
  if (steps.some((step) => step.kind === "error")) {
    lines.push("refusing to retag: fix the errors above first");
    return { ok: false, lines, applied };
  }
  const pending = steps.filter((step) => step.kind === "retag");
  if (pending.length === 0) {
    lines.push("nothing to retag");
    return { ok: true, lines, applied };
  }
  if (!apply) {
    lines.push(`dry-run: ${pending.length} device(s) would be retagged; set TS_RETAG_APPLY=true to apply`);
    return { ok: true, lines, applied };
  }
  for (const step of pending) {
    await api.setTags(deviceId(step.device), step.desiredTags);
    applied.push(step.machine);
    lines.push(`applied ${step.machine}`);
  }
  const remaining = plan(machines, await api.listDevices())
    .filter((step) => step.kind !== "ok" && step.kind !== "skip");
  if (remaining.length > 0) {
    lines.push("devices still not at their declared tag after applying:", ...remaining.map(describe));
    return { ok: false, lines, applied };
  }
  return { ok: true, lines, applied };
}

export function httpApi(tailnet: string, token: string, fetchImpl: typeof fetch = fetch): TailscaleApi {
  const base = "https://api.tailscale.com/api/v2";
  const headers = { Authorization: `Bearer ${token}` };
  const failed = async (what: string, response: Response) => {
    const body = await response.text();
    let message = body;
    try {
      message = JSON.parse(body).message ?? body;
    } catch {}
    return new Error(`${what}: HTTP ${response.status}: ${message}`);
  };
  return {
    async listDevices() {
      const response = await fetchImpl(
        `${base}/tailnet/${encodeURIComponent(tailnet)}/devices`,
        { headers },
      );
      if (!response.ok) throw await failed("list devices", response);
      return ((await response.json()) as { devices: Device[] }).devices;
    },
    async setTags(id, tags) {
      const response = await fetchImpl(
        `${base}/device/${encodeURIComponent(id)}/tags`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ tags }),
        },
      );
      if (!response.ok) throw await failed(`set tags on ${id}`, response);
    },
  };
}

function option(args: string[], name: string): string {
  const index = args.indexOf(name);
  const value = index === -1 ? undefined : args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`missing ${name} <value>`);
  return value;
}

async function main(args: string[]): Promise<number> {
  const machines = parseMachines(JSON.parse(readFileSync(option(args, "--machines"), "utf8")));
  const tailnet = option(args, "--tailnet");
  const token = process.env.TS_API_TOKEN;
  if (!token) throw new Error("TS_API_TOKEN is not set");
  const result = await run(machines, httpApi(tailnet, token), args.includes("--apply"));
  console.log(result.lines.join("\n"));
  return result.ok ? 0 : 1;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
