/**
 * the glass hide-rule check (niri.ts) against configs niri would load.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/niri.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { glassNamespaces, hidesFromCapture, parseKdl } from "./niri.ts";

const rule = `layer-rule {
    match namespace="^quickshell-(bar|notifications|overlay-host|control-center|launcher)$"

    block-out-from "screen-capture" kind="hide"
}`;
const check = (cfg: string) => hidesFromCapture(cfg, glassNamespaces);

test("the rule as home.nix writes it passes", () => {
  assert.equal(check(`input {\n  keyboard { xkb { layout "us"; } }\n}\n${rule}\n`).ok, true);
});

test("home.nix carries the rule this check accepts", () => {
  const nix = readFileSync(new URL("../../niri/home.nix", import.meta.url), "utf8");
  const start = nix.indexOf("layer-rule {\n        match namespace=\"^quickshell-");
  assert.ok(start > 0, "glass layer-rule missing from home.nix");
  const end = nix.indexOf("\n    }\n", start);
  assert.equal(check(nix.slice(start, end + 6)).ok, true);
});

test("commented-out rules don't count", () => {
  assert.equal(check(rule.replace(/^/gm, "// ")).ok, false);
  assert.equal(check(`/* ${rule} */`).ok, false);
  assert.equal(check(`/* outer /* nested */ ${rule} */`).ok, false);
  assert.equal(check(`/-${rule}`).ok, false);
  assert.equal(check(rule.replace("block-out-from", "/-block-out-from")).ok, false);
  assert.equal(check(rule.replace('kind="hide"', '/-kind="hide"')).ok, false);
  assert.equal(check(`// block-out-from "screen-capture" kind="hide"\nlayer-rule { match namespace="^quickshell-"; }`).ok, false);
});

test("a rule for other namespaces doesn't count", () => {
  assert.equal(check(rule.replace(/namespace="[^"]*"/, 'namespace="^waybar$"')).ok, false);
  // covers only some glass layers.
  assert.equal(check(rule.replace(/namespace="[^"]*"/, 'namespace="^quickshell-bar$"')).ok, false);
});

test("block-out without kind=hide, or for screencast only, doesn't count", () => {
  assert.equal(check(rule.replace(' kind="hide"', "")).ok, false);
  assert.equal(check(rule.replace("screen-capture", "screencast")).ok, false);
});

test("a later rule overriding block-out-from undoes it", () => {
  assert.equal(check(`${rule}\nlayer-rule { match namespace="^quickshell-bar$"; block-out-from "screencast"; }`).ok, false);
  // only sometimes (at-startup) is still not reliably hidden.
  assert.equal(check(`${rule}\nlayer-rule { match at-startup=true; block-out-from "screencast"; }`).ok, false);
  // a later rule that doesn't touch block-out-from leaves it.
  assert.equal(check(`${rule}\nlayer-rule { match namespace="^quickshell-"; opacity 0.9; }`).ok, true);
});

test("excludes, catch-alls and odd syntax", () => {
  assert.equal(check(rule.replace("\n\n", '\n    exclude namespace="bar"\n')).ok, false);
  assert.equal(check('layer-rule { block-out-from "screen-capture" kind="hide"; }').ok, true);
  assert.equal(check(`layer-rule { match namespace=r#"^quickshell-"#; block-out-from r"screen-capture" kind="hide"; }`).ok, true);
  assert.equal(check(`layer-rule {\n  match \\\n    namespace="^quickshell-"\n  block-out-from "screen-capture" kind="hide"\n}`).ok, true);
  assert.equal(check(`${rule}\ninclude "extra.kdl"`).ok, false);
});

test("parseKdl keeps strings containing comment markers", () => {
  const [nd] = parseKdl('spawn-sh-at-startup "echo // not /* a comment"');
  assert.deepEqual(nd?.args, ["echo // not /* a comment"]);
});
