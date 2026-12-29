/**
 * does a niri config hide the glass layers from screen capture?
 * design/Compositor.qml runs this on the config the running niri loaded, so
 * live glass only turns on when the ACTIVE config carries the rule, not a
 * commented-out copy or a rule for other namespaces.
 *
 * enough of KDL v1 (what niri's knuffel parses) to find layer rules: `//`,
 * nested `/* *\/` and `/-` slashdash comments, quoted and raw (`r#"…"#`)
 * strings, properties, children blocks, `;` and `\` continuations. niri
 * merges layer rules in order, later ones winning, so the last rule that sets
 * `block-out-from` for a namespace decides it. a rule whose match can't be
 * decided statically (`at-startup`, an unknown property) never counts as the
 * hide rule, and can still undo it. an `include` hides rules from this file,
 * so it fails the check.
 *
 * pure, so qml runs the same code the tests do: build.ts bundles this file
 * into FrameLogic.js. keep to syntax qml's engine runs (no object spread).
 */

export type KdlNode = { name: string; args: string[]; props: Record<string, string>; children: KdlNode[] };

type Token =
  | { kind: "word"; text: string; quoted: boolean }
  | { kind: "eq" | "open" | "close" | "end" | "slashdash" };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i] as string;
    if (c === "\n" || c === ";") {
      out.push({ kind: "end" });
      i++;
    } else if (c === "\\") {
      // line continuation: skip to past the newline.
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? n : nl + 1;
    } else if (/\s/.test(c) || c === "\uFEFF") {
      i++;
    } else if (src.startsWith("//", i)) {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? n : nl;
    } else if (src.startsWith("/*", i)) {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (src.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else i++;
      }
    } else if (src.startsWith("/-", i)) {
      out.push({ kind: "slashdash" });
      i += 2;
    } else if (c === "{") {
      out.push({ kind: "open" });
      i++;
    } else if (c === "}") {
      out.push({ kind: "close" });
      i++;
    } else if (c === "=") {
      out.push({ kind: "eq" });
      i++;
    } else if (c === '"') {
      let text = "";
      i++;
      while (i < n && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < n) {
          const e = src[i + 1] as string;
          text += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e;
          i += 2;
        } else text += src[i++];
      }
      i++;
      out.push({ kind: "word", text, quoted: true });
    } else if (c === "r" && /^r#*"/.test(src.slice(i, i + 260))) {
      const hashes = (/^r(#*)"/.exec(src.slice(i)) as RegExpExecArray)[1] as string;
      const close = '"' + hashes;
      const start = i + 2 + hashes.length;
      const end = src.indexOf(close, start);
      out.push({ kind: "word", text: src.slice(start, end < 0 ? n : end), quoted: true });
      i = end < 0 ? n : end + close.length;
    } else {
      let j = i;
      while (j < n && !/[\s{}=;"\\]/.test(src[j] as string) && !src.startsWith("//", j) && !src.startsWith("/*", j)) j++;
      out.push({ kind: "word", text: src.slice(i, j), quoted: false });
      i = j;
    }
  }
  return out;
}

/** parses KDL into nodes, dropping comments and slashdashed nodes, entries and blocks. */
export function parseKdl(src: string): KdlNode[] {
  const toks = tokenize(src);
  let p = 0;

  function nodes(): KdlNode[] {
    const list: KdlNode[] = [];
    while (p < toks.length) {
      const t = toks[p] as Token;
      if (t.kind === "end") p++;
      else if (t.kind === "close") return list;
      else if (t.kind === "slashdash") {
        p++;
        while (p < toks.length && (toks[p] as Token).kind === "end") p++;
        node();
      } else {
        const nd = node();
        if (nd) list.push(nd);
      }
    }
    return list;
  }

  function block(): KdlNode[] {
    p++; // {
    const kids = nodes();
    p++; // }
    return kids;
  }

  function node(): KdlNode | null {
    const head = toks[p];
    if (!head || head.kind !== "word") {
      p++;
      return null;
    }
    p++;
    const nd: KdlNode = { name: head.text, args: [], props: {}, children: [] };
    let drop = false;
    while (p < toks.length) {
      const t = toks[p] as Token;
      if (t.kind === "end") {
        p++;
        break;
      }
      if (t.kind === "close") break;
      if (t.kind === "slashdash") {
        drop = true;
        p++;
        continue;
      }
      if (t.kind === "open") {
        const kids = block();
        if (!drop) nd.children = nd.children.concat(kids);
        drop = false;
        continue;
      }
      if (t.kind === "word") {
        const next = toks[p + 1];
        if (next && next.kind === "eq") {
          const v = toks[p + 2];
          p += 3;
          if (!drop && v && v.kind === "word") nd.props[t.text] = v.text;
        } else {
          p++;
          if (!drop) nd.args.push(t.text);
        }
        drop = false;
        continue;
      }
      p++;
    }
    return nd;
  }

  return nodes();
}

type Tri = "yes" | "maybe" | "no";

const regexMeta = ".+*?()|[]{}^$\\-";
const regexClassEscapes = "dws";

/**
 * is this regex in the subset where niri's rust `regex` and JS agree on ASCII
 * input (layer namespaces are ASCII)? literals, `^ $ . | ( ) [ ]`, `? * +`
 * and `{m}`/`{m,}`/`{m,n}` (each optionally lazy), and the escapes `\d \w \s`
 * plus escaped metacharacters. anything else (`(?i)`, `\z`, `\A`, `\b`,
 * `\p{…}`, nested or set-operation classes, possessive quantifiers, non-ASCII)
 * reads differently in one of them, so a rule using it can't be decided here.
 */
export function portableRegex(src: string): boolean {
  let i = 0;
  let depth = 0;
  // can a quantifier follow here: after an atom, not after ^, |, ( or another quantifier.
  let atom = false;
  const n = src.length;
  const escape = (): boolean => {
    const e = src[i + 1];
    if (e === undefined) return false;
    if (!regexClassEscapes.includes(e) && !regexMeta.includes(e)) return false;
    i += 2;
    return true;
  };
  while (i < n) {
    const c = src[i] as string;
    if (c.charCodeAt(0) > 0x7e || c.charCodeAt(0) < 0x20) return false;
    if (c === "\\") {
      if (!escape()) return false;
      atom = true;
    } else if (c === "(") {
      if (src[i + 1] === "?") return false;
      depth++;
      i++;
      atom = false;
    } else if (c === ")") {
      if (depth === 0) return false;
      depth--;
      i++;
      atom = true;
    } else if (c === "|" || c === "^") {
      i++;
      atom = false;
    } else if (c === "$" || c === ".") {
      i++;
      atom = c === ".";
    } else if (c === "?" || c === "*" || c === "+" || c === "{") {
      if (!atom) return false;
      if (c === "{") {
        const m = /^\{\d+(,\d*)?\}/.exec(src.slice(i));
        if (!m) return false;
        i += m[0].length;
      } else i++;
      if (src[i] === "?") i++;
      atom = false;
    } else if (c === "[") {
      i++;
      if (src[i] === "^") i++;
      if (src[i] === "]") return false;
      while (i < n && src[i] !== "]") {
        const d = src[i] as string;
        if (d.charCodeAt(0) > 0x7e || d.charCodeAt(0) < 0x20) return false;
        // nested classes and rust's set operations (`&&`, `--`, `~~`).
        if (d === "[" || ((d === "&" || d === "-" || d === "~") && src[i + 1] === d)) return false;
        if (d === "\\") {
          if (!escape()) return false;
          // `\d-z`: a range from a class, an error in one, literal in the other.
          if (src[i] === "-" && src[i + 1] !== "]") return false;
          continue;
        }
        // `a-\d`, likewise.
        if (d === "-" && src[i + 1] === "\\") return false;
        i++;
      }
      if (i >= n) return false;
      i++;
      atom = true;
    } else if (c === "]" || c === "}") {
      return false;
    } else {
      i++;
      atom = true;
    }
  }
  return depth === 0;
}

/** does a `match`/`exclude` node select this namespace: yes, no, or only sometimes. */
function matcher(m: KdlNode, namespace: string): Tri {
  let state: Tri = "yes";
  for (const key of Object.keys(m.props)) {
    if (key !== "namespace") {
      state = "maybe";
      continue;
    }
    let re: RegExp;
    if (!portableRegex(m.props[key] as string)) {
      state = "maybe";
      continue;
    }
    try {
      re = new RegExp(m.props[key] as string);
    } catch (e) {
      state = "maybe";
      continue;
    }
    if (!re.test(namespace)) return "no";
  }
  return state;
}

/** does a layer-rule apply to this namespace: any match (none: all), minus any exclude. */
export function ruleApplies(rule: KdlNode, namespace: string): Tri {
  const matches = rule.children.filter((c) => c.name === "match").map((c) => matcher(c, namespace));
  const excludes = rule.children.filter((c) => c.name === "exclude").map((c) => matcher(c, namespace));
  let state: Tri = matches.length === 0 || matches.includes("yes") ? "yes" : matches.includes("maybe") ? "maybe" : "no";
  if (excludes.includes("yes")) return "no";
  if (state === "yes" && excludes.includes("maybe")) state = "maybe";
  return state;
}

/** "": not known. */
export type PanelsRecorded = "" | "shown" | "hidden";
export type HideCheck = { ok: boolean; why: string; panels: PanelsRecorded };

/**
 * every namespace's effective layer rules end in a rule that hides it from this
 * shell's own captures. `panels`: what everybody else's captures make of them.
 * `"screen-capture"`: hidden there too. `"self-capture"` (../../niri/
 * niri-self-capture.patch): shown.
 */
export function hidesFromCapture(config: string, namespaces: readonly string[]): HideCheck {
  const top = parseKdl(config);
  if (top.some((nd) => nd.name === "include")) return { ok: false, why: "config uses include; rules there aren't checked", panels: "" };
  const rules = top.filter((nd) => nd.name === "layer-rule");
  const targets: string[] = [];
  for (const ns of namespaces) {
    // the target of the hide rule in force, "" for none.
    let hidden = "";
    for (const rule of rules) {
      const blocks = rule.children.filter((c) => c.name === "block-out-from");
      const last = blocks[blocks.length - 1];
      if (!last) continue;
      const target = last.args[0] as string;
      const hides = (target === "screen-capture" || target === "self-capture") && last.props["kind"] === "hide";
      const applies = ruleApplies(rule, ns);
      if (applies === "yes") hidden = hides ? target : "";
      else if (applies === "maybe" && !hides) hidden = "";
      else if (applies === "maybe" && hidden !== "" && hidden !== target) hidden = "either";
    }
    if (hidden === "") return { ok: false, why: `no active hide rule for ${ns}`, panels: "" };
    targets.push(hidden);
  }
  const all = (target: string): boolean => targets.length > 0 && targets.every((t) => t === target);
  const panels = all("self-capture") ? "shown" : all("screen-capture") ? "hidden" : "";
  return { ok: true, why: `hide rule covers ${namespaces.length} glass namespaces${panels === "shown" ? ", from this shell's captures only" : ""}`, panels };
}

/**
 * a config ConfigLoaded can't be pinned to: niri's `load-config-file --path`
 * loads (and from then on watches) another file without changing its argv,
 * and its IPC doesn't say which file or report layer rules. the probe stamps
 * the file it reads (device:inode size mtime); a reload that leaves that
 * stamp unchanged loaded something else (or nothing new), so the glass stays
 * frozen (`foreign`) until a probe reads a changed stamp, or the shell
 * restarts. the replay niri sends on (re)connect is not a reload and doesn't
 * clear the latch. a `--path` load while the event stream was down goes
 * unnoticed: the replay can't say which file was loaded.
 */
export type ProbeTrigger = "start" | "replay" | "reload";
export type GlassState = { streamUp: boolean; stamp: string | null; foreign: boolean };
export type ProbeResult = { trigger: ProbeTrigger; stamp: string | null; ok: boolean; why: string };
export type GlassVerdict = { stamp: string | null; foreign: boolean; live: boolean; why: string };

export function glassVerdict(s: GlassState, probe: ProbeResult): GlassVerdict {
  if (probe.stamp === null) return { stamp: s.stamp, foreign: s.foreign, live: false, why: probe.why };
  let foreign = s.foreign;
  // only a reload re-points niri at a file; a replay just repeats the last one.
  if (probe.trigger === "reload" && s.stamp !== null) foreign = probe.stamp === s.stamp;
  if (!s.streamUp) return { stamp: probe.stamp, foreign, live: false, why: "niri event stream down" };
  if (foreign) return { stamp: probe.stamp, foreign, live: false, why: "niri reloaded a config other than the unchanged one probed" };
  return { stamp: probe.stamp, foreign, live: probe.ok, why: probe.why };
}

/** coalesces triggers for one rerun: a reload outranks a replay outranks start. */
export function strongerTrigger(a: ProbeTrigger | null, b: ProbeTrigger): ProbeTrigger {
  const rank = { start: 0, replay: 1, reload: 2 };
  return a !== null && rank[a] >= rank[b] ? a : b;
}

/** event-stream reconnect delay after `prev` ms (0: first try): 0.5s doubling to 30s. */
export function reconnectDelay(prev: number): number {
  return prev <= 0 ? 500 : Math.min(prev * 2, 30000);
}

/**
 * per-output fullscreen from niri's event stream. niri's IPC has no
 * fullscreen flag, and a window maximized to the edges reads the same as a
 * fullscreen one (tile and window size, place, offset: 1c42182 tile.rs
 * tile_size, scrolling.rs tiles_origin). so there are two answers for a tile
 * that covers its output's logical size: coversOutput, for looks, counts only
 * the active window, so a dialog over a maximized one is a normal desktop;
 * clearOutput, for the edge strip, counts any in view, as a floating dialog
 * takes the focus and leaves the game under it fullscreen.
 */
export type NiriWorkspace = { id: number; idx?: number; output?: string | null; is_active?: boolean; is_focused?: boolean; active_window_id?: number | null };
/** `tile_pos_in_workspace_view`: null for a tile scrolled out of view; an older niri says null for every tiled one. */
export type NiriLayout = { tile_size?: [number, number]; tile_pos_in_workspace_view?: [number, number] | null; pos_in_scrolling_layout?: [number, number] | null };
export type NiriWindow = { id: number; app_id?: string | null; workspace_id?: number | null; is_focused?: boolean; is_floating?: boolean; layout?: NiriLayout | null | undefined };
/** `hasWorkspaces`, `hasWindows`: the full list came; niri replays both on connect, one after the other. `monitorsOn`: its monitors are powered (`power-off-monitors` ends that), null when it never said: a niri without MonitorsPowerChanged. */
export type NiriModel = { workspaces: Record<string, NiriWorkspace>; windows: Record<string, NiriWindow>; hasWorkspaces: boolean; hasWindows: boolean; monitorsOn: boolean | null; overview: boolean | null };

export function emptyNiriModel(): NiriModel {
  return { workspaces: {}, windows: {}, hasWorkspaces: false, hasWindows: false, monitorsOn: null, overview: null };
}

/** whether the replay is in, so an output without a fullscreen tile really has none. */
export function niriReplayed(m: NiriModel): boolean {
  return m.hasWorkspaces && m.hasWindows;
}

type NiriBounds = { left: boolean | null; right: boolean | null; up: boolean | null; down: boolean | null };
type NiriNavigation = { workspace: number | null; window: number | null; overview: boolean | null; bounds?: NiriBounds };

function floatingBounds(active: NiriWindow, peers: NiriWindow[]): NiriBounds {
  function center(w: NiriWindow, axis: 0 | 1): number {
    const pos = w.layout?.tile_pos_in_workspace_view?.[axis];
    const size = w.layout?.tile_size?.[axis];
    return pos != null && size != null && size > 0 ? pos + size / 2 : NaN;
  }
  // 1c42182 floating.rs compares unrounded tile centers along just one axis.
  // IPC rounds each origin to a physical pixel; at niri's minimum scale (0.1)
  // the difference can be off by 10 logical pixels. don't guess close calls.
  function neighbor(axis: 0 | 1, sign: number): boolean | null {
    const origin = center(active, axis);
    let possible: boolean | null = false;
    for (const w of peers) {
      if (w === active || !w.is_floating) continue;
      const delta = sign * (center(w, axis) - origin);
      if (!Number.isFinite(delta) || Math.abs(delta) <= 10) possible = null;
      else if (delta > 0) return true;
    }
    return possible;
  }
  return { left: neighbor(0, -1), right: neighbor(0, 1), up: neighbor(1, -1), down: neighbor(1, 1) };
}

function windowBounds(m: NiriModel, ws: NiriWorkspace): NiriBounds | null {
  const peers: NiriWindow[] = [];
  for (const w of Object.values(m.windows)) {
    if (w.workspace_id == null) return null; // in transit during an interactive move
    if (w.workspace_id === ws.id) peers.push(w);
  }
  if (!peers.length && ws.active_window_id === null) return { left: false, right: false, up: false, down: false };
  const active = peers.find(w => w.id === ws.active_window_id);
  if (!active) return null;

  // workspace and window events arrive separately. during a reflow two
  // windows can briefly occupy the same slot, or a slot can be missing.
  const slots = new Set<string>();
  for (const w of peers) {
    const pos = w.layout?.pos_in_scrolling_layout;
    if (w.is_floating && !pos) continue;
    if (w.is_floating || !Array.isArray(pos) || pos.length !== 2 || !pos.every(n => Number.isInteger(n) && n > 0)) return null;
    const key = `${pos[0]}:${pos[1]}`;
    if (slots.has(key)) return null;
    slots.add(key);
  }
  if (active.is_floating) return floatingBounds(active, peers);
  for (const w of peers) {
    const pos = w.layout?.pos_in_scrolling_layout;
    if (!pos) continue;
    const [x, y] = pos;
    if ((x > 1 && !slots.has(`${x - 1}:1`)) || (y > 1 && !slots.has(`${x}:${y - 1}`))) return null;
  }
  const origin = active.layout?.pos_in_scrolling_layout;
  if (!origin) return null;
  const [x, y] = origin;
  return { left: x > 1, right: slots.has(`${x + 1}:1`), up: y > 1, down: slots.has(`${x}:${y + 1}`) };
}

function navigationBounds(m: NiriModel, ws: NiriWorkspace, spaces: NiriWorkspace[]): NiriBounds {
  const windows = windowBounds(m, ws);
  const local = spaces.filter(other => other.output === ws.output);
  // 1c42182 monitor.rs: try a window first, then the adjacent workspace
  // on this monitor. empty workspaces count, including the dynamic last one.
  const idx = ws.idx;
  const ordered = spaces.every(s => s.output) && idx != null
    && local.every(s => s.idx != null && Number.isInteger(s.idx) && s.idx >= 1 && s.idx <= local.length)
    && new Set(local.map(s => s.idx)).size === local.length;
  function vertical(window: boolean | null | undefined, workspace: boolean | null): boolean | null {
    if (window || workspace) return true;
    return window === false && workspace === false ? false : null;
  }
  return {
    left: windows?.left ?? null,
    right: windows?.right ?? null,
    up: vertical(windows?.up, ordered ? idx > 1 : null),
    down: vertical(windows?.down, ordered ? idx < local.length : null),
  };
}

/** keep the same snapshot across unrelated events so QML doesn't notify on every layout change. */
export function niriNavigation(m: NiriModel, previous: NiriNavigation | null): NiriNavigation | null {
  if (!niriReplayed(m)) return null;
  const spaces = Object.values(m.workspaces);
  const focus = spaces.filter(ws => ws.is_focused);
  const focused = focus[0];
  const workspace = focused?.id ?? null;
  const window = focused?.active_window_id ?? null;
  const overview = m.overview;
  const bounds = focus.length === 1 && focused?.output && focused.is_active !== false ? navigationBounds(m, focused, spaces) : undefined;
  const old = previous?.bounds;
  if (previous && previous.workspace === workspace && previous.window === window && previous.overview === overview
    && old?.left === bounds?.left && old?.right === bounds?.right && old?.up === bounds?.up && old?.down === bounds?.down) return previous;
  return bounds ? { workspace, window, overview, bounds } : { workspace, window, overview };
}

/** a drag hint, never a dispatch guard or evidence that the action succeeded. */
export function niriCanNavigate(state: NiriNavigation | null, action: string): boolean | null {
  switch (action) {
    case "focus-column-left": return state?.bounds?.left ?? null;
    case "focus-column-right": return state?.bounds?.right ?? null;
    case "focus-window-or-workspace-up": return state?.bounds?.up ?? null;
    case "focus-window-or-workspace-down": return state?.bounds?.down ?? null;
    case "toggle-overview": return typeof state?.overview === "boolean" ? true : null;
    default: return null;
  }
}

function samePair(a?: [number, number] | null, b?: [number, number] | null): boolean {
  return a === b || (!!a && !!b && a.length === 2 && b.length === 2 && a[0] === b[0] && a[1] === b[1]);
}

/** applies one event-stream message; true if it can change what covers an output. */
export function applyNiriEvent(m: NiriModel, ev: Record<string, any>): boolean {
  if (ev["MonitorsPowerChanged"]) {
    const on = ev["MonitorsPowerChanged"].on;
    m.monitorsOn = typeof on === "boolean" ? on : null;
    return false;
  } else if (ev["OverviewOpenedOrClosed"]) {
    const open = ev["OverviewOpenedOrClosed"].is_open;
    m.overview = typeof open === "boolean" ? open : null;
    return false;
  } else if (ev["WorkspacesChanged"]) {
    m.workspaces = {};
    m.hasWorkspaces = true;
    for (const ws of ev["WorkspacesChanged"].workspaces as NiriWorkspace[]) m.workspaces[ws.id] = ws;
  } else if (ev["WorkspaceActivated"]) {
    const { id, focused } = ev["WorkspaceActivated"];
    const ws = m.workspaces[id];
    if (!ws) return false;
    for (const k of Object.keys(m.workspaces)) {
      const o = m.workspaces[k] as NiriWorkspace;
      if (o.output === ws.output) o.is_active = false;
      if (focused) o.is_focused = false;
    }
    ws.is_active = true;
    if (focused) ws.is_focused = true;
  } else if (ev["WorkspaceActiveWindowChanged"]) {
    const { workspace_id, active_window_id } = ev["WorkspaceActiveWindowChanged"];
    const ws = m.workspaces[workspace_id];
    if (!ws) return false;
    ws.active_window_id = active_window_id;
  } else if (ev["WindowsChanged"]) {
    m.windows = {};
    m.hasWindows = true;
    for (const w of ev["WindowsChanged"].windows as NiriWindow[]) m.windows[w.id] = w;
  } else if (ev["WindowOpenedOrChanged"]) {
    const w = ev["WindowOpenedOrChanged"].window as NiriWindow;
    const old = m.windows[w.id];
    m.windows[w.id] = w;
    // Title and keyboard focus churn don't affect navigation, coverage or activeApp.
    if (old && old.workspace_id === w.workspace_id && old.app_id === w.app_id && old.is_floating === w.is_floating
      && samePair(old.layout?.tile_size, w.layout?.tile_size)
      && samePair(old.layout?.tile_pos_in_workspace_view, w.layout?.tile_pos_in_workspace_view)
      && samePair(old.layout?.pos_in_scrolling_layout, w.layout?.pos_in_scrolling_layout)) return false;
  } else if (ev["WindowClosed"]) {
    delete m.windows[ev["WindowClosed"].id];
  } else if (ev["WindowLayoutsChanged"]) {
    for (const [id, layout] of ev["WindowLayoutsChanged"].changes as [number, NiriLayout][]) {
      const w = m.windows[id];
      if (w) w.layout = layout;
    }
  } else return false;
  return true;
}

/** a tile on an output's active workspace: its size and place, null where niri didn't say; `active` for that workspace's active window. */
export type NiriTile = { readonly size: readonly [number, number] | null; readonly pos: readonly [number, number] | null; readonly active: boolean };

/** output name -> the tiles in view on its active workspace, and its active window's wherever it is scrolled; no entry for an output whose active workspace isn't known. */
export function tilesInView(m: NiriModel): Record<string, NiriTile[]> {
  const out: Record<string, NiriTile[]> = {};
  for (const k of Object.keys(m.workspaces)) {
    const ws = m.workspaces[k] as NiriWorkspace;
    if (!ws.is_active || !ws.output) continue;
    const layouts: { id: number; layout: NiriLayout }[] = [];
    // whether this niri gives tiled windows a place: then one without is out of view.
    let placed = false;
    for (const id of Object.keys(m.windows)) {
      const w = m.windows[id] as NiriWindow;
      if (w.workspace_id !== ws.id) continue;
      const layout = w.layout || {};
      if (layout.pos_in_scrolling_layout && layout.tile_pos_in_workspace_view) placed = true;
      layouts.push({ id: w.id, layout });
    }
    const tiles: NiriTile[] = [];
    for (const l of layouts) {
      const pos = l.layout.tile_pos_in_workspace_view || null;
      const active = l.id === ws.active_window_id;
      if (placed && pos === null && l.layout.pos_in_scrolling_layout && !active) continue;
      tiles.push({ size: l.layout.tile_size || null, pos, active });
    }
    out[ws.output] = tiles;
  }
  return out;
}

/** the output holding niri's focused workspace, or "" before the stream says. */
export function focusedOutput(m: NiriModel): string {
  for (const k of Object.keys(m.workspaces)) {
    const ws = m.workspaces[k] as NiriWorkspace;
    if (ws.is_focused && ws.output) return ws.output;
  }
  return "";
}

/** the app id of the focused workspace's active window, "" for none. a layer surface taking the keyboard doesn't change it. */
export function activeApp(m: NiriModel): string {
  for (const k of Object.keys(m.workspaces)) {
    const ws = m.workspaces[k] as NiriWorkspace;
    if (ws.is_focused) return (ws.active_window_id != null && m.windows[ws.active_window_id]?.app_id) || "";
  }
  return "";
}

/** is this at least an output's logical size (2px tolerance for rounding)? */
function fills(size: readonly [number, number], width: number, height: number): boolean {
  return size[0] >= width - 2 && size[1] >= height - 2;
}

/** does the active window's tile cover an output of this logical size? */
export function coversOutput(tiles: readonly NiriTile[] | undefined, width: number, height: number): boolean {
  if (!tiles || !(width > 0) || !(height > 0)) return false;
  return tiles.some((t) => t.active && t.size !== null && fills(t.size, width, height));
}

/**
 * is the output surely free of a fullscreen window? not the inverse of
 * coversOutput: false too under a dialog, over a maximized window, while that can't be told (no workspace or size
 * known, a tile without a size, a fullscreen-sized one without a place) and
 * while a fullscreen-sized tile is partly in view.
 */
export function clearOutput(tiles: readonly NiriTile[] | undefined, width: number, height: number): boolean {
  if (!tiles || !(width > 0) || !(height > 0)) return false;
  return !tiles.some((t) => {
    if (t.size === null) return true;
    if (!fills(t.size, width, height)) return false;
    return t.pos === null || (t.pos[0] < width && t.pos[1] < height && t.pos[0] + t.size[0] > 0 && t.pos[1] + t.size[1] > 0);
  });
}

/** the layer namespaces that draw glass; keep in step with each window's WlrLayershell.namespace. */
export const glassNamespaces = [
  "quickshell-bar",
  "quickshell-notifications",
  "quickshell-notification-center",
  "quickshell-overlay-host",
  "quickshell-control-center",
  "quickshell-launcher",
] as const;
