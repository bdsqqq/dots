/**
 * converges already-enrolled tailnet devices to the tags `machines.json`
 * declares.
 *
 * bootstrap auth keys only tag a node when it first joins, so a node enrolled
 * some other way (e.g. by a user login) never picks up its declared tag. every
 * machine in `machines.json` is converged: its device's tag set becomes exactly
 * `tag` plus any `extraTags`.
 *
 * a machine is written only when it declares its `nodeId`. the API's `hostname`
 * and MagicDNS name both come from the admin-console machine name, so a name
 * can point at a stale device while its replacement is called `<name>-1`; the
 * node ID is the only stable identity. names are used to check the pin and to
 * suggest one, never to choose a device to write.
 *
 * dry-run unless `--apply`. a machine with no device, or with no `nodeId` yet,
 * is a warning. a pinned device whose name is not the machine's fails the run
 * before anything is written.
 *
 * one structured event is printed per machine and one for the run, as JSON
 * lines, so a run can be queried instead of read.
 *
 *   node --experimental-strip-types modules/tailscale/tailnet/retag.ts \
 *     --machines modules/tailscale/tailnet/machines.json --tailnet <tailnet> [--apply]
 *
 * reads the API token from TS_API_TOKEN and never prints it.
 */

import { readFileSync } from "node:fs";

export interface Machine {
  name: string;
  /** the full desired tag set: `tag` plus `extraTags`, sorted and unique. */
  tags: string[];
  /** the device's stable node ID; without it the machine is never written. */
  nodeId?: string;
}

/** the subset of the list-devices response this program reads. */
export interface Device {
  id: string;
  nodeId?: string;
  name: string;
  hostname: string;
  tags?: string[];
}

export type Outcome =
  | "in-sync"
  | "drift"
  | "applied"
  | "write-failed"
  | "verify-failed"
  | "missing"
  | "unpinned"
  | "mismatch";

export type Step =
  | { kind: "in-sync"; machine: Machine; device: Device }
  | { kind: "drift"; machine: Machine; device: Device }
  | { kind: "mismatch"; machine: Machine; device: Device }
  | { kind: "unpinned"; machine: Machine; candidates: Device[] }
  | { kind: "missing"; machine: Machine };

/** one event per machine; self-contained, no cross-referencing needed. */
export interface MachineEvent {
  event: "tailscale.retag.machine";
  mode: "apply" | "dry-run";
  machine: string;
  outcome: Outcome;
  pinnedNodeId?: string;
  deviceName?: string;
  deviceId?: string;
  currentTags?: string[];
  desiredTags: string[];
  /** node IDs of devices whose name matches an unpinned machine. */
  candidateNodeIds?: string[];
  error?: string;
}

export interface RunEvent {
  event: "tailscale.retag.run";
  mode: "apply" | "dry-run";
  ok: boolean;
  machines: number;
  counts: Record<Outcome, number>;
  durationMs: number;
}

const TAG = /^tag:[a-z0-9-]+$/u;

export function parseMachines(json: unknown): Machine[] {
  const machines = (json as { machines?: unknown })?.machines;
  if (!machines || typeof machines !== "object" || Array.isArray(machines))
    throw new Error("machines.json: `machines` must be an object");
  return Object.entries(machines as Record<string, unknown>).map(([name, value]) => {
    const { tag, extraTags = [], nodeId } = (value ?? {}) as {
      tag?: unknown;
      extraTags?: unknown;
      nodeId?: unknown;
    };
    if (typeof tag !== "string" || !TAG.test(tag))
      throw new Error(`machines.json: ${name}.tag must match ${TAG}`);
    if (!Array.isArray(extraTags) || !extraTags.every((t) => typeof t === "string" && TAG.test(t)))
      throw new Error(`machines.json: ${name}.extraTags must be an array of tags matching ${TAG}`);
    if (nodeId !== undefined && (typeof nodeId !== "string" || nodeId === ""))
      throw new Error(`machines.json: ${name}.nodeId must be a non-empty string`);
    return {
      name,
      tags: [...new Set([tag, ...(extraTags as string[])])].sort(),
      ...(nodeId !== undefined && { nodeId }),
    };
  });
}

/** the device's MagicDNS short name: `htz-relay.tailnet.ts.net` → `htz-relay`. */
const shortName = (device: Device) => device.name.split(".")[0];

/** whether a device carries the machine's name; a check, never a selector. */
export const matches = (machine: string, device: Device) =>
  device.hostname === machine || shortName(device) === machine;

const sameTags = (a: readonly string[], b: readonly string[]) => {
  const [x, y] = [[...a].sort(), [...b].sort()];
  return x.length === y.length && x.every((tag, i) => tag === y[i]);
};

export function plan(machines: readonly Machine[], devices: readonly Device[]): Step[] {
  return machines.map((machine): Step => {
    if (machine.nodeId === undefined) {
      const candidates = devices.filter((device) => matches(machine.name, device));
      return candidates.length === 0
        ? { kind: "missing", machine }
        : { kind: "unpinned", machine, candidates };
    }
    const device = devices.find((candidate) => candidate.nodeId === machine.nodeId);
    if (!device) return { kind: "missing", machine };
    if (!matches(machine.name, device)) return { kind: "mismatch", machine, device };
    return sameTags(device.tags ?? [], machine.tags)
      ? { kind: "in-sync", machine, device }
      : { kind: "drift", machine, device };
  });
}

function event(
  mode: MachineEvent["mode"],
  step: Step,
  outcome: Outcome,
  extra: Partial<MachineEvent> = {},
): MachineEvent {
  const device = "device" in step ? step.device : undefined;
  return {
    event: "tailscale.retag.machine",
    mode,
    machine: step.machine.name,
    outcome,
    ...(step.machine.nodeId !== undefined && { pinnedNodeId: step.machine.nodeId }),
    ...(device && {
      deviceName: device.name,
      deviceId: device.nodeId,
      currentTags: [...(device.tags ?? [])].sort(),
    }),
    ...(step.kind === "unpinned" && {
      // only real node IDs: a legacy `id` copied into machines.json never matches.
      candidateNodeIds: step.candidates.flatMap((candidate) => candidate.nodeId ?? []),
    }),
    desiredTags: step.machine.tags,
    ...extra,
  };
}

export interface TailscaleApi {
  listDevices(): Promise<Device[]>;
  setTags(deviceId: string, tags: string[]): Promise<void>;
}

export interface RunResult {
  ok: boolean;
  events: Array<MachineEvent | RunEvent>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * plans, then (with apply) writes every pinned drift and re-reads the device
 * list to confirm each written node ID now has its declared tags. never writes
 * when any pin points at a device with another name. missing and unpinned
 * machines are reported but do not fail the run.
 */
export async function run(
  machines: readonly Machine[],
  api: TailscaleApi,
  apply: boolean,
  now: () => number = Date.now,
): Promise<RunResult> {
  const started = now();
  const mode = apply ? "apply" : "dry-run";
  const steps = plan(machines, await api.listDevices());
  const events: MachineEvent[] = [];
  const blocked = steps.some((step) => step.kind === "mismatch");
  const written = new Map<string, MachineEvent>();

  for (const step of steps) {
    if (step.kind !== "drift" || !apply || blocked) {
      events.push(event(mode, step, step.kind));
      continue;
    }
    const nodeId = step.machine.nodeId!;
    try {
      await api.setTags(nodeId, step.machine.tags);
      const applied = event(mode, step, "applied");
      written.set(nodeId, applied);
      events.push(applied);
    } catch (error) {
      events.push(event(mode, step, "write-failed", { error: message(error) }));
    }
  }

  if (written.size > 0) {
    try {
      const after = await api.listDevices();
      for (const [nodeId, applied] of written) {
        const device = after.find((candidate) => candidate.nodeId === nodeId);
        if (!device || !sameTags(device.tags ?? [], applied.desiredTags)) {
          applied.outcome = "verify-failed";
          applied.currentTags = device ? [...(device.tags ?? [])].sort() : undefined;
        }
      }
    } catch (error) {
      for (const applied of written.values()) {
        applied.outcome = "verify-failed";
        applied.error = message(error);
      }
    }
  }

  const counts: Record<Outcome, number> = {
    "in-sync": 0, drift: 0, applied: 0, "write-failed": 0,
    "verify-failed": 0, missing: 0, unpinned: 0, mismatch: 0,
  };
  for (const e of events) counts[e.outcome]++;
  const ok = counts.mismatch + counts["write-failed"] + counts["verify-failed"] === 0;
  const summary: RunEvent = {
    event: "tailscale.retag.run",
    mode,
    ok,
    machines: machines.length,
    counts,
    durationMs: now() - started,
  };
  return { ok, events: [...events, summary] };
}

/** a human warning for outcomes that need attention but do not fail the run. */
export function warning(e: MachineEvent): string | undefined {
  if (e.outcome === "missing")
    return e.pinnedNodeId
      ? `${e.machine}: no device has node ID ${e.pinnedNodeId}; re-enrolled or removed?`
      : `${e.machine}: no device has this name; not enrolled yet?`;
  if (e.outcome === "unpinned")
    return `${e.machine}: no nodeId in machines.json, so it is never retagged; ` +
      `node IDs of devices with this name: ${e.candidateNodeIds?.join(", ") || "none reported"}`;
  return undefined;
}

export function httpApi(tailnet: string, token: string, fetchImpl: typeof fetch = fetch): TailscaleApi {
  const base = "https://api.tailscale.com/api/v2";
  const headers = { Authorization: `Bearer ${token}` };
  const failed = async (what: string, response: Response) => {
    const body = await response.text();
    let text = body;
    try {
      text = JSON.parse(body).message ?? body;
    } catch {}
    return new Error(`${what}: HTTP ${response.status}: ${text}`);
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
  // stdout stays JSON lines; warnings go to stderr, where Actions still reads
  // workflow commands.
  const annotate = process.env.GITHUB_ACTIONS === "true";
  for (const e of result.events) {
    console.log(JSON.stringify(e));
    const text = e.event === "tailscale.retag.machine" ? warning(e) : undefined;
    if (text) console.error(annotate ? `::warning title=tailscale retag::${text}` : `warning: ${text}`);
  }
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
