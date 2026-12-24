/**
 * the status icons beside the bar's clock, from what the registry already
 * knows (Registry.qml `barStatus`). a state nobody has read is no icon, never an
 * "off" one; only Wi-Fi keeps its place while it is joining a network.
 */
import type { Availability } from "./vertical.ts";
import type { SymbolName } from "../symbols/names.ts";
import type { Wifi } from "./wifi.ts";
import type { Sound } from "./sound.ts";
import type { Awake } from "./awake.ts";
import type { RecordState } from "./record.ts";
import { batterySymbol, type Battery } from "./battery.ts";

/** `value`: Symbol.qml's, -1 for none. `text`: drawn after it. `label`: read aloud. */
export type StatusIcon = { symbol: SymbolName; value: number; text: string; label: string };
/** left to right: what comes and goes is furthest from the clock, so the rest stays put. */
export const statusIds = ["record", "awake", "quiet", "sound", "wifi", "battery"] as const;
export type StatusId = (typeof statusIds)[number];
export type Status = Record<StatusId, StatusIcon | null>;

/** px each takes at 13pt: the widest symbol it can show, so a change moves nothing. */
const statusWidths: Record<StatusId, number> = { record: 13, awake: 17, quiet: 13, sound: 18, wifi: 15, battery: 19 };
export const statusWidth = (id: string): number => statusWidths[id as StatusId] ?? 0;
export const statusGap = 8;
/** between the battery and its percentage. */
export const statusTextGap = 3;
/** the first to go where there is no room; what is recording is the last. */
const statusDrops: readonly StatusId[] = ["sound", "quiet", "awake", "battery", "wifi", "record"];

const statusIcon = (symbol: SymbolName, label: string, value = -1, text = ""): StatusIcon => ({ symbol, value, text, label });

/** 0..100 as the bars or waves lit, 1 to 3: the middle of apple's thresholds (0, .34, .68), so only another band redraws. */
export function statusBand(percent: number): number {
  return percent >= 68 ? 1 : percent >= 34 ? 0.5 : 0.2;
}

function statusState<S>(avail: Readonly<Record<string, Availability<unknown> | undefined>>, id: string): S | null {
  const a = avail[id];
  return a && a.status === "ready" ? (a.state as S) : null;
}

/** a joined Wi-Fi shows its strength, cable or not; a cable alone the network; neither, that there is none. */
function wifiStatus(a: Availability<unknown> | undefined, wired: boolean): StatusIcon | null {
  const s = a && a.status === "ready" ? (a.state as Wifi) : null;
  const current = s && s.current !== null ? s.networks.find((n) => n.id === s.current) : undefined;
  if (current) return statusIcon("wifi", `Wi-Fi, ${current.signal}%`, statusBand(current.signal));
  if (wired) return statusIcon("network", "Ethernet");
  // no bars lit.
  if (s && s.connecting !== null) return statusIcon("wifi", "Wi-Fi, connecting", 0);
  if (s) return statusIcon("wifi.slash", s.enabled ? "Wi-Fi, not connected" : "Wi-Fi is off");
  return null;
}

export function barStatus(avail: Readonly<Record<string, Availability<unknown> | undefined>>, wired: boolean): Status {
  const battery = statusState<Battery>(avail, "battery");
  const sound = statusState<Sound>(avail, "sound");
  const awake = statusState<Awake>(avail, "awake");
  const record = statusState<RecordState>(avail, "record");
  const dnd = statusState<{ on: boolean }>(avail, "dnd");
  return {
    // `stopping` still holds a picture of the screen (record.ts recordOn).
    record: record && (record.phase === "on" || record.phase === "stopping") ? statusIcon("record.circle", "Recording the screen") : null,
    awake: awake && awake.on ? statusIcon("cup.and.saucer.fill", "Keep Awake is on") : null,
    quiet: dnd && dnd.on ? statusIcon("moon.fill", "Do Not Disturb is on") : null,
    sound: !sound || !sound.bound ? null
      : sound.muted ? statusIcon("speaker.slash.fill", "Muted")
      : statusIcon("speaker.wave.3.fill", `Volume, ${sound.volume}%`, sound.volume === 0 ? 0 : statusBand(sound.volume)),
    wifi: wifiStatus(avail["wifi"], wired),
    battery: battery ? statusIcon(batterySymbol(battery), `Battery, ${battery.percent}%${battery.charging ? ", charging" : ""}`, -1, `${battery.percent}%`) : null,
  };
}

/** px of each shown icon, its gap before the next included; 0 for one that isn't. `room`: px there is; the percentage goes before any icon. */
export function statusFit(status: Status, room: number, textWidth: number): Record<StatusId, number> & { text: boolean } {
  const out = { record: 0, awake: 0, quiet: 0, sound: 0, wifi: 0, battery: 0, text: false };
  let used = 0;
  for (const id of statusIds) if (status[id]) used += out[id] = statusWidths[id] + statusGap;
  const text = statusTextGap + Math.ceil(textWidth);
  if (status.battery && status.battery.text !== "" && used + text <= room) {
    out.text = true;
    out.battery += text;
    return out;
  }
  for (const id of statusDrops) {
    if (used <= room) break;
    used -= out[id];
    out[id] = 0;
  }
  return out;
}
