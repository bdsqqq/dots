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

/** does a `match`/`exclude` node select this namespace: yes, no, or only sometimes. */
function matcher(m: KdlNode, namespace: string): Tri {
  let state: Tri = "yes";
  for (const key of Object.keys(m.props)) {
    if (key !== "namespace") {
      state = "maybe";
      continue;
    }
    let re: RegExp;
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

export type HideCheck = { ok: boolean; why: string };

/** every namespace's effective layer rules end in `block-out-from "screen-capture" kind="hide"`. */
export function hidesFromCapture(config: string, namespaces: readonly string[]): HideCheck {
  const top = parseKdl(config);
  if (top.some((nd) => nd.name === "include")) return { ok: false, why: "config uses include; rules there aren't checked" };
  const rules = top.filter((nd) => nd.name === "layer-rule");
  for (const ns of namespaces) {
    let hidden = false;
    for (const rule of rules) {
      const blocks = rule.children.filter((c) => c.name === "block-out-from");
      const last = blocks[blocks.length - 1];
      if (!last) continue;
      const hides = last.args[0] === "screen-capture" && last.props["kind"] === "hide";
      const applies = ruleApplies(rule, ns);
      if (applies === "yes") hidden = hides;
      else if (applies === "maybe" && !hides) hidden = false;
    }
    if (!hidden) return { ok: false, why: `no active hide rule for ${ns}` };
  }
  return { ok: true, why: `hide rule covers ${namespaces.length} glass namespaces` };
}

/** the layer namespaces that draw glass; keep in step with each window's WlrLayershell.namespace. */
export const glassNamespaces = [
  "quickshell-bar",
  "quickshell-notifications",
  "quickshell-overlay-host",
  "quickshell-control-center",
  "quickshell-launcher",
] as const;
