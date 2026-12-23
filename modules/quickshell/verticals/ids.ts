/**
 * opaque row handles shared by the verticals that list devices: FNV-1a over
 * the parts that make a row the same thing (a mac, a node id + name), never
 * an index or the raw address. a recycled node id with another name gets
 * another handle, so an old handle is stale instead of retargeting.
 */
export function opaqueId(prefix: string, parts: readonly string[]): string {
  const key = parts.join("\u0000");
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${prefix}${h.toString(36)}`;
}

export function handlePattern(prefix: string): RegExp {
  return new RegExp(`^${prefix}[0-9a-z]{1,7}$`);
}

export const isRecord = (raw: unknown): raw is Record<string, unknown> => typeof raw === "object" && raw !== null && !Array.isArray(raw);
export const clampPercent = (n: number, min = 0, max = 100): number => Math.max(min, Math.min(max, Math.round(n)));

/**
 * a name another machine chose, as one line of plain text: no control
 * characters, nothing that turns the text around it (bidi), not endless.
 */
export const plainName = (raw: unknown): string =>
  typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, " ").trim().slice(0, 64) : "";
