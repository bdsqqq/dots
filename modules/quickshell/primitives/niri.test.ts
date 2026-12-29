/**
 * the glass hide-rule check (niri.ts) against configs niri would load.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/niri.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  tilesInView,
  applyNiriEvent,
  clearOutput,
  coversOutput,
  emptyNiriModel,
  focusedOutput,
  glassNamespaces,
  glassVerdict,
  hidesFromCapture,
  niriCanNavigate,
  niriNavigation,
  niriReplayed,
  type NiriModel,
  type NiriWindow,
  type NiriWorkspace,
  parseKdl,
  portableRegex,
  reconnectDelay,
  strongerTrigger,
} from "./niri.ts";

test("the running compositor, not PATH, must have readable screencopy catch-up support", { skip: process.platform !== "linux" }, () => {
  const root = mkdtempSync(join(tmpdir(), "glass-probe-"));
  try {
    const source = readFileSync(new URL("../design/Compositor.qml", import.meta.url), "utf8");
    const cmd = /command: \["bash", "-c", `([^`]+)`\]/.exec(source)![1]!.replaceAll("\\$", "$").replaceAll("\\\\", "\\");
    // Run the real probe with its own PID as the compositor. Its copy
    // of bash treats "validate" as a script instead of reading real config.
    mkdirSync(join(root, "bin"));
    mkdirSync(join(root, "share/niri"), { recursive: true });
    const exe = join(root, "bin/niri");
    copyFileSync(execFileSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).trim(), exe);
    writeFileSync(join(root, "validate"), "exit 0\n");
    writeFileSync(join(root, "config.kdl"), "");
    const probe = () => execFileSync(exe, ["-s"], {
      cwd: root, input: "NIRI_SOCKET=niri.test.$$.sock\n" + cmd, encoding: "utf8",
      env: { PATH: process.env.PATH, NIRI_CONFIG: join(root, "config.kdl") },
    }).split("|")[1];
    const marker = join(root, "share/niri/screencopy-catch-up");
    assert.equal(probe(), "ext");
    writeFileSync(marker, "");
    assert.equal(probe(), "wlr");
    if (process.getuid?.() !== 0) {
      chmodSync(marker, 0);
      assert.equal(probe(), "ext");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const rule = `layer-rule {
    match namespace="^quickshell-(bar|notifications|notification-center|overlay-host|control-center|launcher)$"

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

test("a self-capture rule hides the glass from this shell only, and says so", () => {
  const own = rule.replace("screen-capture", "self-capture");
  const got = (cfg: string) => [check(cfg).ok, check(cfg).panels];
  assert.deepEqual(got(rule), [true, "hidden"]);
  assert.deepEqual(got(own), [true, "shown"]);
  // as the session's config has them: the old rule, then the new.
  assert.deepEqual(got(`${rule}\n${own}`), [true, "shown"]);
  assert.deepEqual(got(`${own}\n${rule}`), [true, "hidden"]);
  // one surface still hidden from everybody: neither.
  assert.deepEqual(got(`${own}\nlayer-rule { match namespace="^quickshell-bar$"; block-out-from "screen-capture" kind="hide"; }`), [true, ""]);
  assert.deepEqual(got(`${rule}\nlayer-rule { match at-startup=true; block-out-from "self-capture" kind="hide"; }`), [true, ""]);
  assert.deepEqual(got(own.replace(' kind="hide"', "")), [false, ""]);
  assert.deepEqual(got(""), [false, ""]);
});

test("the installed wake and capture session starts with live glass and records panels", () => {
  const text = readFileSync(new URL("../../niri/lgo-z2e.kdl", import.meta.url), "utf8");
  assert.match(text, /wake-prompt-output "eDP-1"/);
  assert.equal(check(text).ok, false); // unresolved includes are unsafe
  // Compositor.qml expands only a whole line with an absolute path before checking.
  const expanded = text.replace(/^include "\/home\/bdsqqq\/\.config\/niri\/config\.kdl"$/m, rule);
  const { ok, why, panels } = check(expanded);
  const feedback = ["quickshell-edge-feedback"];
  assert.equal(hidesFromCapture(expanded, feedback).panels, "shown");
  const desktopOnly = expanded.replace("|edge-feedback", "");
  assert.equal(check(desktopOnly).ok, true);
  assert.equal(hidesFromCapture(desktopOnly, feedback).ok, false);
  const up = { streamUp: true, stamp: null, foreign: false };
  assert.equal(glassVerdict(up, { trigger: "start", stamp: "1:2 10 5", ok, why }).live, true, why);
  assert.equal(panels, "shown");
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

test("regexes outside the rust/js common subset leave coverage unknown", () => {
  // rust's \\z: the bar really is excluded there; js reads `z` and keeps it.
  const ex = (re: string) => check(rule.replace("\n\n", `\n    exclude namespace=r"${re}"\n`));
  assert.equal(ex("^quickshell-bar\\z").ok, false);
  assert.equal(ex("\\Aquickshell-bar$").ok, false);
  assert.equal(ex("(?i)^QUICKSHELL-BAR$").ok, false);
  assert.equal(ex("^\\p{L}+-bar$").ok, false);
  // the same constructs in a match can't prove the rule hides anything.
  const m = (re: string) => check(`layer-rule { match namespace=r"${re}"; block-out-from "screen-capture" kind="hide"; }`).ok;
  assert.equal(m("^quickshell-\\w+\\z"), false);
  assert.equal(m("(?i)^quickshell-"), false);
  assert.equal(m("\\Aquickshell-"), false);
  assert.equal(m("^\\p{L}+-"), false);
  assert.equal(m("^quickshell-[\\w\\-]+$"), true);
  // an exclude in the subset that misses the glass still passes.
  assert.equal(ex("^waybar$").ok, true);
});

test("portableRegex accepts the common subset only", () => {
  for (const ok of ["^quickshell-(bar|launcher)$", "a.b", "[a-z0-9_]+", "[^x]", "x{2}", "x{1,3}?", "\\.\\-\\d\\w\\s", "a*?b+?", "[\\d.]", ""])
    assert.equal(portableRegex(ok), true, ok);
  for (const bad of ["\\z", "\\A", "(?i)x", "(?:x)", "\\p{L}", "\\bx", "x++", "x*+", "[[:alpha:]]", "[a&&b]", "[a--b]", "[\\d-z]", "[a-\\d]", "\\x41", "é", "x{,3}", "*x", "(x", "x)", "]", "\\"])
    assert.equal(portableRegex(bad), false, bad);
});

test("a reload that leaves the probed file unchanged freezes until it changes", () => {
  const up = { streamUp: true, stamp: null, foreign: false };
  let s = { streamUp: true, ...glassVerdict(up, { trigger: "start", stamp: "1:2 10 5", ok: true, why: "ok" }) };
  assert.equal(s.foreign, false);
  // the connect replay isn't a reload.
  let v = glassVerdict(s, { trigger: "replay", stamp: "1:2 10 5", ok: true, why: "ok" });
  assert.equal(v.live, true);
  // load-config-file --path elsewhere: ConfigLoaded, our file untouched.
  v = glassVerdict(s, { trigger: "reload", stamp: "1:2 10 5", ok: true, why: "ok" });
  assert.deepEqual([v.live, v.foreign], [false, true]);
  s = { streamUp: true, ...v };
  // stays frozen across reconnect replays and further unchanged reloads.
  for (const trigger of ["replay", "reload", "start"] as const)
    assert.equal(glassVerdict(s, { trigger, stamp: "1:2 10 5", ok: true, why: "ok" }).live, false);
  // the main config changed but no reload came (niri watches the other file):
  // a reconnect replay doesn't clear the latch.
  assert.equal(glassVerdict(s, { trigger: "replay", stamp: "1:2 10 6", ok: true, why: "ok" }).live, false);
  // a failed probe keeps the latch.
  assert.equal(glassVerdict(s, { trigger: "reload", stamp: null, ok: false, why: "timeout" }).foreign, true);
  // the main config changed and reprobes clean: live again.
  v = glassVerdict(s, { trigger: "reload", stamp: "1:2 10 6", ok: true, why: "ok" });
  assert.deepEqual([v.live, v.foreign], [true, false]);
  // ...unless the changed file lacks the rule.
  assert.equal(glassVerdict(s, { trigger: "reload", stamp: "1:2 11 6", ok: false, why: "no rule" }).live, false);
});

test("no live glass while the event stream is down; triggers and backoff", () => {
  const s = { streamUp: false, stamp: "a", foreign: false };
  assert.equal(glassVerdict(s, { trigger: "start", stamp: "a", ok: true, why: "ok" }).live, false);
  assert.equal(strongerTrigger(null, "replay"), "replay");
  assert.equal(strongerTrigger("reload", "replay"), "reload");
  assert.equal(strongerTrigger("start", "reload"), "reload");
  const seq = [0];
  for (let i = 0; i < 9; i++) seq.push(reconnectDelay(seq[seq.length - 1] as number));
  assert.deepEqual(seq.slice(1), [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test("title churn skips derivation, but every field used by tiles, activeApp or navigation invalidates it", () => {
  const m = emptyNiriModel();
  const layout = { tile_size: [80, 60], tile_pos_in_workspace_view: [0, 0], pos_in_scrolling_layout: [1, 1] };
  const window = { id: 0, workspace_id: 1, app_id: "term", is_floating: false, layout };
  const update = (patch: object) => applyNiriEvent(m, { WindowOpenedOrChanged: { window: structuredClone({ ...window, ...patch }) } });
  assert.equal(update({}), true);
  assert.equal(update({ title: "build", is_focused: true }), false);
  for (const patch of [
    { workspace_id: null }, { app_id: "editor" }, { is_floating: true }, { layout: null },
    { layout: { ...layout, tile_size: [80, 61] } },
    { layout: { ...layout, tile_pos_in_workspace_view: [1, 0] } },
    { layout: { ...layout, pos_in_scrolling_layout: [1, 2] } },
  ]) {
    assert.equal(update(patch), true);
    assert.equal(update({}), true);
  }
  applyNiriEvent(m, { WindowLayoutsChanged: { changes: [[0, {}]] } });
  assert.equal(update({}), true);
  applyNiriEvent(m, { WindowClosed: { id: 0 } });
  assert.equal(update({}), true);
});

test("fullscreen is per output, against the output's current size", () => {
  const m = emptyNiriModel();
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [
    { id: 1, output: "DP-1", is_active: true, active_window_id: 10 },
    { id: 2, output: "eDP-1", is_active: true, active_window_id: 20 },
    { id: 3, output: "eDP-1", is_active: false, active_window_id: 30 },
  ] } });
  applyNiriEvent(m, { WindowsChanged: { windows: [
    { id: 10, workspace_id: 1, layout: { tile_size: [2560, 1440] } },
    { id: 20, workspace_id: 2, layout: { tile_size: [900, 1188] } },
    { id: 30, workspace_id: 3, layout: { tile_size: [1920, 1200] } },
  ] } });
  let t = tilesInView(m);
  // fullscreen on DP-1 doesn't touch eDP-1's bar.
  assert.equal(coversOutput(t["DP-1"], 2560, 1440), true);
  assert.equal(coversOutput(t["eDP-1"], 1920, 1200), false);
  // switching eDP-1 to the workspace with a fullscreen window.
  applyNiriEvent(m, { WorkspaceActivated: { id: 3, focused: false } });
  t = tilesInView(m);
  assert.equal(coversOutput(t["eDP-1"], 1920, 1200), true);
  assert.equal(coversOutput(t["DP-1"], 2560, 1440), true);
  // the output grows (mode change): the old-size tile no longer covers it.
  assert.equal(coversOutput(t["eDP-1"], 2880, 1800), false);
  // and shrinking to the tile's size counts again, against the new size only.
  assert.equal(coversOutput(t["eDP-1"], 1920, 1200), true);
  // unfullscreen via layout change, and closing the window.
  applyNiriEvent(m, { WindowLayoutsChanged: { changes: [[30, { tile_size: [960, 1188] }]] } });
  assert.equal(coversOutput(tilesInView(m)["eDP-1"], 1920, 1200), false);
  applyNiriEvent(m, { WorkspaceActiveWindowChanged: { workspace_id: 1, active_window_id: null } });
  applyNiriEvent(m, { WindowClosed: { id: 10 } });
  assert.deepEqual(tilesInView(m)["DP-1"], []);
  assert.equal(applyNiriEvent(m, { KeyboardLayoutSwitched: { idx: 0 } }), false);
  assert.equal(coversOutput(undefined, 1920, 1200), false);
});

test("the notification center is a glass namespace the rule must cover", () => {
  assert.ok((glassNamespaces as readonly string[]).includes("quickshell-notification-center"));
  assert.equal(glassNamespaces.length, 6);
  // the five-namespace rule from before the center no longer hides every glass layer.
  assert.equal(check(rule.replace("notifications|notification-center|", "notifications|")).ok, false);
});

test("focusedOutput follows niri's focused workspace (details S12)", () => {
  const m = emptyNiriModel();
  assert.equal(focusedOutput(m), "");
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [
    { id: 1, output: "DP-1", is_active: true, is_focused: false },
    { id: 2, output: "eDP-1", is_active: true, is_focused: true },
    { id: 3, output: "eDP-1", is_active: false, is_focused: false },
  ] } });
  assert.equal(focusedOutput(m), "eDP-1");
  applyNiriEvent(m, { WorkspaceActivated: { id: 1, focused: true } });
  assert.equal(focusedOutput(m), "DP-1");
  // activating without focus (another output's switch) keeps focus where it is.
  applyNiriEvent(m, { WorkspaceActivated: { id: 3, focused: false } });
  assert.equal(focusedOutput(m), "DP-1");
});

test("nothing is known to be fullscreen or not until workspaces and windows both came", () => {
  const game = { id: 7, workspace_id: 1, layout: { tile_size: [1280, 800] } };
  const m = emptyNiriModel();
  assert.equal(niriReplayed(m), false);
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [{ id: 1, output: "eDP-1", is_active: true, active_window_id: 7 }] } });
  assert.equal(coversOutput(tilesInView(m)["eDP-1"], 1280, 800), false, "the wrong answer the gate is for");
  assert.equal(niriReplayed(m), false);
  // one window's event is not the list.
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: { id: 9, workspace_id: 1 } } });
  assert.equal(niriReplayed(m), false);
  applyNiriEvent(m, { WindowsChanged: { windows: [game] } });
  assert.equal(niriReplayed(m), true);
  assert.equal(coversOutput(tilesInView(m)["eDP-1"], 1280, 800), true);
  const empty = emptyNiriModel();
  applyNiriEvent(empty, { WindowsChanged: { windows: [] } });
  assert.equal(niriReplayed(empty), false, "either order");
  applyNiriEvent(empty, { WorkspacesChanged: { workspaces: [] } });
  assert.equal(niriReplayed(empty), true, "a session with no windows");
});

test("a dialog over a tile that fills the output keeps the strip off but no veil on: niri tells maximized and fullscreen apart by nothing", () => {
  const tiled = (id: number, column: number, size: [number, number], pos: [number, number] | null) =>
    ({ id, workspace_id: 1, layout: { tile_size: size, pos_in_scrolling_layout: [column, 1] as [number, number], tile_pos_in_workspace_view: pos } });
  const dialog = { id: 9, workspace_id: 1, layout: { tile_size: [400, 300] as [number, number], pos_in_scrolling_layout: null, tile_pos_in_workspace_view: [440, 250] as [number, number] } };
  const look = (windows: object[], active: number | null = 9) => {
    const m = emptyNiriModel();
    applyNiriEvent(m, { WorkspacesChanged: { workspaces: [
      { id: 1, output: "eDP-1", is_active: true, active_window_id: active },
      { id: 2, output: "eDP-1", is_active: false, active_window_id: 20 },
    ] } });
    applyNiriEvent(m, { WindowsChanged: { windows: windows.concat([{ id: 20, workspace_id: 2, layout: { tile_size: [1280, 800] } }]) } });
    const tiles = tilesInView(m)["eDP-1"];
    return { covered: coversOutput(tiles, 1280, 800), clear: clearOutput(tiles, 1280, 800) };
  };
  assert.deepEqual(look([dialog]), { covered: false, clear: true }, "the fullscreen window of another workspace is out of view");
  assert.deepEqual(look([tiled(1, 1, [1280, 800], [0, 0]), dialog]), { covered: false, clear: false }, "under a focused dialog");
  assert.deepEqual(look([tiled(1, 1, [1280, 800], null), tiled(2, 2, [900, 784], [8, 8])], 2), { covered: false, clear: true }, "scrolled away");
  assert.deepEqual(look([tiled(1, 1, [1280, 800], [0, 0]), dialog], 1), { covered: true, clear: false }, "focused");
  assert.deepEqual(look([tiled(1, 1, [1280, 800], null), tiled(2, 2, [900, 784], [8, 8])], 1), { covered: true, clear: false }, "active, and scrolled away by hand");
  assert.deepEqual(look([tiled(1, 1, [1280, 800], [-1200, 0]), tiled(2, 2, [900, 784], [88, 8])], 2), { covered: false, clear: false }, "partly in view");
  // can't tell: the strip stays off, and only the active window veils the bar.
  assert.deepEqual(look([tiled(1, 1, [1280, 800], null), dialog]), { covered: false, clear: false }, "a niri that places no tiled window");
  assert.deepEqual(look([tiled(1, 1, [1280, 800], null)], 1), { covered: true, clear: false });
  assert.deepEqual(look([{ id: 1, workspace_id: 1, layout: null }]), { covered: false, clear: false }, "no layout");
  assert.equal(clearOutput(undefined, 1280, 800), false, "no active workspace known");
  assert.equal(clearOutput([], 0, 0), false);
});

test("navigation follows focused workspace and active window, not layer keyboard focus", () => {
  const m = emptyNiriModel();
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [
    { id: 1, is_focused: true, active_window_id: 0 },
    { id: 2, is_active: true, active_window_id: 7 },
  ] } });
  assert.equal(niriNavigation(m, null), null);
  applyNiriEvent(m, { WindowsChanged: { windows: [] } });
  const first = niriNavigation(m, null);
  assert.deepEqual(first, { workspace: 1, window: 0, overview: null });
  applyNiriEvent(m, { WindowFocusChanged: { id: null } });
  applyNiriEvent(m, { WorkspaceActiveWindowChanged: { workspace_id: 2, active_window_id: 8 } });
  assert.equal(niriNavigation(m, first), first);
  applyNiriEvent(m, { WorkspaceActivated: { id: 2, focused: true } });
  assert.deepEqual(niriNavigation(m, first), { workspace: 2, window: 8, overview: null });
  applyNiriEvent(m, { WorkspaceActiveWindowChanged: { workspace_id: 2, active_window_id: null } });
  assert.equal(applyNiriEvent(m, { OverviewOpenedOrClosed: { is_open: false } }), false);
  assert.deepEqual(niriNavigation(m, first), { workspace: 2, window: null, overview: false });
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [] } });
  assert.deepEqual(niriNavigation(m, first), { workspace: null, window: null, overview: false });
});

const firstSpace = { id: 7, idx: 1, output: "eDP-1", is_focused: true, is_active: true, active_window_id: null };
const trailing = { id: 3, idx: 2, output: "eDP-1", active_window_id: null };
const tile = (id: number, x: number, y: number): NiriWindow => ({
  id, workspace_id: 7, is_floating: false, layout: { pos_in_scrolling_layout: [x, y], tile_pos_in_workspace_view: null },
});
function replay(workspaces: NiriWorkspace[], windows: NiriWindow[]): NiriModel {
  const m = emptyNiriModel();
  applyNiriEvent(m, { WorkspacesChanged: { workspaces } });
  applyNiriEvent(m, { WindowsChanged: { windows } });
  return m;
}
function directions(m: NiriModel) {
  const state = niriNavigation(m, null);
  return {
    left: niriCanNavigate(state, "focus-column-left"), right: niriCanNavigate(state, "focus-column-right"),
    up: niriCanNavigate(state, "focus-window-or-workspace-up"), down: niriCanNavigate(state, "focus-window-or-workspace-down"),
  };
}

test("workspace bounds follow live indices on the focused output, including empty workspaces", () => {
  const other = { id: 5, idx: 1, output: "DP-1", is_active: true, active_window_id: 13 };
  const m = replay([other, firstSpace, { ...trailing, id: 6, output: "DP-1" }], [{ ...tile(13, 1, 1), workspace_id: 5 }]);
  assert.deepEqual(directions(m), { left: false, right: false, up: false, down: false }, "sole empty workspace");
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [{ ...trailing }, { ...firstSpace, active_window_id: 0 }, other] } });
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: tile(0, 1, 1) } });
  assert.deepEqual(directions(m), { left: false, right: false, up: false, down: true }, "trailing empty is reachable");
  applyNiriEvent(m, { WorkspaceActivated: { id: 3, focused: true } });
  assert.deepEqual(directions(m), { left: false, right: false, up: true, down: false });
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [firstSpace, { ...trailing, active_window_id: 0 }] } });
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: { ...tile(0, 1, 1), workspace_id: 3 } } });
  assert.equal(directions(m).down, true, "from a leading empty workspace");
});

test("columns include off-screen tiles; vertical focus stays within the active column before switching workspace", () => {
  const m = replay([{ ...firstSpace, active_window_id: 0 }], [tile(0, 1, 1), tile(1, 2, 1), tile(2, 2, 2)]);
  assert.deepEqual(directions(m), { left: false, right: true, up: false, down: false });
  applyNiriEvent(m, { WorkspaceActiveWindowChanged: { workspace_id: 7, active_window_id: 1 } });
  assert.deepEqual(directions(m), { left: true, right: false, up: false, down: true });
  applyNiriEvent(m, { WorkspaceActiveWindowChanged: { workspace_id: 7, active_window_id: 2 } });
  assert.deepEqual(directions(m), { left: true, right: false, up: true, down: false });
  assert.equal(niriCanNavigate(niriNavigation(m, null), "toggle-overview"), null);
  for (const is_open of [true, false]) {
    applyNiriEvent(m, { OverviewOpenedOrClosed: { is_open } });
    assert.equal(niriCanNavigate(niriNavigation(m, null), "toggle-overview"), true);
    assert.deepEqual(directions(m), { left: true, right: false, up: true, down: false });
  }
});

test("floating focus compares centers within its layer; rounded or missing coordinates leave that axis unknown", () => {
  const floating = (id: number, x: number, y: number, width: number): NiriWindow => ({
    id, workspace_id: 7, is_floating: true, layout: { tile_pos_in_workspace_view: [x, y], tile_size: [width, 100], pos_in_scrolling_layout: null },
  });
  const m = replay([{ ...firstSpace, active_window_id: 1 }], [tile(0, 1, 1), floating(1, 100, 100, 100)]);
  assert.deepEqual(directions(m), { left: false, right: false, up: false, down: false });
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: floating(2, 50, 20, 300) } });
  assert.deepEqual(directions(m), { left: false, right: true, up: true, down: false });
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: floating(2, 50, 200, 202) } });
  assert.deepEqual(directions(m), { left: null, right: null, up: false, down: true });
  applyNiriEvent(m, { WindowLayoutsChanged: { changes: [[2, {}]] } });
  assert.deepEqual(directions(m), { left: null, right: null, up: null, down: null });
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [{ ...firstSpace, active_window_id: 1 }, trailing] } });
  assert.equal(directions(m).down, true, "either a float or the workspace");
  applyNiriEvent(m, { WorkspaceActiveWindowChanged: { workspace_id: 7, active_window_id: 0 } });
  assert.deepEqual(directions(m), { left: false, right: false, up: false, down: true }, "tiled focus ignores floats");
});

test("incomplete or conflicting replay is not a boundary; resolved snapshots don't mutate earlier evidence", () => {
  const unknown = { left: null, right: null, up: null, down: null };
  const focused = { ...firstSpace, active_window_id: 1 };
  const m = replay([focused], []);
  assert.deepEqual(directions(emptyNiriModel()), unknown);
  assert.deepEqual(directions(m), unknown, "active window hasn't arrived");
  assert.equal(niriCanNavigate(niriNavigation(m, null), "unrecognized"), null);
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: tile(1, 1, 1) } });
  const before = niriNavigation(m, null);
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: { id: 2, workspace_id: null } } });
  assert.deepEqual(directions(m), unknown, "window in transit");
  applyNiriEvent(m, { WindowOpenedOrChanged: { window: tile(2, 1, 1) } });
  assert.deepEqual(directions(m), unknown, "duplicate slot during a move");
  applyNiriEvent(m, { WindowLayoutsChanged: { changes: [[2, { pos_in_scrolling_layout: [3, 1] }]] } });
  assert.deepEqual(directions(m), unknown, "missing column");
  applyNiriEvent(m, { WindowLayoutsChanged: { changes: [[2, { pos_in_scrolling_layout: [2, 1] }]] } });
  const after = niriNavigation(m, before);
  assert.equal(niriCanNavigate(before, "focus-column-right"), false);
  assert.equal(niriCanNavigate(after, "focus-column-right"), true);
  applyNiriEvent(m, { WindowLayoutsChanged: { changes: [[2, { pos_in_scrolling_layout: [2, 1], tile_size: [500, 300] }]] } });
  assert.equal(niriNavigation(m, after), after);
  applyNiriEvent(m, { WorkspacesChanged: { workspaces: [focused, { ...trailing, idx: 1 }] } });
  assert.deepEqual(directions(m), { left: false, right: true, up: null, down: null });
  applyNiriEvent(m, { WindowLayoutsChanged: { changes: [[2, {}]] } });
  assert.deepEqual(directions(m), unknown, "tiled window without a slot");
});

test("monitorsOn: unknown until niri says, and covers nothing", () => {
  const m = emptyNiriModel();
  assert.equal(m.monitorsOn, null);
  assert.equal(applyNiriEvent(m, { MonitorsPowerChanged: { on: false } }), false);
  assert.equal(m.monitorsOn, false);
  applyNiriEvent(m, { MonitorsPowerChanged: { on: true } });
  assert.equal(m.monitorsOn, true);
});
