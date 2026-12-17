import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { rankItem, rankString, rankings, type MatchKey } from "./match.ts";
import { results, splitPercent, type App, type Command, type Input, type Result, type Scope } from "./results.ts";
import { commands } from "./commands.ts";
import { render } from "./build.ts";
import { tagSymbols } from "./results.ts";
import { symbolNames, type SymbolName } from "../symbols/names.ts";
import { headerFade } from "./tint.ts";
import { resolveTint, veilAt } from "../primitives/glass.ts";

const apps: App[] = [
  { id: "steam.desktop", name: "Steam", genericName: "Game Launcher" },
  { id: "helium.desktop", name: "Helium", genericName: "Web Browser" },
  { id: "ghostty.desktop", name: "Ghostty", genericName: "Terminal" },
  { id: "cp.desktop", name: "Cyberpunk 2077" },
];
const providers = { "audio-sinks": [{ id: "54", title: "Speaker", current: true }, { id: "77", title: "Nothing Ear" }] };
const root: Scope = { kind: "root" };
const run = (query: string, scope: Scope = root, extra: Partial<Input> = {}): Result[] =>
  results({ query, scope, apps, commands, providers, ...extra });
const titles = (rows: readonly Result[]): string[] => rows.map((row) => row.title);
const steps = (row: Result | undefined): readonly (readonly string[])[] => {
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
      ["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "0"],
      ["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "0.80"],
    ]);
  }
});

test("percent values clamp to the command's range", () => {
  assert.deepEqual(steps(run("volume 250")[0]), [
    ["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "0"],
    ["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "1.00"],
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
  assert.deepEqual(steps(run("noth", outputScope)[0]), [["wpctl", "set-default", "77"]]);

  assert.deepEqual(steps(run("", { kind: "command", commandId: "power-profile" })[1]), [
    ["systemctl", "start", "legion-power-profile@balanced.service"],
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

test("the body fades up from the header seam: black results, clear top", () => {
  const spec = { stainedVeil: 0.94, clearLift: 0.03, insetLift: 0.1 };
  const spill = 18;
  const [width, height, seam] = [460, 300, 58];
  const fade = headerFade(seam, height, spec.stainedVeil);
  assert.notEqual(fade, "stained");
  const { ramp, veil } = resolveTint(fade, [spill, spill, width, height], spec);
  const at = (y: number): number => veilAt(spill + width / 2, spill + y, ramp, veil[0], veil[1]);
  assert.equal(at(height), 0.94, "results bottom stays stained");
  assert.equal(at(seam + 1), 0.94, "just under the seam stays stained");
  assert.ok(Math.abs(at(seam) - 0.94) < 1e-9, "the seam starts the fade");
  assert.equal(at(0), 0, "the top edge is clear");
  // monotone: clearer the higher up, and late (t^2.5): still dark halfway.
  for (let y = 1; y <= seam; y++) assert.ok(at(y - 1) <= at(y) + 1e-12, `monotone at ${y}`);
  assert.ok(at(seam / 2) > 0.7, "halfway up the header is still mostly stained");
  // x doesn't matter: the ramp is vertical.
  assert.equal(veilAt(spill, spill + 20, ramp, veil[0], veil[1]), at(20));
});

test("a collapsed body is stained, not a fade over nothing", () => {
  assert.equal(headerFade(0, 300, 0.94), "stained");
  assert.equal(headerFade(40, 0, 0.94), "stained");
  const past = headerFade(400, 300, 0.94);
  assert.ok(past !== "stained" && past.from[1] === 1);
});
