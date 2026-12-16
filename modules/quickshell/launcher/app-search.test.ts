import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { filter, noMatch, rank, type Searchable } from "./app-search.ts";
import { render } from "./build-app-search.ts";

const apps: Searchable[] = [
  { name: "Steam", genericName: "Game Launcher", keywords: ["games"] },
  { name: "Ghostty", genericName: "Terminal" },
  { name: "Cyberpunk 2077" },
  { name: "Helium", genericName: "Web Browser" },
  { name: "Obsidian" },
];
const names = (list: readonly Searchable[]): string[] => list.map((app) => app.name);

test("empty or blank query keeps every app, alphabetically", () => {
  assert.deepEqual(names(filter(apps, "")), ["Cyberpunk 2077", "Ghostty", "Helium", "Obsidian", "Steam"]);
  assert.equal(filter(apps, "   ").length, apps.length);
});

test("name prefix ranks above a word in the name, then a substring", () => {
  const extra = [...apps, { name: "Mesteam" }, { name: "Big Steam Mode" }];
  assert.deepEqual(names(filter(extra, "ste")), ["Steam", "Big Steam Mode", "Mesteam"]);
});

test("generic name and keywords match, case-insensitively, below the name", () => {
  assert.deepEqual(names(filter(apps, "BROWSER")), ["Helium"]);
  assert.deepEqual(names(filter(apps, "games")), ["Steam"]);
  assert.deepEqual(names(filter([...apps, { name: "Terminal Velocity" }], "term")), ["Terminal Velocity", "Ghostty"]);
});

test("no match is an empty list, not everything", () => {
  assert.deepEqual(filter(apps, "zzz"), []);
  assert.equal(rank(apps[0]!, "zzz"), noMatch);
});

test("missing optional fields don't throw, input isn't mutated, extra fields pass through", () => {
  const sparse = [{ name: "b", id: "b.desktop", keywords: null, genericName: null }, { name: "a", id: "a.desktop" }];
  const before = JSON.stringify(sparse);
  const result = filter(sparse, "");
  assert.deepEqual(result.map((app) => app.id), ["a.desktop", "b.desktop"]);
  assert.equal(JSON.stringify(sparse), before);
});

test("the committed qml library is the current build of app-search.ts", () => {
  const source = readFileSync(new URL("./app-search.ts", import.meta.url), "utf8");
  const committed = readFileSync(new URL("./AppSearch.js", import.meta.url), "utf8");
  assert.equal(committed, render(source), "AppSearch.js is stale: run build-app-search.ts");
});

test("the qml library behaves like the typed source", () => {
  // run it the way qml does: a plain script, no module system, `.pragma` removed.
  const script = readFileSync(new URL("./AppSearch.js", import.meta.url), "utf8").replace(".pragma library", "");
  const context: { filter?: typeof filter } = {};
  vm.runInNewContext(`${script}\nthis.filter = filter;`, context);
  const qmlFilter = context.filter!;
  for (const query of ["", "ste", "browser", "zzz"]) {
    assert.deepEqual(Array.from(qmlFilter(apps, query), (app) => app.name), names(filter(apps, query)));
  }
});
