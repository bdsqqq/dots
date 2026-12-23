/**
 * the control center's placement config: layout.json, parsed and checked.
 * see ../docs/CONTROLS.md, "place it".
 *
 * a layout is an ordered, nonempty list of slots. a slot's `key` names a
 * placement, not a provider; one vertical may sit in several slots. 1x1, 2x1
 * and 4x1 take one `id`; only 2x2 takes a `group` label and 2–7 distinct
 * `ids`. a slot with one `id` may also host others: `with` lists the verticals
 * whose rows its card shows under its own (the sound card, the microphone).
 * their detail opens there, unless they have a tile too. anything else is rejected with every problem found, each as
 * `path: message` (`slots[2].id: unknown "wfi"`), and the caller keeps the
 * last good layout or the safe fallback: one Wi-Fi disc.
 *
 * pure: no file access. LayoutFile.qml reads and watches the file; grid.ts
 * packs the result.
 */

/**
 * the vertical ids a slot may name, built or not: a slot naming one the
 * registry doesn't have yet is valid and simply isn't drawn (visibleSlots).
 */
export const verticalIds = [
  "network", "bluetooth", "wifi", "tailscale", "syncthing", "sound", "battery", "display", "displays",
  "media", "mic", "dnd", "rotate", "night", "awake", "record",
] as const;
export type VerticalId = (typeof verticalIds)[number];

/** width × height in grid cells. */
export const slotSizes = ["1x1", "2x1", "2x2", "4x1"] as const;
export type SlotSize = (typeof slotSizes)[number];
export type Family = "disc" | "pill" | "member" | "card";

export const familyOf: { readonly [S in SlotSize]: Family } = { "1x1": "disc", "2x1": "pill", "2x2": "member", "4x1": "card" };
export const spanOf: { readonly [S in SlotSize]: { readonly w: number; readonly h: number } } = {
  "1x1": { w: 1, h: 1 },
  "2x1": { w: 2, h: 1 },
  "2x2": { w: 2, h: 2 },
  "4x1": { w: 4, h: 1 },
};

/** which families each vertical can draw. today every vertical supports all four. */
export const supports: { readonly [V in VerticalId]: readonly Family[] } = {
  network: ["disc", "pill", "member", "card"],
  bluetooth: ["disc", "pill", "member", "card"],
  wifi: ["disc", "pill", "member", "card"],
  tailscale: ["disc", "pill", "member", "card"],
  syncthing: ["disc", "pill", "member", "card"],
  sound: ["disc", "pill", "member", "card"],
  battery: ["disc", "pill", "member", "card"],
  display: ["disc", "pill", "member", "card"],
  displays: ["disc", "pill", "member", "card"],
  media: ["disc", "pill", "member", "card"],
  mic: ["disc", "pill", "member", "card"],
  dnd: ["disc", "pill", "member", "card"],
  rotate: ["disc", "pill", "member", "card"],
  night: ["disc", "pill", "member", "card"],
  awake: ["disc", "pill", "member", "card"],
  record: ["disc", "pill", "member", "card"],
};

export type SingleSlot = { readonly key: string; readonly size: "1x1" | "2x1" | "4x1"; readonly id: VerticalId; readonly with?: readonly VerticalId[] };
export type GroupSlot = { readonly key: string; readonly size: "2x2"; readonly group: string; readonly ids: readonly VerticalId[] };
export type Slot = SingleSlot | GroupSlot;
export type Layout = { readonly slots: readonly Slot[] };

export type LayoutResult = { readonly ok: true; readonly layout: Layout } | { readonly ok: false; readonly errors: readonly string[] };

/** used when the file has never parsed: one Wi-Fi disc. */
export const fallbackLayout: Layout = { slots: [{ key: "wifi", size: "1x1", id: "wifi" }] };

/** the 2x2 with its own tile (grid.ts connectivity), and the radios that tile switches. */
export const radioGroupKey = "links";
export const radioIds: readonly VerticalId[] = ["wifi", "bluetooth"];

export const groupMin = 2;
export const groupMax = 7;

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

function quote(value: unknown): string {
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text.length > 40 ? text.slice(0, 37) + "..." : text;
}

function isVertical(id: unknown): id is VerticalId {
  return typeof id === "string" && (verticalIds as readonly string[]).includes(id);
}

function isSize(size: unknown): size is SlotSize {
  return typeof size === "string" && (slotSizes as readonly string[]).includes(size);
}

const singleFields = ["key", "size", "id", "with"];
const groupFields = ["key", "size", "group", "ids"];

function checkVertical(path: string, id: unknown, size: SlotSize, errors: string[]): id is VerticalId {
  if (typeof id !== "string" || id === "") {
    errors.push(`${path}: expected a vertical id, got ${quote(id)}`);
    return false;
  }
  if (!isVertical(id)) {
    errors.push(`${path}: unknown ${quote(id)} (known: ${verticalIds.join(", ")})`);
    return false;
  }
  if (!supports[id].includes(familyOf[size])) {
    errors.push(`${path}: ${quote(id)} can't be a ${familyOf[size]} (${size})`);
    return false;
  }
  return true;
}

/** the verticals a slot's card hosts: known, each once, not the slot's own. */
function checkWith(at: string, list: unknown, id: unknown, errors: string[]): void {
  if (!Array.isArray(list) || list.length === 0) {
    errors.push(`${at}: expected a nonempty list of vertical ids, got ${quote(list)}`);
    return;
  }
  list.forEach((guest, i) => {
    if (!isVertical(guest)) errors.push(`${at}[${i}]: unknown ${quote(guest)} (known: ${verticalIds.join(", ")})`);
    else if (guest === id) errors.push(`${at}[${i}]: ${quote(guest)} is the slot's own`);
    else if (list.indexOf(guest) !== i) errors.push(`${at}[${i}]: repeats ${quote(guest)}`);
  });
}

function parseSlot(raw: unknown, at: string, errors: string[]): Slot | undefined {
  if (!isRecord(raw)) {
    errors.push(`${at}: expected an object, got ${quote(raw)}`);
    return undefined;
  }
  const before = errors.length;
  const { key, size } = raw;
  if (typeof key !== "string" || key === "") errors.push(`${at}.key: expected a nonempty string, got ${quote(key)}`);
  if (!isSize(size)) {
    errors.push(`${at}.size: ${quote(size)} isn't one of ${slotSizes.join(", ")}`);
    // the size picks the shape; still report what's wrong regardless of it.
    const any = [...new Set([...singleFields, ...groupFields])];
    for (const field of Object.keys(raw)) if (!any.includes(field)) errors.push(`${at}.${field}: unknown field`);
    // no flat(): Qt 6.12's QML engine lacks it (this runs from GridLogic.js).
    const ids: unknown[] = "id" in raw ? [raw["id"]] : [];
    if (Array.isArray(raw["ids"])) ids.push(...raw["ids"]);
    for (const id of ids)
      if (typeof id !== "string" || !isVertical(id)) errors.push(`${at}: unknown vertical ${quote(id)} (known: ${verticalIds.join(", ")})`);
    return undefined;
  }
  const allowed = size === "2x2" ? groupFields : singleFields;
  for (const field of Object.keys(raw)) {
    if (allowed.includes(field)) continue;
    const hint =
      size === "2x2" && field === "id"
        ? `; a 2x2 takes "group" and "ids"`
        : size === "2x2" && field === "with"
          ? `; only a slot with one "id" hosts others`
        : size !== "2x2" && (field === "group" || field === "ids")
          ? `; only a 2x2 takes "${field}", ${size} takes one "id"`
          : "";
    errors.push(`${at}.${field}: unknown field${hint}`);
  }

  if (size !== "2x2") {
    if (!("id" in raw)) errors.push(`${at}.id: missing; a ${size} takes one vertical id`);
    else checkVertical(`${at}.id`, raw["id"], size, errors);
    if ("with" in raw) checkWith(`${at}.with`, raw["with"], raw["id"], errors);
    if (errors.length !== before) return undefined;
    const slot = { key: key as string, size, id: raw["id"] as VerticalId };
    return "with" in raw ? Object.assign(slot, { with: raw["with"] as VerticalId[] }) : slot;
  }

  const { group, ids } = raw;
  if (typeof group !== "string" || group.trim() === "") errors.push(`${at}.group: expected a nonempty label, got ${quote(group)}`);
  if (!Array.isArray(ids)) {
    errors.push(`${at}.ids: expected ${groupMin}–${groupMax} vertical ids, got ${quote(ids)}`);
  } else {
    if (ids.length < groupMin || ids.length > groupMax) errors.push(`${at}.ids: ${ids.length} ids; a group takes ${groupMin}–${groupMax}`);
    const seen = new Map<string, number>();
    ids.forEach((id, i) => {
      if (!checkVertical(`${at}.ids[${i}]`, id, size, errors)) return;
      const first = seen.get(id);
      if (first !== undefined) errors.push(`${at}.ids[${i}]: repeats ${quote(id)} from ids[${first}]; group members are distinct`);
      else seen.set(id, i);
    });
    // the one group drawn today shows both radios, so it has to hold both.
    if (key === radioGroupKey) for (const id of radioIds) if (!ids.includes(id)) errors.push(`${at}.ids: "${key}" draws the ${id} radio; add ${quote(id)}`);
  }
  return errors.length === before ? { key: key as string, size, group: group as string, ids: ids as VerticalId[] } : undefined;
}

/** checks a parsed JSON value. reports every problem, not just the first. */
export function parseLayout(raw: unknown): LayoutResult {
  const errors: string[] = [];
  if (!isRecord(raw)) return { ok: false, errors: [`layout: expected an object with "slots", got ${quote(raw)}`] };
  for (const field of Object.keys(raw)) if (field !== "slots") errors.push(`${field}: unknown field; a layout has only "slots"`);
  const slots = raw["slots"];
  if (!Array.isArray(slots) || slots.length === 0) {
    errors.push(`slots: expected a nonempty list, got ${quote(slots)}`);
    return { ok: false, errors };
  }
  const parsed: Slot[] = [];
  const keys = new Map<string, number>();
  slots.forEach((rawSlot, i) => {
    const slot = parseSlot(rawSlot, `slots[${i}]`, errors);
    const key = isRecord(rawSlot) ? rawSlot["key"] : undefined;
    if (typeof key === "string" && key !== "") {
      const first = keys.get(key);
      if (first !== undefined) errors.push(`slots[${i}].key: repeats ${quote(key)} from slots[${first}]; keys name one placement each`);
      else keys.set(key, i);
    }
    if (slot) parsed.push(slot);
  });
  return errors.length === 0 ? { ok: true, layout: { slots: parsed } } : { ok: false, errors };
}

/** parses JSON text, then checks it. */
export function parseLayoutText(text: string): LayoutResult {
  if (text.trim() === "") return { ok: false, errors: ["layout: file is empty"] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`layout: invalid JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }
  return parseLayout(raw);
}

export type LayoutRead = {
  readonly layout: Layout;
  /** "" when the text was good; otherwise every problem, one per line. */
  readonly error: string;
  /** where `layout` came from: this text, the previous good one, or the built-in Wi-Fi disc. */
  readonly source: "file" | "last-good" | "fallback";
};

/** the layout to show after reading `text`: the new one if valid, else the last good one, else the fallback. */
export function readLayout(text: string, lastGood: Layout | null): LayoutRead {
  const result = parseLayoutText(text);
  if (result.ok) return { layout: result.layout, error: "", source: "file" };
  return { layout: lastGood ?? fallbackLayout, error: result.errors.join("\n"), source: lastGood ? "last-good" : "fallback" };
}

/**
 * the slots worth packing: `built` is the registry's ids. a slot whose
 * vertical isn't there is dropped before packing, so it leaves no hole; a
 * group keeps the members that are, and goes with its last one. a card hosts
 * only those that are, too.
 */
export function visibleSlots(slots: readonly Slot[], built: readonly string[]): Slot[] {
  const out: Slot[] = [];
  for (const slot of slots) {
    if (slot.size !== "2x2") {
      if (built.includes(slot.id)) out.push(slot.with ? Object.assign({}, slot, { with: slot.with.filter((id) => built.includes(id)) }) : slot);
      continue;
    }
    const ids = slot.ids.filter((id) => built.includes(id));
    if (ids.length > 0) out.push({ key: slot.key, size: slot.size, group: slot.group, ids });
  }
  return out;
}

/** a slot's target, for keeping expansion across a reload: its id, or its group's ids. */
export function slotTarget(slot: Slot): string {
  return slot.size === "2x2" ? slot.ids.join(",") : slot.id;
}

/** keep `expanded` across a reload only if its key survives with the same target. */
export function keepExpansion(previous: Layout, next: Layout, expanded: string | null): string | null {
  if (expanded === null) return null;
  const before = previous.slots.find((s) => s.key === expanded);
  const after = next.slots.find((s) => s.key === expanded);
  return before && after && slotTarget(before) === slotTarget(after) ? expanded : null;
}
