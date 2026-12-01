import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Axiom, credentials, isDiskKind, observations, type Configuration } from "./axiom.ts";
import { deliver } from "./delivery.ts";
import { IncidentStore } from "./state.ts";
import { createEventLogger, safeErrorCode, type EventContext } from "../../service-events/events.ts";

type MaintenanceEntry = { host: string; metricsHost?: string; reason: string; until?: string };
type RuntimeConfiguration = Configuration & { database: string; maintenance?: MaintenanceEntry[] };
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function maintenanceHosts(entries: unknown, now: number): ReadonlySet<string> {
  const active = new Set<string>();
  if (entries === undefined) return active; // older installed wrappers omit the field
  if (!Array.isArray(entries)) throw new Error("invalid maintenance: expected an array");
  const configured = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const invalid = new Error(`invalid maintenance entry ${index + 1}`);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)
      || Object.keys(entry).some(key => !["host", "metricsHost", "reason", "until"].includes(key))
      || typeof entry.reason !== "string" || !entry.reason.trim()) throw invalid;
    const names = entry.metricsHost === undefined ? [entry.host] : [entry.host, entry.metricsHost];
    let end = Infinity;
    if (entry.until !== undefined) {
      if (typeof entry.until !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(entry.until)) throw invalid;
      end = Date.parse(entry.until);
      const canonical = entry.until.length === 20 ? `${entry.until.slice(0, -1)}.000Z` : entry.until;
      if (!Number.isFinite(end) || new Date(end).toISOString() !== canonical) throw invalid;
    }
    for (const name of new Set(names)) {
      if (typeof name !== "string" || name.length > 253 || name !== name.trim() || !hostname.test(name) || configured.has(name)) throw invalid;
      configured.add(name);
      if (now < end) active.add(name);
    }
  }
  return active;
}

const defaultEvents = createEventLogger("host-incidents");

export async function main(
  command: string,
  config: RuntimeConfiguration,
  client?: Axiom,
  events = defaultEvents,
): Promise<void> {
  const operation = events.begin("incidents.evaluate", "background", {
    action: ["probe", "init", "poll"].includes(command) ? command : "invalid",
  });
  const context: EventContext = {};
  try {
    if (!["probe", "init", "poll"].includes(command)) throw new Error("expected probe, init, or poll");
    const now = Date.now();
    const pausedHosts = maintenanceHosts(config.maintenance, now);
    const transport = client ?? new Axiom(credentials());
    const snapshot = await observations(transport, config, now);
    context.observationCount = snapshot.observations.length;
    context.queryErrorCount = snapshot.errors.length;
    if (command === "probe") {
      // Explicit diagnostic output is not an operational event or a notification.
      console.log(JSON.stringify({ observedAt: new Date(now).toISOString(), ...snapshot }));
      operation.finish(snapshot.errors.length ? "degraded" : "succeeded", context);
      if (snapshot.errors.length) process.exitCode = 1;
      return;
    }
    if (command === "init" && existsSync(config.database)) throw new Error("incident database already exists; refusing to replace state");
    if (command === "poll" && !existsSync(config.database)) throw new Error("incident database missing; explicit initialization required");
    if (command === "init" && snapshot.errors.length) throw new Error("cannot initialize from incomplete evidence");
    const store = new IncidentStore(config.database, { sourceMaxAgeMs: 15 * 60_000 });
    try {
      if (command === "init") {
        // Preserve the operator's explicit handoff report, not just a count in the log.
        // duration-qualified levels (most disk levels) must earn their open by
        // polling; adopting them now would skip the Open page entirely.
        const adopted = snapshot.observations.filter(observation => !pausedHosts.has(observation.host)
          && observation.status === "bad" && observation.qualifyAfterMs === undefined);
        for (const observation of adopted) store.seedOpen(observation);
        console.log(JSON.stringify({ operation: "host-incidents.initialize", observedAt: new Date(now).toISOString(), adopted }));
        operation.finish("succeeded", { ...context, changedCount: adopted.length });
        return;
      }
      const transitions = snapshot.observations.flatMap(observation => {
        const event = store.observe(observation, { suppressOpen: pausedHosts.has(observation.host) });
        return event ? [event] : [];
      });
      // disk conditions come from host declarations; one no host declares any
      // more can't recover by measurement, so close it as no longer monitored.
      const observed = new Set(snapshot.observations.map(observation => observation.key));
      if (config.disks) for (const key of store.openKeys()) {
        if (observed.has(key) || !isDiskKind(JSON.parse(key)[0])) continue;
        const event = store.retire(key, now);
        if (event) transitions.push(event);
      }
      // Delivery timestamps must reflect submission time, not the start of potentially slow queries.
      const delivery = await deliver(store, transport, Date.now(), Date.now, pausedHosts);
      const healthy = snapshot.errors.length === 0 && delivery.errors === 0 && !store.overdue(Date.now(), pausedHosts);
      Object.assign(context, {
        transitionCount: transitions.length, deliveryErrorCount: delivery.errors,
        uncertainCount: delivery.uncertain, changedCount: delivery.sent,
        pendingCount: store.pending().length, ready: healthy, readiness: "evaluation_complete",
      });
      await transport.ingest({ source: "host-incidents-heartbeat", healthy, evaluatedAt: new Date(now).toISOString(), observations: snapshot.observations.length, uncertain: delivery.uncertain });
      operation.finish(healthy ? "succeeded" : "degraded", context);
      if (!healthy) process.exitCode = 1;
    } finally { store.close(); }
  } catch (error) {
    operation.finish("failed", { ...context, errorCode: safeErrorCode(error) });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const configPath = process.env.HOST_INCIDENT_CONFIG ?? process.argv[3];
  let invoked = false;
  try {
    if (!configPath) throw new Error("HOST_INCIDENT_CONFIG is required");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as RuntimeConfiguration;
    invoked = true;
    await main(process.argv[2] ?? "poll", config);
  } catch (error) {
    if (!invoked) defaultEvents.begin("service.start", "background").finish("failed", { errorCode: safeErrorCode(error), ready: false });
    process.exitCode = 1;
  }
}
