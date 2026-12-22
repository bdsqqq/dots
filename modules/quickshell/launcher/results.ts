/**
 * what the launcher shows for a query, and what selecting each row does.
 * pure: the qml supplies apps, commands and dynamic choices (audio sinks) as
 * data and only renders the rows and performs their actions.
 *
 * multi-step: commands that need a value (percent, a choice, a confirmation)
 * open their own scope instead of running. at the root, a trailing number
 * fills a percent command directly, so "volume 80" or "audio 80" runs
 * without the extra step.
 */
import { rankItem, rankings, type MatchKey } from "./match.ts";
import type { SymbolName } from "../symbols/names.ts";

export type Argv = readonly string[];

export type Scope =
  | { readonly kind: "root" }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "command"; readonly commandId: string };

/** workflow as data: the qml performs these, nothing here runs anything. */
export type Action =
  | { readonly kind: "launch"; readonly appId: string }
  | { readonly kind: "exec"; readonly commandId: string; readonly steps: readonly Argv[] }
  | { readonly kind: "enter"; readonly scope: Scope; readonly title: string };

/**
 * apps keep their own (themed) icon; everything the shell owns draws an
 * SF Symbol from Apple's layers (../symbols/Symbol.qml).
 */
export type Icon = { readonly kind: "app"; readonly name: string } | { readonly kind: "symbol"; readonly name: SymbolName };

export type Result = {
  readonly key: string;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: Icon;
  readonly action: Action;
};

export type App = {
  readonly id: string;
  readonly name: string;
  readonly genericName?: string | null | undefined;
  readonly keywords?: readonly string[] | null | undefined;
  readonly icon?: string | null | undefined;
};

export type Choice = {
  readonly id: string;
  readonly title: string;
  readonly current?: boolean | undefined;
  /** overrides the command's symbol for this option, e.g. wifi.slash for "off". */
  readonly icon?: SymbolName | undefined;
};

/**
 * steps are argv templates: `{percent}` (0-100), `{fraction}` (0.00-1.00) and
 * `{id}` (the chosen option) are filled before running.
 */
export type Command = {
  readonly id: string;
  readonly title: string;
  readonly icon: SymbolName;
  readonly tags: readonly string[];
  readonly keywords?: readonly string[] | undefined;
  readonly steps: readonly Argv[];
} & (
  | { readonly kind: "run" }
  | { readonly kind: "confirm"; readonly confirm: string }
  | { readonly kind: "percent"; readonly min: number; readonly max: number; readonly presets: readonly number[] }
  | {
      readonly kind: "choose";
      /** `provider`: "audio-sinks", or "vertical:<id>" for a vertical's own `choices` (../verticals/vertical.ts). */
      readonly source: { readonly provider: string } | { readonly options: readonly Choice[] };
    }
);

/**
 * the symbol for each tag group; unknown tags borrow their first command's.
 * filled variants where SF Symbols has one: they read better at small sizes.
 */
export const tagSymbols: Readonly<Record<string, SymbolName>> = {
  sound: "speaker.wave.3.fill",
  system: "gearshape.fill",
  bluetooth: "bluetooth",
  display: "sun.max.fill",
  power: "power.circle.fill",
  network: "globe.americas.fill",
  shell: "inset.filled.topthird.rectangle",
};

export type Input = {
  readonly query: string;
  readonly scope: Scope;
  readonly apps: readonly App[];
  readonly commands: readonly Command[];
  /** dynamic options keyed by provider name, e.g. "audio-sinks", "vertical:mic". */
  readonly providers: Readonly<Record<string, readonly Choice[]>>;
};

const commandKeys: readonly MatchKey<Command>[] = [
  { values: (command) => [command.title] },
  { values: (command) => command.keywords ?? [], maxRanking: rankings.WORD_STARTS_WITH },
  { values: (command) => command.tags, maxRanking: rankings.CONTAINS },
];
const appKeys: readonly MatchKey<App>[] = [
  { values: (app) => [app.name] },
  { values: (app) => [app.genericName, ...(app.keywords ?? [])], maxRanking: rankings.CONTAINS },
];
const titleKey: readonly MatchKey<{ readonly title: string }>[] = [{ values: (item) => [item.title] }];

/** "80", "80%", "volume 80", "audio 80 %". the rest is what names the command. */
export function splitPercent(query: string): { readonly rest: string; readonly value: number } | null {
  const match = /^(?:(.*\S)\s+)?(\d{1,3})\s*%?$/.exec(query.trim());
  if (!match) return null;
  return { rest: match[1] ?? "", value: Number(match[2]) };
}

function symbolIcon(name: SymbolName): Icon {
  return { kind: "symbol", name };
}

function fillSteps(steps: readonly Argv[], values: Readonly<Record<string, string>>): Argv[] {
  return steps.map((argv) => argv.map((arg) => arg.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)));
}

function commandSubtitle(command: Command): string {
  return command.tags.join(" · ");
}

function commandAction(command: Command): Action {
  return command.kind === "run"
    ? { kind: "exec", commandId: command.id, steps: command.steps }
    : { kind: "enter", scope: { kind: "command", commandId: command.id }, title: command.title };
}

function commandResult(command: Command): Result {
  return {
    key: `command:${command.id}`,
    title: command.title,
    subtitle: commandSubtitle(command),
    icon: symbolIcon(command.icon),
    action: commandAction(command),
  };
}

function percentResult(command: Command & { readonly kind: "percent" }, requested: number): Result {
  const value = Math.min(command.max, Math.max(command.min, Math.round(requested)));
  return {
    key: `percent:${command.id}:${value}`,
    title: `set ${command.title} to ${value}%`,
    subtitle: commandSubtitle(command),
    icon: symbolIcon(command.icon),
    action: {
      kind: "exec",
      commandId: command.id,
      steps: fillSteps(command.steps, { percent: String(value), fraction: (value / 100).toFixed(2) }),
    },
  };
}

function tagResult(tag: string, commands: readonly Command[]): Result {
  const members = commands.filter((command) => command.tags.includes(tag));
  return {
    key: `tag:${tag}`,
    title: tag,
    subtitle: members.map((command) => command.title).join(", "),
    icon: symbolIcon(tagSymbols[tag] ?? members[0]?.icon ?? "gearshape.fill"),
    action: { kind: "enter", scope: { kind: "tag", tag }, title: tag },
  };
}

function appResult(app: App): Result {
  return {
    key: `app:${app.id}`,
    title: app.name,
    subtitle: app.genericName ?? "",
    icon: { kind: "app", name: app.icon ?? "" },
    action: { kind: "launch", appId: app.id },
  };
}

/** rank, drop non-matches, then higher rank, then group order, then title. */
type Candidate = { readonly result: Result; readonly rank: number; readonly group: number };
function sortCandidates(candidates: readonly Candidate[]): Result[] {
  return candidates
    .filter((candidate) => candidate.rank > rankings.NO_MATCH)
    .slice()
    .sort((a, b) => b.rank - a.rank || a.group - b.group || a.result.title.localeCompare(b.result.title))
    .map((candidate) => candidate.result);
}

function tagsOf(commands: readonly Command[]): string[] {
  const seen: string[] = [];
  for (const command of commands) for (const tag of command.tags) if (!seen.includes(tag)) seen.push(tag);
  return seen;
}

function byTitle(a: Result, b: Result): number {
  return a.title.toLowerCase().localeCompare(b.title.toLowerCase());
}

function rootResults(input: Input): Result[] {
  const query = input.query.trim();
  const tags = tagsOf(input.commands);
  if (query.length === 0) {
    // touch-first: groups to drill into, then every app.
    return [...tags.map((tag) => tagResult(tag, input.commands)), ...input.apps.map(appResult).sort(byTitle)];
  }

  const candidates: Candidate[] = [];
  const percent = splitPercent(query);
  if (percent && percent.rest.length > 0) {
    for (const command of input.commands) {
      if (command.kind !== "percent") continue;
      const rank = rankItem(command, commandKeys, percent.rest);
      candidates.push({ result: percentResult(command, percent.value), rank, group: 0 });
    }
  }
  for (const command of input.commands) {
    candidates.push({ result: commandResult(command), rank: rankItem(command, commandKeys, query), group: 1 });
  }
  for (const tag of tags) {
    candidates.push({ result: tagResult(tag, input.commands), rank: rankItem({ title: tag }, titleKey, query), group: 2 });
  }
  for (const app of input.apps) {
    candidates.push({ result: appResult(app), rank: rankItem(app, appKeys, query), group: 3 });
  }
  return sortCandidates(candidates);
}

function tagResults(input: Input, tag: string): Result[] {
  const members = input.commands.filter((command) => command.tags.includes(tag));
  if (input.query.trim().length === 0) return members.map(commandResult);
  return sortCandidates(
    members.map((command) => ({ result: commandResult(command), rank: rankItem(command, commandKeys, input.query), group: 0 })),
  );
}

function choicesFor(command: Command & { readonly kind: "choose" }, input: Input): readonly Choice[] {
  return "options" in command.source ? command.source.options : (input.providers[command.source.provider] ?? []);
}

function commandScopeResults(input: Input, commandId: string): Result[] {
  const command = input.commands.find((candidate) => candidate.id === commandId);
  if (!command) return [];
  const query = input.query.trim();

  switch (command.kind) {
    case "run":
      return [commandResult(command)];
    case "confirm":
      return [
        {
          key: `confirm:${command.id}`,
          title: command.confirm,
          subtitle: command.title,
          icon: symbolIcon(command.icon),
          action: { kind: "exec", commandId: command.id, steps: command.steps },
        },
      ];
    case "percent": {
      const typed = splitPercent(query);
      if (typed && typed.rest.length === 0) return [percentResult(command, typed.value)];
      return command.presets.map((preset) => percentResult(command, preset));
    }
    case "choose": {
      const rows = choicesFor(command, input).map((choice) => ({
        choice,
        result: {
          key: `choice:${command.id}:${choice.id}`,
          title: choice.title,
          subtitle: choice.current ? "current" : "",
          icon: symbolIcon(choice.icon ?? command.icon),
          action: { kind: "exec", commandId: command.id, steps: fillSteps(command.steps, { id: choice.id }) },
        } satisfies Result,
      }));
      if (query.length === 0) return rows.map((row) => row.result);
      return sortCandidates(rows.map((row) => ({ result: row.result, rank: rankItem(row.choice, titleKey, query), group: 0 })));
    }
  }
}

/** the rows for this query in this scope, best first. */
export function results(input: Input): Result[] {
  switch (input.scope.kind) {
    case "root":
      return rootResults(input);
    case "tag":
      return tagResults(input, input.scope.tag);
    case "command":
      return commandScopeResults(input, input.scope.commandId);
  }
}

/**
 * the providers this scope reads, so the qml only tracks (and refreshes on)
 * live data that's on screen: the root and tag lists never show choices.
 */
export function providersFor(scope: Scope, commands: readonly Command[]): string[] {
  if (scope.kind !== "command") return [];
  const command = commands.find((candidate) => candidate.id === scope.commandId);
  if (!command || command.kind !== "choose" || !("provider" in command.source)) return [];
  return [command.source.provider];
}
