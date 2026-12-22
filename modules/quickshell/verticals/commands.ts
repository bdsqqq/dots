/**
 * the launcher entries verticals bring themselves: each definition's
 * `commands`, once it's built. ../launcher/commands.ts spreads the result, so
 * a new vertical edits neither file. rerun ../launcher/build.ts after a
 * change: it writes this list into LauncherLogic.js as data.
 */
import type { Command } from "../launcher/results.ts";
import { allVerticals } from "./registry.ts";
import type { AnyVertical } from "./vertical.ts";

export function commandsOf(list: readonly AnyVertical[]): Command[] {
  const out: Command[] = [];
  for (const v of list) if (v.built !== false) out.push(...(v.commands ?? []));
  return out;
}

export const verticalCommands: readonly Command[] = commandsOf(allVerticals);
