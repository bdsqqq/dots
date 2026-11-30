/**
 * converges already-enrolled tailnet devices to the tags `machines.json`
 * declares.
 *
 * bootstrap auth keys only tag a node when it first joins, so a node enrolled
 * some other way (e.g. by a user login) never picks up its declared tag. every
 * machine in `machines.json` is converged: its device's tag set becomes exactly
 * `tag` plus any `extraTags`. there is no per-machine switch, so the file stays
 * the one source of truth.
 *
 * dry-run unless `--apply`. a machine with no device is a warning (it may not
 * have joined yet). a machine that matches several devices fails the run before
 * anything is written, since the right device cannot be known.
 *
 * one structured event is printed per machine and one for the run, as JSON
 * lines, so a run can be queried instead of read.
 *
 *   node --experimental-strip-types tailscale/retag.ts \
 *     --machines tailscale/machines.json --tailnet <tailnet> [--apply]
 *
 * reads the API token from TS_API_TOKEN and never prints it.
 */

import { readFileSync } from "node:fs";

export interface Machine {
  name: string;
  /** the full desired tag set: `tag` plus `extraTags`, sorted and unique. */
  tags: string[];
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
  | "ambiguous";

export type Step =
  | { kind: "in-sync"; machine: Machine; device: Device }
  | { kind: "drift"; machine: Machine; device: Device }
  | { kind: "missing"; machine: Machine }
  | { kind: "ambiguous"; machine: Machine; devices: Device[] };

/** one event per machine; self-contained, no cross-referencing needed. */
export interface MachineEvent {
  event: "tailscale.retag.machine";
  mode: "apply" | "dry-run";
  machine: string;
  outcome: Outcome;
  matched: number;
  deviceName?: string;
  deviceId?: string;
  currentTags?: string[];
  desiredTags: string[];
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
    const { tag, extraTags = [] } = (value ?? {}) as { tag?: unknown; extraTags?: unknown };
    if (typeof tag !== "string" || !TAG.test(tag))
      throw new Error(`machines.json: ${name}.tag must match ${TAG}`);
    if (!Array.isArray(extraTags) || !extraTags.every((t) => typeof t === "string" && TAG.test(t)))
      throw new Error(`machines.json: ${name}.extraTags must be an array of tags matching ${TAG}`);
    return { name, tags: [...new Set([tag, ...(extraTags as string[])])].sort() };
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

/** the stable node ID when the API returns one, else the legacy numeric ID. */
export const deviceId = (device: Device) => device.nodeId || device.id;

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().every((tag, i) => tag === [...b].sort()[i]);

export function plan(machines: readonly Machine[], devices: readonly Device[]): Step[] {
  return machines.map((machine): Step => {
    const found = devices.filter((device) => matches(machine.name, device));
    if (found.length === 0) return { kind: "missing", machine };
    if (found.length > 1) return { kind: "ambiguous", machine, devices: found };
    const [device] = found;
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
    matched: step.kind === "missing" ? 0 : step.kind === "ambiguous" ? step.devices.length : 1,
    ...(device && {
      deviceName: device.name,
      deviceId: deviceId(device),
      currentTags: [...(device.tags ?? [])].sort(),
    }),
    ...(step.kind === "ambiguous" && {
      deviceName: step.devices.map((d) => d.name).join(", "),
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

/**
 * plans, then (with apply) writes every drift and re-reads the device list to
 * confirm convergence. never writes when any machine is ambiguous. a missing
 * device is reported but does not fail the run.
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
  const blocked = steps.some((step) => step.kind === "ambiguous");

  for (const step of steps) {
    if (step.kind === "in-sync") events.push(event(mode, step, "in-sync"));
    else if (step.kind === "missing") events.push(event(mode, step, "missing"));
    else if (step.kind === "ambiguous") events.push(event(mode, step, "ambiguous"));
    else if (!apply || blocked) events.push(event(mode, step, "drift"));
    else {
      try {
        await api.setTags(deviceId(step.device), step.machine.tags);
        events.push(event(mode, step, "applied"));
      } catch (error) {
        events.push(
          event(mode, step, "write-failed", {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }

  if (apply && !blocked) {
    const applied = new Set(events.filter((e) => e.outcome === "applied").map((e) => e.machine));
    if (applied.size > 0) {
      const after = plan(machines, await api.listDevices());
      for (const step of after) {
        if (applied.has(step.machine.name) && step.kind !== "in-sync") {
          const e = events.find((x) => x.machine === step.machine.name)!;
          e.outcome = "verify-failed";
        }
      }
    }
  }

  const counts = {
    "in-sync": 0, drift: 0, applied: 0, "write-failed": 0,
    "verify-failed": 0, missing: 0, ambiguous: 0,
  } satisfies Record<Outcome, number>;
  for (const e of events) counts[e.outcome]++;
  const ok = counts.ambiguous + counts["write-failed"] + counts["verify-failed"] === 0;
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
  for (const e of result.events) {
    console.log(JSON.stringify(e));
    if (e.event === "tailscale.retag.machine" && e.outcome === "missing")
      console.log(`::warning title=tailscale retag::no device matches ${e.machine}; not enrolled yet?`);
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
