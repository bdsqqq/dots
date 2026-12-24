/**
 * gives a copy of the shell a bar with the icons of one state, for a picture
 * of it where there is no battery, radio or sound to read (a nested niri):
 *
 *   node --experimental-strip-types tests/bar-status.ts <copy of modules/quickshell> [all|low|muted|offline|cable]
 *
 * it edits that copy's shell.qml and refuses this checkout. `qs ipc call bar
 * show` then shows them.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { barStatus, noLinks } from "../verticals/bar.ts";
import { adoptIn } from "../verticals/registry.ts";

const [copy, state = "all"] = process.argv.slice(2);
if (!copy) throw new Error("which copy?");
if (realpathSync(copy) === realpathSync(fileURLToPath(new URL("..", import.meta.url)))) throw new Error("not in the checkout: give it a copy");

const home = { name: "home", signal: 0.8, security: "Sae", known: true, connected: true, connecting: false };
const wifi = (over: object) => ({ backend: true, device: true, enabled: true, hardware: true, scanning: false, networks: [{ ...home, ...over }] });
const sound = (volume: number, muted = false) => ({ backend: true, sinks: [{ node: 1, name: "s", gen: 1, label: "s" }], current: 1, heard: { node: 1, muted, volume } });
const battery = (percent: number, status: string) => ({ backend: true, percent, status, watts: 0, profile: "balanced" });
const on = {
  awake: { on: true, holding: true },
  dnd: { on: true },
  record: { backend: true, asked: "", output: "", labels: {}, sound: true, seen: { phase: "on", since: 0, path: "", output: "", sound: "", last: null } },
};
const states: Record<string, { [id: string]: unknown }> = {
  all: { ...on, wifi: wifi({}), sound: sound(0.8), battery: battery(100, "charging") },
  low: { ...on, wifi: wifi({ signal: 0.2 }), sound: sound(0.2), battery: battery(9, "discharging") },
  muted: { wifi: wifi({ signal: 0.5 }), sound: sound(0.5, true), battery: battery(52, "discharging") },
  offline: { wifi: wifi({ connected: false }), sound: sound(0.5), battery: battery(76, "discharging") },
  cable: { wifi: wifi({ connected: false }), sound: sound(0.5), battery: battery(100, "full") },
};
const raw = states[state];
if (!raw) throw new Error(`no state ${state}: ${Object.keys(states).join(", ")}`);
const avail = Object.fromEntries(Object.entries(raw).map(([id, r]) => [id, adoptIn(id, r, 1)]));

const file = join(copy, "shell.qml");
const text = readFileSync(file, "utf8");
const line = /^( +)status: (?:verticals\.barStatus|\(\{.*\}\))$/m;
if (!line.test(text)) throw new Error(`${file}: no bar status to replace`);
writeFileSync(file, text.replace(line, (_, indent) => `${indent}status: (${JSON.stringify(barStatus(avail, { ...noLinks, wired: state === "cable" }))})`));
