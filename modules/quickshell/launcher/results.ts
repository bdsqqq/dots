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
import { foldItem, maskFields, needles, rankFolded, rankItem, rankings, type Fields, type MatchKey } from "./match.ts";
import type { SymbolName } from "../symbols/names.ts";

/** an external program, never the shell's own ipc for a vertical's operation. */
export type Argv = readonly string[];
/** a vertical's operation (../verticals/vertical.ts `ops`), asked of the registry in the shell itself. plain data: build.ts writes it out. */
export type OpCall = { readonly vertical: string; readonly op: string; readonly input: unknown };
export type Step = Argv | OpCall;

export type Scope =
  | { readonly kind: "root" }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "command"; readonly commandId: string };

/** workflow as data: the qml performs these, nothing here runs anything. */
export type Action =
  | { readonly kind: "launch"; readonly appId: string }
  | { readonly kind: "exec"; readonly commandId: string; readonly steps: readonly Step[] }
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
  /** what choosing it does, instead of the command's steps. */
  readonly call?: OpCall | undefined;
};

/**
 * argv steps are templates: `{percent}` (0-100), `{fraction}` (0.00-1.00) and
 * `{id}` (the chosen option) are filled before running. a call isn't: a percent
 * command puts its number in the input (`withPercent`), and an option brings its
 * own call, so a command whose options all do has no steps.
 */
export type Command = {
  readonly id: string;
  readonly title: string;
  readonly icon: SymbolName;
  readonly tags: readonly string[];
  readonly keywords?: readonly string[] | undefined;
  readonly steps: readonly Step[];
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

/** a row and what finds it. */
type Entry<T> = {
  readonly source: T;
  readonly row: Result;
  /** folded by the first query that ranks it, or by foldCatalog. */
  fields: Fields | null;
};

/**
 * everything the root and tag lists show, kept while the app list stays as it
 * is: a key only ranks and sorts, and hands out these same rows. what a list
 * needs is worked out by the first one that does, as opening must not wait for it.
 */
export type Catalog = {
  readonly source: readonly Command[];
  readonly commands: readonly Entry<Command>[];
  readonly tags: readonly Entry<{ readonly title: string }>[];
  readonly apps: readonly Entry<App>[];
  readonly appIds: readonly string[];
  /** the root list for a blank query. */
  blank: readonly Result[] | null;
  /** each one's place among equal ranks, commands then tags then apps: group, then title. equal titles share one. */
  order: readonly number[] | null;
  /** foldCatalog has been over it. */
  folded: boolean;
};

export type Search = {
  readonly query: string;
  readonly scope: Scope;
  /** dynamic options keyed by provider name, e.g. "audio-sinks", "vertical:mic". */
  readonly providers: Readonly<Record<string, readonly Choice[]>>;
};
export type Input = Search & { readonly apps: readonly App[]; readonly commands: readonly Command[] };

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

function isCall(step: Step): step is OpCall {
  return "vertical" in step;
}

/** the number is the input, or its `percent` where the input also says of what. */
function withPercent(step: Step, percent: number): Step {
  if (!isCall(step)) return step;
  const input = typeof step.input === "object" && step.input !== null ? Object.assign({}, step.input, { percent }) : percent;
  return { vertical: step.vertical, op: step.op, input };
}

function fillSteps(steps: readonly Step[], values: Readonly<Record<string, string>>): Step[] {
  return steps.map((step) => isCall(step) ? step : step.map((arg) => arg.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)));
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
      steps: fillSteps(command.steps.map((step) => withPercent(step, value)), { percent: String(value), fraction: (value / 100).toFixed(2) }),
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

/** each title's place in locale order, from `first`; equal titles share one. */
function titleOrder(titles: readonly string[], first: number): number[] {
  const sorted = titles.map((title, index) => ({ title, index })).sort((a, b) => a.title.localeCompare(b.title));
  const order: number[] = titles.map(() => first);
  for (let i = 1, place = first; i < sorted.length; i++) {
    if (sorted[i]!.title.localeCompare(sorted[i - 1]!.title) !== 0) place += 1;
    order[sorted[i]!.index] = place;
  }
  return order;
}

/**
 * rank, drop non-matches, then higher rank, then group order, then title.
 * qml's sort isn't stable: what ties lands wherever its passes leave it, which
 * depends on what goes in. so equal titles compare equal (no tiebreak of their
 * own) and matches go in as listed, or same-named apps would trade places.
 */
type Candidate = { readonly row: Result; readonly rank: number; readonly order: number };
function sortCandidates(candidates: Candidate[]): Result[] {
  return candidates.sort((a, b) => b.rank - a.rank || a.order - b.order).map((candidate) => candidate.row);
}

function tagsOf(commands: readonly Command[]): string[] {
  const seen: string[] = [];
  for (const command of commands) for (const tag of command.tags) if (!seen.includes(tag)) seen.push(tag);
  return seen;
}

/** nothing a row shows or is found by has changed. */
function sameApp(a: App, b: App): boolean {
  if (a.id !== b.id || a.name !== b.name || a.genericName !== b.genericName || a.icon !== b.icon) return false;
  const x = a.keywords ?? [];
  const y = b.keywords ?? [];
  return x.length === y.length && x.every((word, i) => word === y[i]);
}

// the last catalog, one for every screen's launcher (qml shares this script).
let latest: Catalog | null = null;

/**
 * the catalog for this app list. an app that didn't change keeps its entry, and
 * a list that didn't change keeps its catalog, so a rescan costs what it changed.
 */
export function prepare(apps: readonly App[], commands: readonly Command[]): Catalog {
  const last = latest !== null && latest.source === commands ? latest : null;
  let same = last !== null && last.apps.length === apps.length;
  let at = 0;
  const appEntries = apps.map((app, i): Entry<App> => {
    // a copy: qml's lists are live, so an app changed in place would equal itself.
    const source: App = { id: app.id, name: app.name, genericName: app.genericName, keywords: app.keywords?.slice(), icon: app.icon };
    if (last !== null) {
      // most sit where they did, or next to it.
      let found = last.appIds.indexOf(app.id, at);
      if (found < 0) found = last.appIds.indexOf(app.id);
      const entry = last.apps[found];
      if (entry) {
        at = found + 1;
        if (sameApp(entry.source, source)) {
          if (found !== i) same = false;
          return entry;
        }
      }
    }
    same = false;
    return { source, row: appResult(source), fields: null };
  });
  if (last !== null && same) return last;
  latest = {
    source: commands,
    commands: last?.commands ?? commands.map((command) => ({ source: command, row: commandResult(command), fields: null })),
    tags: last?.tags ?? tagsOf(commands).map((tag) => ({ source: { title: tag }, row: tagResult(tag, commands), fields: null })),
    apps: appEntries,
    appIds: appEntries.map((entry) => entry.source.id),
    blank: null,
    order: null,
    folded: false,
  };
  return latest;
}

function blankOf(catalog: Catalog): readonly Result[] {
  if (catalog.blank === null) {
    const byTitle = catalog.apps.map(({ row }) => ({ row, title: row.title.toLowerCase() })).sort((a, b) => a.title.localeCompare(b.title));
    // touch-first: groups to drill into, then every app.
    catalog.blank = [...catalog.tags, ...byTitle].map((entry) => entry.row);
  }
  return catalog.blank;
}

function orderOf(catalog: Catalog): readonly number[] {
  if (catalog.order === null) {
    let first = 0;
    const order: number[] = [];
    for (const entries of [catalog.commands, catalog.tags, catalog.apps]) {
      for (const place of titleOrder(entries.map((entry) => entry.row.title), first)) order.push(place);
      first += entries.length;
    }
    catalog.order = order;
  }
  return catalog.order;
}

function fieldsOf<T>(entry: Entry<T>, keys: readonly MatchKey<T>[]): Fields {
  if (entry.fields === null) entry.fields = foldItem(entry.source, keys);
  return entry.fields;
}

/** what the first key would otherwise work out, and the masks, for when nothing moves. */
export function foldCatalog(catalog: Catalog): void {
  if (catalog.folded) return;
  catalog.folded = true;
  orderOf(catalog);
  const fold = <T>(entries: readonly Entry<T>[], keys: readonly MatchKey<T>[]): void => {
    for (const entry of entries) maskFields(fieldsOf(entry, keys));
  };
  fold(catalog.commands, commandKeys);
  fold(catalog.tags, titleKey);
  fold(catalog.apps, appKeys);
}

function rootResults(catalog: Catalog, input: Search): Result[] {
  const query = needles(input.query);
  // the same rows in a list of their own: qml only notices a new list.
  if (query.length === 0) return blankOf(catalog).slice();

  const candidates: Candidate[] = [];
  const percent = splitPercent(input.query);
  if (percent && percent.rest.length > 0) {
    const named = needles(percent.rest);
    const rows: { readonly row: Result; readonly rank: number }[] = [];
    for (const entry of catalog.commands) {
      if (entry.source.kind !== "percent") continue;
      const rank = rankFolded(fieldsOf(entry, commandKeys), named);
      if (rank > rankings.NO_MATCH) rows.push({ row: percentResult(entry.source, percent.value), rank });
    }
    // the first group: before every command, which start at 0.
    const order = titleOrder(rows.map(({ row }) => row.title), -rows.length);
    rows.forEach(({ row, rank }, i) => candidates.push({ row, rank, order: order[i]! }));
  }
  const order = orderOf(catalog);
  let at = 0;
  const add = <T>(entries: readonly Entry<T>[], keys: readonly MatchKey<T>[]): void => {
    for (let i = 0; i < entries.length; i++, at++) {
      const entry = entries[i]!;
      const rank = rankFolded(fieldsOf(entry, keys), query);
      if (rank > rankings.NO_MATCH) candidates.push({ row: entry.row, rank, order: order[at]! });
    }
  };
  add(catalog.commands, commandKeys);
  add(catalog.tags, titleKey);
  add(catalog.apps, appKeys);
  return sortCandidates(candidates);
}

function tagResults(catalog: Catalog, input: Search, tag: string): Result[] {
  const members = catalog.commands.filter((entry) => entry.source.tags.includes(tag));
  const query = needles(input.query);
  if (query.length === 0) return members.map(({ row }) => row);
  const order = titleOrder(members.map(({ row }) => row.title), 0);
  return sortCandidates(
    members
      .map((entry, i) => ({ row: entry.row, rank: rankFolded(fieldsOf(entry, commandKeys), query), order: order[i]! }))
      .filter(({ rank }) => rank > rankings.NO_MATCH),
  );
}

function choicesFor(command: Command & { readonly kind: "choose" }, input: Search): readonly Choice[] {
  return "options" in command.source ? command.source.options : (input.providers[command.source.provider] ?? []);
}

function commandScopeResults(catalog: Catalog, input: Search, commandId: string): Result[] {
  const command = catalog.source.find((candidate) => candidate.id === commandId);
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
          action: { kind: "exec", commandId: command.id, steps: choice.call ? [choice.call] : fillSteps(command.steps, { id: choice.id }) },
        } satisfies Result,
      }));
      if (query.length === 0) return rows.map((row) => row.result);
      const order = titleOrder(rows.map((row) => row.result.title), 0);
      return sortCandidates(
        rows
          .map((row, i) => ({ row: row.result, rank: rankItem(row.choice, titleKey, query), order: order[i]! }))
          .filter(({ rank }) => rank > rankings.NO_MATCH),
      );
    }
  }
}

/** the rows for this query in this scope, best first. */
export function search(catalog: Catalog, input: Search): Result[] {
  switch (input.scope.kind) {
    case "root":
      return rootResults(catalog, input);
    case "tag":
      return tagResults(catalog, input, input.scope.tag);
    case "command":
      return commandScopeResults(catalog, input, input.scope.commandId);
  }
}

/** search, for who has no catalog to keep. */
export function results(input: Input): Result[] {
  return search(prepare(input.apps, input.commands), input);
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
