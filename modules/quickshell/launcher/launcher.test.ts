import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { foldItem, maskFields, needles, rankFolded, rankItem, rankString, rankings, type MatchKey } from "./match.ts";
import { foldCatalog, prepare, results, search, splitPercent, type App, type Command, type Input, type Result, type Scope, type Step } from "./results.ts";
import { commands } from "./commands.ts";
import { render } from "./build.ts";
import { tagSymbols } from "./results.ts";
import { symbolNames, type SymbolName } from "../symbols/names.ts";

const apps: App[] = [
  { id: "steam.desktop", name: "Steam", genericName: "Game Launcher" },
  { id: "helium.desktop", name: "Helium", genericName: "Web Browser" },
  { id: "ghostty.desktop", name: "Ghostty", genericName: "Terminal" },
  { id: "cp.desktop", name: "Cyberpunk 2077" },
];
const control = (vertical: string, op: string, input: unknown): Step => ({ vertical, op, input });
const providers = {
  "vertical:sound": [
    { id: "s1", title: "Speaker", current: true, call: { vertical: "sound", op: "selectOutput", input: "s1" } },
    { id: "s2", title: "Nothing Ear", call: { vertical: "sound", op: "selectOutput", input: "s2" } },
  ],
};
const root: Scope = { kind: "root" };
const run = (query: string, scope: Scope = root, extra: Partial<Input> = {}): Result[] =>
  results({ query, scope, apps, commands, providers, ...extra });
const titles = (rows: readonly Result[]): string[] => rows.map((row) => row.title);
const steps = (row: Result | undefined): readonly Step[] => {
  assert.ok(row, "expected a row");
  assert.equal(row.action.kind, "exec");
  return row.action.kind === "exec" ? row.action.steps : [];
};

test("match-sorter tiers, best to worst", () => {
  assert.equal(rankString("Steam", "Steam"), rankings.CASE_SENSITIVE_EQUAL);
  assert.equal(rankString("Steam", "steam"), rankings.EQUAL);
  assert.equal(rankString("Steam", "ste"), rankings.STARTS_WITH);
  assert.equal(rankString("output device", "dev"), rankings.WORD_STARTS_WITH);
  assert.equal(rankString("Bahamas", "ham"), rankings.CONTAINS);
  assert.equal(rankString("United States", "us"), rankings.ACRONYM);
  const fuzzy = rankString("Zimbabwe", "iw");
  assert.ok(fuzzy > rankings.MATCHES && fuzzy < rankings.ACRONYM);
  assert.equal(rankString("Kuwait", "iw"), rankings.NO_MATCH);
  assert.equal(rankString("ab", "abc"), rankings.NO_MATCH);
});

test("closer fuzzy matches rank higher, and maxRanking caps weak keys", () => {
  assert.ok(rankString("blueth", "bt") > rankString("brightness", "bt"));
  const keys: MatchKey<{ t: string; tag: string }>[] = [
    { values: (x) => [x.t] },
    { values: (x) => [x.tag], maxRanking: rankings.CONTAINS },
  ];
  assert.equal(rankItem({ t: "volume", tag: "sound" }, keys, "sound"), rankings.CONTAINS);
});

test("every word of a multi-word query must match some key", () => {
  const keys: MatchKey<{ t: string; k: string }>[] = [{ values: (x) => [x.t, x.k] }];
  assert.ok(rankItem({ t: "output device", k: "audio" }, keys, "audio output") > rankings.NO_MATCH);
  assert.equal(rankItem({ t: "output device", k: "audio" }, keys, "audio xyz"), rankings.NO_MATCH);
});

/** the ranking spelled out, splitting and lowercasing every time: what folding must equal. */
function plainRank(value: string, query: string): number {
  if (query.length > value.length) return rankings.NO_MATCH;
  if (value === query) return rankings.CASE_SENSITIVE_EQUAL;
  const v = value.toLowerCase();
  const q = query.toLowerCase();
  if (v === q) return rankings.EQUAL;
  if (v.startsWith(q)) return rankings.STARTS_WITH;
  if (v.split(/[\s\-_.:/]+/).some((word) => word.startsWith(q))) return rankings.WORD_STARTS_WITH;
  if (v.includes(q)) return rankings.CONTAINS;
  if (q.length === 1) return rankings.NO_MATCH;
  if (v.split(/[\s-]+/).map((word) => word.charAt(0)).join("").includes(q)) return rankings.ACRONYM;
  const places: number[] = [];
  for (let i = 0; i < q.length; i++) {
    const place = v.indexOf(q.charAt(i), (places.at(-1) ?? -1) + 1);
    if (place < 0) return rankings.NO_MATCH;
    places.push(place);
  }
  return rankings.MATCHES + 1 / Math.max(1, places.at(-1)! - places[0]!);
}

test("folding and its character masks never change a rank", () => {
  let seed = 1;
  const pick = <T>(from: readonly T[]): T => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return from[(seed >> 8) % from.length]!;
  };
  // few enough letters to collide; İ lowercases to two units, \u0301 combines,
  // and "1" shares a mask bit with "q".
  const letters = [..."aabbcqQAB1éİßΣ日 \t-_.:/", "\u0301", "\u00a0", "\u00e1", "\u2003", "😀"];
  const word = (max: number): string => Array.from({ length: pick([...Array(max).keys()]) + 1 }, () => pick(letters)).join("");
  const keys: MatchKey<readonly string[]>[] = [
    { values: (x) => [x[0]] },
    { values: (x) => [x[1], null, x[2]], maxRanking: rankings.CONTAINS },
  ];
  const plainBest = (x: readonly string[], q: string): number =>
    Math.max(...x.map((v, i) => (v ? Math.min(plainRank(v, q), i === 0 ? rankings.CASE_SENSITIVE_EQUAL : rankings.CONTAINS) : 0)));
  const tiers = new Set<number>();
  for (let i = 0; i < 40000; i++) {
    const item = [word(10), pick(["", word(8)]), word(8)];
    const query = pick([word(1), word(3), word(5), item[0]!, item[0]!.toLowerCase(), `${word(3)} ${word(3)}`]).trim();
    if (query === "") continue;
    const words = query.split(/\s+/);
    const expected = Math.max(plainBest(item, query), words.length < 2 ? 0 : Math.min(...words.map((w) => plainBest(item, w))));
    assert.equal(rankString(item[0]!, query), plainRank(item[0]!, query), JSON.stringify([item[0], query]));
    assert.equal(rankItem(item, keys, query), expected, JSON.stringify([item, query]));
    const fields = foldItem(item, keys);
    maskFields(fields);
    assert.equal(rankFolded(fields, needles(query)), expected, JSON.stringify(["masked", item, query]));
    tiers.add(Math.floor(expected));
  }
  assert.equal(tiers.size, 8, "every tier came up");
});

/** with commands of its own, so nothing of an earlier catalog is reused. */
const fresh = (query: string, scope: Scope, list: readonly App[]): Result[] => run(query, scope, { apps: list, commands: [...commands] });

test("an app that changed is folded again and shown as it is now; the others keep their entry", () => {
  const base: App[] = [
    { id: "a", name: "Alpha", genericName: "Editor", keywords: ["text"], icon: "a" },
    { id: "b", name: "Beta", keywords: ["mail", "post"], icon: "b" },
    { id: "c", name: "Alpha", icon: "c" },
    { id: "d", name: "Delta" },
  ];
  const b = base[1]!;
  const swapped = (app: App): App[] => base.map((old) => (old === b ? app : old));
  const live = { ...b, keywords: ["mail", "post"] };
  const cases: readonly (readonly [string, readonly App[], number])[] = [
    ["same", base.map((app) => ({ ...app })), 0],
    ["renamed", swapped({ ...b, name: "Gamma" }), 1],
    ["icon", swapped({ ...b, icon: "new" }), 1],
    ["generic name", swapped({ ...b, genericName: "Mailer" }), 1],
    ["a keyword", swapped({ ...b, keywords: ["mail", "news"] }), 1],
    ["no keywords", swapped({ id: "b", name: "Beta", icon: "b" }), 1],
    ["added", [...base.slice(0, 2), { id: "e", name: "alpha" }, ...base.slice(2)], 1],
    ["removed", base.filter((app) => app !== b), 0],
    ["another app in its place", swapped({ ...b, id: "z" }), 1],
    ["reordered", [...base].reverse(), 0],
  ];
  for (const [what, next, folds] of cases) {
    const before = prepare(base, commands);
    foldCatalog(before);
    const after = prepare(next, commands);
    assert.equal(after.apps.filter((entry) => entry.fields === null).length, folds, what);
    assert.equal(after === before, what === "same", what);
    // typed before anything is folded, then after.
    for (const _ of [0, 1]) {
      for (const query of ["", "al", "alpha", "beta", "gamma", "mail", "news", "e"]) {
        const got = search(after, { query, scope: root, providers });
        assert.deepEqual(got, fresh(query, root, next), `${what}: ${query}`);
      }
      foldCatalog(after);
    }
  }
  // qml's keyword lists change in place.
  prepare([live], commands);
  live.keywords[1] = "news";
  assert.equal(search(prepare([live], commands), { query: "news", scope: root, providers })[0]?.key, "app:b");
});

test("a catalog answers any number of queries like a fresh one", () => {
  const twins = [...apps, { id: "steam2.desktop", name: "Steam" }, { id: "steam3.desktop", name: "steam" }];
  const catalog = prepare(twins, commands);
  for (const scope of [root, { kind: "tag", tag: "sound" }, { kind: "command", commandId: "output-device" }] as const) {
    for (const query of ["", "s", "volume 80", "steam", "", "  ", "audio output"]) {
      assert.deepEqual(search(catalog, { query, scope, providers }), fresh(query, scope, twins), query);
    }
  }
  // the rows are kept, the list is not: on the same one qml would see no change.
  const [a, b] = [0, 1].map(() => search(catalog, { query: "", scope: root, providers }));
  assert.notEqual(a, b);
  assert.ok(a!.every((row, i) => row === b![i]));
});

test("percent parsing: trailing number, optional %, rest names the command", () => {
  assert.deepEqual(splitPercent("volume 80"), { rest: "volume", value: 80 });
  assert.deepEqual(splitPercent("audio 80 %"), { rest: "audio", value: 80 });
  assert.deepEqual(splitPercent("80%"), { rest: "", value: 80 });
  assert.equal(splitPercent("volume"), null);
  assert.equal(splitPercent("cyberpunk 2077x"), null);
});

test('"volume 80" and "audio 80" both set the output volume in one step', () => {
  for (const query of ["volume 80", "audio 80", "vol 80%"]) {
    const [first] = run(query);
    assert.equal(first?.title, "set volume to 80%", query);
    assert.deepEqual(steps(first), [
      control("sound", "setVolume", { percent: 80, unmute: true }),
    ]);
  }
});

test("percent values clamp to the command's range", () => {
  assert.deepEqual(steps(run("volume 250")[0]), [
    control("sound", "setVolume", { percent: 100, unmute: true }),
  ]);
  assert.deepEqual(steps(run("brightness 0")[0]), [["brightnessctl", "set", "3%"]]);
});

test("a number in an app name is not a percent request", () => {
  assert.equal(run("cyberpunk 2077")[0]?.title, "Cyberpunk 2077");
});

test("an action is findable from any of its tags and keywords", () => {
  for (const query of ["output", "audio output", "speakers"]) assert.equal(run(query)[0]?.title, "output device", query);
  for (const tag of ["sound", "system", "bluetooth"]) {
    assert.ok(titles(run("", { kind: "tag", tag })).includes("output device"), tag);
  }
});

test("apps still rank by name, and generic names find them", () => {
  assert.equal(run("steam")[0]?.title, "Steam");
  assert.equal(run("browser")[0]?.title, "Helium");
  assert.deepEqual(run("st")[0], {
    key: "app:steam.desktop",
    title: "Steam",
    subtitle: "Game Launcher",
    icon: { kind: "app", name: "" },
    action: { kind: "launch", appId: "steam.desktop" },
  });
});

test("empty root lists tag groups, then every app alphabetically", () => {
  const rows = run("");
  const groups = rows.filter((row) => row.key.startsWith("tag:")).map((row) => row.title);
  assert.deepEqual(groups, ["sound", "system", "bluetooth", "display", "power", "network", "shell"]);
  assert.deepEqual(titles(rows.filter((row) => row.key.startsWith("app:"))), ["Cyberpunk 2077", "Ghostty", "Helium", "Steam"]);
});

test("commands needing input open a step instead of running", () => {
  const [volume] = run("volume");
  assert.deepEqual(volume?.action, { kind: "enter", scope: { kind: "command", commandId: "volume" }, title: "volume" });
  const [restart] = run("restart");
  assert.equal(restart?.action.kind, "enter");
  const [sleep] = run("sleep");
  assert.deepEqual(steps(sleep), [["systemctl", "suspend"]]);
});

test("inside a step: presets, typed values, choices, confirmation", () => {
  const volumeScope: Scope = { kind: "command", commandId: "volume" };
  assert.deepEqual(titles(run("", volumeScope)), [10, 25, 50, 75, 100].map((v) => `set volume to ${v}%`));
  assert.deepEqual(titles(run("42", volumeScope)), ["set volume to 42%"]);

  const outputScope: Scope = { kind: "command", commandId: "output-device" };
  const sinks = run("", outputScope);
  assert.deepEqual(titles(sinks), ["Speaker", "Nothing Ear"]);
  assert.equal(sinks[0]?.subtitle, "current");
  assert.deepEqual(steps(run("noth", outputScope)[0]), [control("sound", "selectOutput", "s2")]);

  assert.deepEqual(steps(run("", { kind: "command", commandId: "power-profile" })[1]), [
    control("battery", "setMode", "balanced"),
  ]);
  assert.deepEqual(steps(run("", { kind: "command", commandId: "reboot" })[0]), [["systemctl", "reboot"]]);
});

test("missing provider data or an unknown command is empty, not an error", () => {
  assert.deepEqual(run("", { kind: "command", commandId: "output-device" }, { providers: {} }), []);
  assert.deepEqual(run("", { kind: "command", commandId: "nope" }), []);
});

test("no match is empty, not everything", () => {
  assert.deepEqual(run("zzzzzz"), []);
});

test("command ids are unique and every template placeholder is fillable", () => {
  const ids = commands.map((command) => command.id);
  assert.equal(new Set(ids).size, ids.length);
  const allowed: Record<Command["kind"], readonly string[]> = {
    run: [],
    confirm: [],
    percent: ["percent", "fraction"],
    choose: ["id"],
  };
  for (const command of commands) {
    for (const argv of command.steps) {
      if ("vertical" in argv) continue;
      for (const arg of argv) {
        for (const [, name] of arg.matchAll(/\{(\w+)\}/g)) {
          assert.ok(allowed[command.kind].includes(name ?? ""), `${command.id}: {${name}}`);
        }
      }
    }
  }
});

const read = (name: string): string => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

test("the committed qml library is the current build", () => {
  assert.equal(read("LauncherLogic.js"), render(read), "LauncherLogic.js is stale: run build.ts");
});

test("the qml library, run the way qml runs it, gives the same results", () => {
  const script = read("LauncherLogic.js").replace(".pragma library", "");
  const context: { results?: typeof results; commands?: typeof commands } = {};
  vm.runInNewContext(`${script}\nthis.results = results; this.commands = commands;`, context);
  const qmlResults = context.results!;
  const qmlCommands = context.commands!;
  for (const [query, scope] of [
    ["volume 80", root],
    ["st", root],
    ["", root],
    ["noth", { kind: "command", commandId: "output-device" }],
  ] as const) {
    const expected = JSON.stringify(run(query, scope));
    const actual = JSON.stringify(qmlResults({ query, scope, apps, commands: qmlCommands, providers }));
    assert.equal(actual, expected, query);
  }
});

test("commands and groups draw SF Symbols; apps keep their own icon", () => {
  const [volume] = run("volume");
  assert.deepEqual(volume?.icon, { kind: "symbol", name: "speaker.wave.3.fill" });
  for (const row of run("")) {
    if (row.key.startsWith("app:")) assert.equal(row.icon.kind, "app", row.key);
    else assert.equal(row.icon.kind, "symbol", row.key);
  }
});

test("every symbol the launcher draws is one names.ts extracts", () => {
  const optionIcons = commands.flatMap((command) =>
    command.kind === "choose" && "options" in command.source
      ? command.source.options.flatMap((option) => (option.icon ? [option.icon] : []))
      : [],
  );
  const known = new Set<SymbolName>(symbolNames);
  for (const name of [...commands.map((command) => command.icon), ...Object.values(tagSymbols), ...optionIcons]) {
    assert.ok(known.has(name), name);
  }
});

test("switch options never look alike: off is the slashed symbol", () => {
  for (const [id, on, off] of [
    ["wifi", "wifi", "wifi.slash"],
    ["bluetooth-power", "bluetooth", "bluetooth.slash"],
  ] as const) {
    const [a, b] = run("", { kind: "command", commandId: id });
    assert.deepEqual(a?.icon, { kind: "symbol", name: on }, id);
    assert.deepEqual(b?.icon, { kind: "symbol", name: off }, id);
  }
  const profiles = run("", { kind: "command", commandId: "power-profile" }).map((row) => row.icon);
  assert.equal(new Set(profiles.map((icon) => JSON.stringify(icon))).size, 3);
});

/**
 * what the launcher may run itself: nothing a control has an operation for. a
 * new entry here needs a reason why asking that control won't do.
 */
const direct: Readonly<Record<string, string>> = {
  suspend: "systemd's: no control sleeps the machine (displays sleep only turns screens off)",
  reboot: "systemd's: no control restarts the machine",
  poweroff: "systemd's: no control shuts the machine down",
  logout: "niri's: no control ends the session",
  theme: "toggle-theme switches every app's theme, not only the shell's: no control has it",
  bar: "the shell's own bar over its own ipc: a surface, not a control",
  "display-settings": "opens the displays card: navigation, changes nothing",
  // being moved to its control by the displays work: goes with that merge.
  brightness: "not moved yet",
};
test("a launcher command asks the control, which decides, and only the listed ones run something themselves", async () => {
  const { verticalOf } = await import("../verticals/registry.ts");
  const bypass = new Set<string>();
  for (const command of commands) {
    const rows = command.kind === "choose" && "options" in command.source ? command.source.options : [];
    // a choice without a call runs the command's own steps. a provider's choices carry theirs.
    const own = command.kind !== "choose" || rows.some((o) => !o.call) ? command.steps : [];
    for (const step of [...own, ...rows.flatMap((o) => (o.call ? [o.call] : []))]) {
      if (!("vertical" in step)) { bypass.add(command.id); continue; }
      const op = verticalOf(step.vertical)?.ops[step.op];
      assert.ok(op, `${command.id}: ${step.vertical} has no ${step.op}`);
      if (command.kind !== "percent") assert.notEqual(op.parse(step.input), undefined, command.id);
    }
    if (command.kind === "percent")
      for (const step of steps(run("50", { kind: "command", commandId: command.id })[0]))
        if ("vertical" in step) assert.notEqual(verticalOf(step.vertical)?.ops[step.op]?.parse(step.input), undefined, command.id);
  }
  assert.deepEqual([...bypass].sort(), Object.keys(direct).sort());
});

test("display entries go through the displays vertical, with its checks", async () => {
  const { invokeIn } = await import("../verticals/registry.ts");
  const { adoptIn } = await import("../verticals/registry.ts");
  const { emptyBook } = await import("../verticals/vertical.ts");
  const out = (name: string, logical: object | null) => ({ name, make: "M", model: name, modes: [{ width: 1920, height: 1080, refresh_rate: 60000, is_preferred: true }], current_mode: 0, logical });
  const two = adoptIn("displays", { backend: true, outputs: { "eDP-1": out("eDP-1", { x: 0, y: 0, width: 1280, height: 800, scale: 1.5, transform: "Normal" }), "DP-1": out("DP-1", { x: 1280, y: 0, width: 1920, height: 1080, scale: 1, transform: "Normal" }) } }, 1);
  const lone = adoptIn("displays", { backend: true, outputs: { "eDP-1": out("eDP-1", { x: 0, y: 0, width: 1280, height: 800, scale: 1.5, transform: "Normal" }) } }, 1);
  const call = (row: Result | undefined) => {
    assert.ok(row && row.action.kind === "exec");
    const step = row.action.steps[0]!;
    assert.ok("vertical" in step && step.vertical === "displays");
    return step;
  };
  // off asks first (a confirm step); on runs at once.
  const offEntry = commands.find((c) => c.id === "builtin-display-off")!;
  assert.equal(offEntry.kind, "confirm");
  assert.equal(commands.find((c) => c.id === "builtin-display-on")!.kind, "run");
  assert.equal(commands.find((c) => c.id === "swap-displays")!.kind, "confirm");
  const off = run("", { kind: "command", commandId: "builtin-display-off" })[0];
  const offCall = call(off);
  assert.deepEqual(offCall.input, { output: "builtin", on: false });
  assert.deepEqual(invokeIn(emptyBook, "displays", offCall.op, offCall.input, two, 0).start, { accepted: "displays-1" });
  // the last output: sleeps, same as a tap.
  assert.equal(invokeIn(emptyBook, "displays", offCall.op, offCall.input, lone, 0).dispatch?.target, "sleep");
  const rot = call(run("", { kind: "command", commandId: "rotate-display" }).find((r) => r.title === "portrait (90°)"));
  assert.deepEqual(invokeIn(emptyBook, "displays", rot.op, rot.input, two, 0).dispatch?.target, [{ output: "DP-1", action: "transform", value: "90" }]);
  const swap = call(run("", { kind: "command", commandId: "swap-displays" })[0]);
  assert.deepEqual(invokeIn(emptyBook, "displays", swap.op, swap.input, two, 0).start, { accepted: "displays-1" });
  assert.deepEqual(invokeIn(emptyBook, "displays", swap.op, swap.input, lone, 0).start, { error: "unavailable" });
});
