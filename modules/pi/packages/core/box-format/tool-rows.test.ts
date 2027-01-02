/**
 * The nine rules in README.md, each checked over generated tool calls.
 *
 * Rows go through the patched ToolExecutionComponent, because it owns the
 * marker, rail and footer. It also swallows renderer exceptions into a
 * fallback, so `show` rethrows them.
 *
 * Inputs are made of numbered tokens, so the expected rows are known without
 * calling the wrapping or windowing code under test. Tests named "(today)" pin
 * a known difference from a rule.
 */

import { pathToFileURL } from "node:url";
import {
  getPackageDir,
  initTheme,
  ToolExecutionComponent,
  type Theme,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  setCapabilities,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { createBashTool } from "@bds_pi/bash";
import { createCodeReviewTool } from "@bds_pi/code-review";
import { createDelegateTool } from "@bds_pi/delegate";
import { createFinderTool } from "@bds_pi/finder";
import {
  createCommitSearchTool,
  createDiffTool,
  createGlobGithubTool,
  createListDirectoryGithubTool,
  createListRepositoriesTool,
  createReadGithubTool,
  createSearchGithubTool,
} from "@bds_pi/github";
import { createLibrarianTool } from "@bds_pi/librarian";
import { createOracleTool } from "@bds_pi/oracle";
import { createReadTool } from "@bds_pi/read";
import { createReadWebPageTool } from "@bds_pi/read-web-page";
import { createSkillTool } from "@bds_pi/skill";
import {
  subAgentProgress,
  subAgentResult,
  type SingleResult,
  type ToolDisplayItem,
} from "@bds_pi/sub-agent-render";
import { createWebSearchTool } from "@bds_pi/web-search";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// chalk picks its color level at import, and vitest workers have no TTY.
vi.hoisted(() => {
  process.env.FORCE_COLOR = "3";
});

const capabilities = getCapabilities();
beforeAll(() => {
  // Terminal detection reads the environment; fix it before the theme does.
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  initTheme("dark", false);
});
afterAll(() => setCapabilities(capabilities));

// --- what the terminal shows ---

type Cell = {
  ch: string;
  bold: boolean;
  fg?: string | undefined;
  bg?: string | undefined;
  link?: string | undefined;
};
type Row = { raw: string; cells: Cell[]; text: string };

/** walks a row's escapes, so a test can ask what one character looks like. */
function parseRow(raw: string): Row {
  const cells: Cell[] = [];
  let style: Omit<Cell, "ch"> = { bold: false };
  const token = /\x1b\[([\d;]*)m|\x1b\]8;[^;]*;(.*?)(?:\x07|\x1b\\)|(.)/gsu;
  for (const [, sgr, url, ch] of raw.matchAll(token)) {
    if (ch !== undefined) cells.push({ ch, ...style });
    else if (url !== undefined) style = { ...style, link: url || undefined };
    else if (sgr !== undefined) {
      const codes = sgr.split(";").map(Number);
      for (let i = 0; i < codes.length; i++) {
        const code = codes[i]!;
        if (code === 0) style = { bold: false, link: style.link };
        else if (code === 1) style.bold = true;
        else if (code === 22) style.bold = false;
        else if (code === 38 || code === 48) {
          const length = codes[i + 1] === 2 ? 5 : 3;
          style[code === 38 ? "fg" : "bg"] = codes
            .slice(i, i + length)
            .join(";");
          i += length - 1;
        } else if (code === 39) style.fg = undefined;
        else if (code === 49 || code === 27) style.bg = undefined;
        else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97))
          style.fg = String(code);
        // inverse video paints a background too.
        else if (
          code === 7 ||
          (code >= 40 && code <= 47) ||
          (code >= 100 && code <= 107)
        )
          style.bg = String(code);
      }
    }
  }
  return {
    raw,
    cells,
    text: cells
      .map((c) => c.ch)
      .join("")
      .trimEnd(),
  };
}

type ShellResult = Parameters<ToolExecutionComponent["updateResult"]>[0];
type Result = Omit<ShellResult, "isError"> & { isError?: boolean };
type Case = {
  title: string;
  tool: ToolDefinition<any>;
  args: Record<string, unknown>;
  /** omitted while the call is still pending. */
  result?: Result | undefined;
  isPartial?: boolean;
};
type View = {
  /** names the rule, tool, state and width in assertion messages. */
  at: string;
  width: number;
  expanded: boolean;
  frame: Row[];
  /** rows of each region, without the shell's three-column prefix. */
  call: Row[];
  result: Row[];
  /** rows each renderer returned, before the shell clamps them. */
  returned: { width: number; rows: readonly string[] }[];
  /** the theme the shell gave the call renderer. */
  theme: Theme | undefined;
};

function renderFrame(c: Case, width: number, expanded: boolean) {
  const returned: View["returned"] = [];
  const thrown: unknown[] = [];
  let theme: Theme | undefined;
  const probe =
    (renderer: (...args: any[]) => Component) =>
    (...args: any[]): Component => {
      try {
        const component = renderer(...args);
        const render = component.render.bind(component);
        // in place: pi's own renderers expect their component back to reuse it.
        component.render = (width) => {
          const rows = render(width);
          returned.push({ width, rows });
          return rows;
        };
        return component;
      } catch (error) {
        thrown.push(error);
        throw error;
      }
    };
  const { renderCall, renderResult } = c.tool;
  const component = new ToolExecutionComponent(
    c.tool.name,
    "call",
    c.args,
    {},
    {
      ...c.tool,
      ...(renderCall && {
        renderCall: probe((...args: Parameters<typeof renderCall>) => {
          theme = args[1];
          return renderCall(...args);
        }),
      }),
      ...(renderResult && { renderResult: probe(renderResult) }),
    },
    { requestRender() {} } as ConstructorParameters<
      typeof ToolExecutionComponent
    >[5],
    "/repo",
  );
  component.setArgsComplete();
  if (c.result)
    component.updateResult(
      { ...c.result, isError: c.result.isError ?? false },
      c.isPartial ?? false,
    );
  component.setExpanded(expanded);
  const frame = component.render(width, false).map(parseRow);
  if (thrown.length) throw thrown[0];
  return { frame, returned, theme };
}

const PREFIX = 3;
function show(rule: number, c: Case, width: number, expanded: boolean): View {
  const { frame, returned, theme } = renderFrame(c, width, expanded);
  // rule 1 checks the footer; dropping it here keeps a footer bug out of the rest.
  const content = (rows: Row[]) => rows.filter((row) => row.text !== " ╰────");
  const rows = content(frame);
  const pending = renderFrame({ ...c, result: undefined }, width, expanded);
  const resultStart = content(pending.frame).length;
  const bodies = (rows: Row[]) =>
    rows.map((row) => {
      const cells = row.cells.slice(PREFIX);
      return { raw: row.raw, cells, text: row.text.slice(PREFIX) };
    });
  return {
    at: `rule ${rule}: ${c.tool.name}, ${c.title}, ${width} columns, ${expanded ? "expanded" : "collapsed"}`,
    width,
    expanded,
    frame,
    call: bodies(rows.slice(1, resultStart)),
    result: bodies(rows.slice(resultStart)),
    returned,
    theme,
  };
}

/** 20 leaves 16 body columns; 21 is odd, so wide characters leave a gap. */
const WIDTHS = [20, 21, 40, 80];
function sweep(
  rule: number,
  cases: Case[],
  check: (view: View, c: Case) => void,
  widths = WIDTHS,
): void {
  expect(cases.length, `rule ${rule}: the sweep has cases`).toBeGreaterThan(0);
  for (const c of cases)
    for (const width of widths)
      for (const expanded of [false, true])
        check(show(rule, c, width, expanded), c);
}

const texts = (rows: Row[]) => rows.map((row) => row.text);
const visible = (rows: Row[]) =>
  rows.flatMap((row) => row.cells.filter((cell) => cell.ch.trim()));
const joined = (cells: Cell[]) => cells.map((cell) => cell.ch).join("");
const squeeze = (value: string) => value.replace(/\s+/g, "");

// --- generated input ---

const range = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
const token = (n: number) => `t${String(n).padStart(3, "0")}`;
const tokensIn = (rows: string[]) => rows.join(" ").match(/t\d{3}/g) ?? [];
/** short enough that no line wraps in 16 columns, so rows = lines. */
const lines = (count: number) => range(count).map((n) => `row ${token(n)}`);
/** one line that wraps between tokens. */
const longLine = (count: number) => range(count).map(token).join(" ");
const link = (url: string, label: string) =>
  `\x1b]8;;${url}\x07${label}\x1b]8;;\x07`;
const DOCS = "https://example.com/docs";

const text = (value: string, isError = false): Result => ({
  content: [{ type: "text", text: value }],
  isError,
});
const IMAGE_ONLY: Result = {
  content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }],
};

// --- tools ---

const repository = "https://github.com/owner/repo";
const bash = createBashTool();
const readGithub = createReadGithubTool();
type GithubCall = {
  tool: ToolDefinition<any>;
  args: Record<string, unknown>;
  argument: string;
  /** what the repository link covers, and where it goes. */
  link?: { url: string; label: string };
};
const repoLink = { url: repository, label: "owner/repo" };
const github: GithubCall[] = [
  {
    tool: readGithub,
    args: { repository, path: "src/index.ts" },
    argument: "owner/repo/src/index.ts",
    link: {
      url: `${repository}/blob/HEAD/src/index.ts`,
      label: "owner/repo/src/index.ts",
    },
  },
  {
    tool: createSearchGithubTool(),
    args: { repository, pattern: "foo" },
    argument: "/foo/ in owner/repo",
    link: repoLink,
  },
  {
    tool: createListDirectoryGithubTool(),
    args: { repository, path: "src" },
    argument: "owner/repo/src",
    link: { url: `${repository}/tree/HEAD/src`, label: "owner/repo/src" },
  },
  {
    tool: createListRepositoriesTool(),
    args: { pattern: "terminal" },
    argument: "terminal",
  },
  {
    tool: createGlobGithubTool(),
    args: { repository, filePattern: "**/*.ts" },
    argument: "**/*.ts in owner/repo",
    link: repoLink,
  },
  {
    tool: createCommitSearchTool(),
    args: { repository, query: "gutter" },
    argument: "owner/repo gutter",
    link: repoLink,
  },
  {
    tool: createDiffTool(),
    args: { repository, base: "main", head: "next" },
    argument: "owner/repo main...next",
    link: repoLink,
  },
];

const webSearch = createWebSearchTool(
  {} as Parameters<typeof createWebSearchTool>[0],
);
const readWebPage = createReadWebPageTool() as ToolDefinition<any>;
const skill = createSkillTool();
const web = [
  { tool: webSearch, args: { objective: "how rows wrap in terminals" } },
  { tool: readWebPage, args: { url: DOCS } },
];

const TASK = "find every caller of the transcript shell";
const codeReview = createCodeReviewTool();
const agents = [
  { tool: createFinderTool(), name: "finder", args: { query: TASK } },
  { tool: createLibrarianTool(), name: "librarian", args: { query: TASK } },
  { tool: createOracleTool(), name: "oracle", args: { task: TASK } },
  { tool: codeReview, name: "code_review", args: { diff_description: TASK } },
  {
    tool: createDelegateTool(),
    name: "Delegate",
    args: { prompt: "unused", description: TASK },
  },
];

const shell = { tool: bash, args: { cmd: "make check --all" } };
/** results through `windowedResult`; web results go through `windowedText`. */
const windowed = [shell, ...github, { tool: skill, args: { name: "missing" } }];
const collapsing = [...windowed, ...web];
const allTools = [...collapsing, ...agents];

const run = (over: Partial<SingleResult> = {}): SingleResult => ({
  agent: "agent",
  task: TASK,
  exitCode: 0,
  output: "done",
  toolCalls: [],
  usage: {
    input: 1234,
    output: 567,
    cacheRead: 89,
    cacheWrite: 10,
    cost: 0.5,
    contextTokens: 1900,
    turns: 3,
  },
  ...over,
});

const isAgent = (tool: ToolDefinition<any>) =>
  agents.some((agent) => agent.tool === tool);

const STATES = ["pending", "partial", "ok", "error"] as const;
/** gives a tool some output, in the shape its `execute` reports for the state. */
function toolCase(
  { tool, args }: { tool: ToolDefinition<any>; args: Record<string, unknown> },
  state: (typeof STATES)[number],
  input: string,
  output: string,
): Case {
  const isPartial = state === "partial";
  const isError = state === "error";
  const c = { title: `${state}, ${input}`, tool, args, isPartial };
  if (state === "pending") return c;
  if (isAgent(tool)) {
    const details = run({
      output,
      exitCode: isPartial ? -1 : isError ? 1 : 0,
      ...(isError && { stopReason: "error", errorMessage: "busy" }),
    });
    const result = isPartial
      ? subAgentProgress(output, details)
      : subAgentResult(output, details, isError);
    return { ...c, result };
  }
  // while streaming, bash sends bare output; the command header comes at the end.
  const header = tool === bash && !isPartial ? `$ ${String(args.cmd)}\n\n` : "";
  return {
    ...c,
    result: {
      ...text(header + output, isError),
      ...(header && { details: { command: args.cmd } }),
    },
  };
}
const imageCase = (on: {
  tool: ToolDefinition<any>;
  args: Record<string, unknown>;
}): Case => ({
  title: "image-only result",
  tool: on.tool,
  args: on.args,
  result: IMAGE_ONLY,
});

// --- rules ---

describe("rule 1: the shell owns the chrome", () => {
  const MARKER = { pending: "●", partial: "●", ok: "✓", error: "✕" };
  const check = (marker: string) => (view: View, c: Case) => {
    const prefixes = view.frame.map((row) =>
      row.text.slice(0, PREFIX).trimEnd(),
    );
    const bodyRows = view.call.length + view.result.length;
    expect(prefixes, `${view.at}: blank row, marker, rail, footer`).toEqual([
      "",
      ` ${marker}`,
      ...range(bodyRows - 1).map(() => " │"),
      ...(c.result ? [" ╰─"] : []),
    ]);
    expect(
      texts(view.frame).filter((row) => row.includes("╰──")),
      `${view.at}: one footer, only under a result`,
    ).toEqual(c.result ? [" ╰────"] : []);
    expect(
      joined(view.frame.flatMap((row) => row.cells).filter((cell) => cell.bg)),
      `${view.at}: characters with a background`,
    ).toBe("");
  };

  it.each(STATES)("frames every tool while %s", (state) => {
    const cases = allTools.flatMap((on) => [
      toolCase(on, state, "12 lines", lines(12).join("\n")),
      toolCase(on, state, "a wrapping line", longLine(12)),
    ]);
    sweep(1, cases, check(MARKER[state]));
  });

  it("frames an image-only result", () => {
    sweep(1, allTools.map(imageCase), check("✓"));
  });
});

describe("rule 2: renderers give content only", () => {
  const callCells = (view: View) => visible(view.call);
  const only = (c: Omit<Case, "title">): Case => ({ title: "call row", ...c });
  const colorOf = (view: View, role: "dim" | "muted") =>
    parseRow(view.theme!.fg(role, "x")).cells[0]!.fg;

  it("shows a bold name and a dim argument", () => {
    const rows = [
      ...agents.map(({ tool, name, args }) => ({
        tool,
        name,
        args,
        argument: TASK,
      })),
      ...github.map((call) => ({ ...call, name: call.tool.name })),
      {
        ...web[0]!,
        name: "web_search",
        argument: "how rows wrap in terminals",
      },
    ];
    for (const { tool, name, args, argument } of rows)
      sweep(2, [only({ tool, args })], (view) => {
        const cells = callCells(view);
        const title = cells.slice(0, name.length);
        const rest = cells.slice(name.length);
        expect(
          joined(cells.filter((cell) => cell.bold)),
          `${view.at}: bold text is the tool name`,
        ).toBe(name);
        expect(joined(title), `${view.at}: the name comes first`).toBe(name);
        expect(joined(rest), `${view.at}: then the argument`).toBe(
          squeeze(argument),
        );
        const dim = colorOf(view, "dim");
        expect(dim, `${view.at}: the theme has a dim color`).toBeDefined();
        expect(
          [...new Set(rest.map((cell) => cell.fg))],
          `${view.at}: the argument has the theme's dim color`,
        ).toEqual([dim]);
        expect(
          title.map((cell) => cell.fg),
          `${view.at}: the name is not dim`,
        ).not.toContain(dim);
      });
  });

  it("cuts long arguments and then adds search queries or a file count", () => {
    type Suffix = [args: Record<string, unknown>, shown: string];
    const files: Suffix[] = [
      [{ files: ["a.ts"] }, "(1 file)"],
      [{ files: ["a.ts", "b.ts"] }, "(2 files)"],
    ];
    const queries: Suffix[] = [
      [{ search_queries: ["rows", "cells"] }, "[rows, cells]"],
    ];
    const previews = [
      {
        tool: webSearch,
        name: "web_search",
        key: "objective",
        max: 70,
        suffixes: queries,
      },
      ...agents.map(({ tool, name, args }) => ({
        tool,
        name,
        key: Object.keys(args).at(-1)!,
        max: tool === codeReview ? 70 : 80,
        suffixes: ["oracle", "code_review"].includes(name) ? files : [],
      })),
    ];
    for (const { tool, name, key, max, suffixes } of previews)
      for (const [extra, suffix] of [[{}, ""] as Suffix, ...suffixes])
        for (const length of [max, max + 1]) {
          const args = { [key]: "x".repeat(length), ...extra };
          const shown = "x".repeat(max) + (length > max ? "..." : "");
          sweep(2, [only({ tool, args })], (view) =>
            expect(
              joined(callCells(view)),
              `${view.at}: ${length} characters`,
            ).toBe(squeeze(name + shown + suffix)),
          );
        }
  });

  it("search queries and file counts after the argument are muted (today)", () => {
    const rows = [
      {
        tool: webSearch,
        args: { objective: "wrapping", search_queries: ["rows", "cells"] },
        argument: "wrapping",
        suffix: "[rows, cells]",
      },
      {
        tool: agents.find(({ name }) => name === "oracle")!.tool,
        args: { task: "wrapping", files: ["a.ts", "b.ts"] },
        argument: "wrapping",
        suffix: "(2 files)",
      },
    ];
    for (const { tool, args, argument, suffix } of rows)
      sweep(2, [only({ tool, args })], (view) => {
        const cells = callCells(view);
        const withColor = (role: "dim" | "muted") =>
          joined(cells.filter((cell) => cell.fg === colorOf(view, role)));
        expect(withColor("dim"), `${view.at}: dim text`).toBe(argument);
        expect(withColor("muted"), `${view.at}: muted text`).toBe(
          squeeze(suffix),
        );
      });
  });

  it("bash shows `$ command` with the program bold", () => {
    sweep(2, [only(shell)], (view) => {
      if (view.expanded) return; // syntax highlighting; rule 7 covers the text.
      expect(view.call[0]!.text, view.at).toMatch(/^\$ make /);
      const bold = visible(view.call).filter((cell) => cell.bold);
      expect(joined(bold), `${view.at}: bold text`).toBe("make");
    });
  });

  it("skill shows `using <name> skill` with the name bold", () => {
    sweep(2, [only({ tool: skill, args: { name: "review" } })], (view) => {
      const cells = callCells(view);
      expect(joined(cells), view.at).toBe("usingreviewskill");
      expect(
        joined(cells.filter((cell) => cell.bold)),
        `${view.at}: bold text`,
      ).toBe("review");
    });
  });

  it("read_web_page shows a bold name and its URL in the same color", () => {
    sweep(2, [only(web[1]!)], (view) => {
      const cells = callCells(view);
      expect(joined(cells), view.at).toBe(`read_web_page${DOCS}`);
      expect(
        joined(cells.filter((cell) => cell.bold)),
        `${view.at}: bold text`,
      ).toBe("read_web_page");
      expect(
        new Set(cells.map((cell) => cell.fg)).size,
        `${view.at}: colors in the row`,
      ).toBe(1);
    });
  });
});

describe("rule 3: collapsed output keeps both ends", () => {
  /** row counts on both sides of the 3 + 5 boundary. */
  const COUNTS = [1, 7, 8, 9, 10, 30];

  /** the expanded rows are the whole output; collapsed must be cut from them. */
  function checkWindow(c: Case, width: number): string[] {
    const full = show(3, c, width, true).result;
    const view = show(3, c, width, false);
    const raws = (rows: Row[]) => rows.map((row) => row.raw);
    if (full.length <= 8) {
      expect(raws(view.result), `${view.at}: nothing to cut`).toEqual(
        raws(full),
      );
    } else {
      expect(texts(view.result), `${view.at}: 3 rows, marker, 5 rows`).toEqual([
        ...texts(full.slice(0, 3)),
        expect.stringMatching(new RegExp(`^ *· ··· ${full.length - 8} `)),
        ...texts(full.slice(-5)),
      ]);
      expect(
        raws(view.result.filter((_, i) => i !== 3)),
        `${view.at}: styling`,
      ).toEqual(raws([...full.slice(0, 3), ...full.slice(-5)]));
      if (width === 80)
        expect(view.result[3]!.text.trim(), view.at).toBe(
          `· ··· ${full.length - 8} more lines`,
        );
    }
    return texts(full);
  }

  const DECORATED: [string, (input: string[]) => string][] = [
    ["plain", (input) => input.join("\n")],
    [
      "colored",
      (input) => input.map((line) => `\x1b[31m${line}\x1b[39m`).join("\n"),
    ],
    ["linked", (input) => input.map((line) => link(DOCS, line)).join("\n")],
  ];

  it.each(collapsing.map((on) => [on.tool.name, on] as const))(
    "%s cuts short lines at 3 + 5",
    (_name, on) => {
      // only bash has a different body while streaming or after a failure.
      const states =
        on === shell
          ? (["partial", "ok", "error"] as const)
          : (["ok"] as const);
      for (const state of states)
        for (const count of COUNTS)
          for (const [kind, decorate] of DECORATED)
            for (const width of WIDTHS) {
              const input = lines(count);
              const title = `${count} ${kind} lines`;
              const c = toolCase(on, state, title, decorate(input));
              expect(
                checkWindow(c, width),
                `rule 3: ${on.tool.name}, ${c.title}, ${width} columns: every line has one row`,
              ).toEqual(input);
            }
    },
  );

  it("counts wrapped rows, not lines, and loses no text", () => {
    for (const on of collapsing)
      for (const count of [3, 24, 25, 27, 28, 60])
        for (const width of WIDTHS) {
          const c = toolCase(
            on,
            "ok",
            `1 line, ${count} words`,
            longLine(count),
          );
          expect(
            tokensIn(checkWindow(c, width)),
            `rule 3: ${on.tool.name}, ${c.title}, ${width} columns: words in order`,
          ).toEqual(range(count).map(token));
        }
  });

  it("keeps whitespace-only lines as blank rows", () => {
    for (const on of collapsing)
      for (const width of WIDTHS) {
        const output = ["t001", "", "  ", "\t", "t002"].join("\n");
        const c = toolCase(on, "ok", "whitespace-only lines", output);
        expect(
          checkWindow(c, width),
          `rule 3: ${on.tool.name}, ${c.title}, ${width} columns`,
        ).toEqual(["t001", "", "", "", "t002"]);
      }
  });

  it("CRLF is one line break", () => {
    for (const on of collapsing)
      for (const count of COUNTS)
        // output cut out of a CRLF text can end in a lone CR.
        for (const end of count === 1 ||
        web.some(({ tool }) => tool === on.tool)
          ? [""]
          : ["", "\r"])
          for (const width of WIDTHS) {
            const input = lines(count);
            const c = toolCase(
              on,
              "ok",
              `${count} CRLF lines${end && ", last CR"}`,
              input.join("\r\n") + end,
            );
            expect(
              checkWindow(c, width),
              `rule 3: ${on.tool.name}, ${c.title}, ${width} columns: no doubled rows`,
            ).toEqual(input);
          }
  });

  it("a last CR keeps its blank row when the text has no CRLF", () => {
    for (const on of windowed)
      for (const [output, rows] of [
        ["progress\r", ["progress", ""]],
        // one line of CRLF output, after bash drops the final newline.
        ["a\r", ["a", ""]],
        ["a\nb\r", ["a", "b", ""]],
      ] as const) {
        const c = toolCase(on, "ok", JSON.stringify(output), output);
        expect(
          checkWindow(c, 80),
          `rule 3: ${on.tool.name}, ${c.title}`,
        ).toEqual(rows);
      }
  });

  it("HTML export has the same two views", async () => {
    const exporter = await htmlExporter();
    for (const on of collapsing.filter(({ tool }) => tool !== bash))
      for (const count of COUNTS) {
        const c = toolCase(on, "ok", `${count} lines`, lines(count).join("\n"));
        const html = exporter(c);
        const where = `rule 3: ${on.tool.name}, ${c.title}, HTML export`;
        expect(html.collapsed !== undefined, `${where}: has a short view`).toBe(
          count > 8,
        );
        for (const expanded of [false, true]) {
          const { frame } = show(3, c, 100, expanded);
          expect(
            htmlRows((expanded ? undefined : html.collapsed) ?? html.expanded),
            `${where}, ${expanded ? "expanded" : "collapsed"}`,
          ).toEqual(texts(frame));
        }
      }
  });
});

describe("rule 4: rows never exceed the width", () => {
  const check = (view: View) => {
    const tooWide = (rows: readonly string[], width: number) =>
      rows.filter((row) => visibleWidth(row) > width);
    expect(
      tooWide(
        view.frame.map((row) => row.raw),
        view.width,
      ),
      `${view.at}: rows on screen`,
    ).toEqual([]);
    // the shell clamps what it is given, which hides a renderer that overflows.
    for (const { width, rows } of view.returned)
      expect(
        tooWide(rows, width),
        `${view.at}: rows a renderer returned for ${width} columns`,
      ).toEqual([]);
  };

  const OUTPUTS = {
    "wrapping words": longLine(60),
    "one unbroken word": "x".repeat(300),
    "wide characters": "漢字".repeat(60),
    "colored link": `\x1b[31m${link(DOCS, longLine(60))}\x1b[39m`,
    "CRLF lines": lines(12).join("\r\n"),
    "numbered lines": range(12)
      .map((n) => `${n + 990}: ${longLine(8)}`)
      .join("\n"),
  };

  it.each(["partial", "ok", "error"] as const)(
    "with every kind of output while %s",
    (state) => {
      for (const [kind, output] of Object.entries(OUTPUTS))
        sweep(
          4,
          allTools.map((on) => toolCase(on, state, kind, output)),
          check,
        );
    },
  );

  it("with long arguments", () => {
    const long = longLine(60);
    const wide = "漢字".repeat(60);
    for (const value of [long, wide, "x".repeat(300)])
      sweep(
        4,
        allTools.map(({ tool, args }) => ({
          title: "long arguments",
          tool,
          args: Object.fromEntries(
            Object.keys(args).map((key) => [key, value]),
          ),
        })),
        check,
      );
  });

  it("with compound commands", () => {
    const cmd = range(4)
      .map((n) => `program${n} ${longLine(20)}`)
      .join(" && ");
    for (const timeout of [undefined, 30])
      sweep(
        4,
        STATES.map((state) =>
          toolCase(
            { tool: bash, args: { cmd, timeout } },
            state,
            "compound",
            "done",
          ),
        ),
        check,
      );
  });

  it("with an image-only result", () => {
    sweep(4, allTools.map(imageCase), check);
  });
});

describe("rule 5: links are OSC 8", () => {
  const linkedCalls = github.flatMap(({ tool, args, link }) =>
    link ? [{ tool, args, link }] : [],
  );

  it("github call rows link the repository, file or directory", () => {
    expect(linkedCalls).toHaveLength(6);
    for (const { tool, args, link } of linkedCalls)
      sweep(5, [{ title: "call row", tool, args }], (view) => {
        const linked = visible(view.call).filter((cell) => cell.link);
        expect(joined(linked), `${view.at}: linked text`).toBe(link.label);
        expect(
          [...new Set(linked.map((cell) => cell.link))],
          `${view.at}: link target`,
        ).toEqual([link.url]);
      });
  });

  /** words starting with `t` are linked, the rest are not. */
  const check = (view: View) => {
    const words = view.result.flatMap((row) => [
      ...[...row.text.matchAll(/\S+/g)].map((match) => ({
        word: match[0],
        links: [
          ...new Set(
            row.cells
              .slice(match.index, match.index + match[0].length)
              .map((cell) => cell.link),
          ),
        ],
      })),
    ]);
    const linked = words.filter(({ word }) => /^t\d{3}$/.test(word));
    expect(linked.length, `${view.at}: linked words shown`).toBeGreaterThan(0);
    for (const { word, links } of linked)
      expect(links, `${view.at}: link on ${word}`).toEqual([DOCS]);
    for (const { word, links } of words.filter(({ word }) => word === "plain"))
      expect(links, `${view.at}: link on ${word}`).toEqual([undefined]);
  };

  it("linked output stays linked when it wraps or is cut", () => {
    for (const count of [3, 12, 60])
      sweep(
        5,
        collapsing.flatMap((on) => [
          toolCase(
            on,
            "ok",
            `one link of ${count} words`,
            `plain ${link(DOCS, longLine(count))} plain`,
          ),
          toolCase(
            on,
            "ok",
            `${count} links`,
            range(count)
              .map((n) => `plain ${link(DOCS, token(n))} plain`)
              .join("\n"),
          ),
        ]),
        check,
      );
  });

  it("web output keeps a link that spans lines", () => {
    for (const count of [3, 12])
      sweep(
        5,
        web.map((on) =>
          toolCase(
            on,
            "ok",
            `one link over ${count} lines`,
            `plain\n${link(DOCS, range(count).map(token).join("\n"))}\nplain`,
          ),
        ),
        check,
      );
  });

  it("HTML export turns them into anchors", async () => {
    const exporter = await htmlExporter();
    for (const { tool, args, link } of linkedCalls) {
      const c = { title: "call row", tool, args, result: text("done") };
      const anchors = [
        ...exporter(c).expanded.matchAll(
          /<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g,
        ),
      ].map(([, url, label]) => [url, htmlText(label!)]);
      expect(anchors, `rule 5: ${tool.name}, HTML export`).toEqual([
        [link.url, link.label],
      ]);
    }
  });
});

describe("rule 6: read_github files get a line-number gutter", () => {
  const numbered = (count: number, line: (n: number) => string, end = "\n") =>
    range(count)
      .map((n) => `${n}: ${line(n)}`)
      .join(end);

  it("aligns numbers, continuation rows and the marker on one rule", () => {
    const cases = [9, 10, 30, 99, 100].flatMap((count) =>
      [1, 12].map((words) => ({
        count,
        words,
        c: toolCase(
          github[0]!,
          "ok",
          `${count} lines of ${words} words`,
          numbered(count, (n) =>
            `${token(n)} ${"word ".repeat(words - 1)}`.trim(),
          ),
        ),
      })),
    );
    for (const { count, words, c } of cases)
      sweep(6, [c], (view) => {
        const digits = String(count).length;
        const numbers: number[] = [];
        for (const { text } of view.result) {
          const marker = text.trim().startsWith("· ···");
          expect(
            text[digits + 1],
            `${view.at}: column ${digits + 2} of "${text}"`,
          ).toBe(marker ? "·" : "│");
          const gutter = text.slice(0, digits + 1);
          const [first] = tokensIn([text]);
          if (marker) expect(gutter.trim(), view.at).toBe("");
          else if (first) {
            const n = Number(first.slice(1));
            numbers.push(n);
            expect(gutter, `${view.at}: number of "${text}"`).toBe(
              `${String(n).padStart(digits)} `,
            );
          } else
            expect(gutter, `${view.at}: continuation "${text}"`).toBe(
              " ".repeat(digits + 1),
            );
        }
        if (view.expanded)
          expect(numbers, `${view.at}: every line is numbered`).toEqual(
            range(count),
          );
        if (words > 1 && view.width === 20 && view.expanded)
          expect(view.result.length, `${view.at}: wraps`).toBeGreaterThan(
            count,
          );
      });
  });

  it("other github tools print no line numbers, so their text stays as given", () => {
    const input = numbered(30, token);
    for (const on of github.slice(1))
      sweep(6, [toolCase(on, "ok", "numbered lines", input)], (view) => {
        expect(
          texts(view.result).filter((row) => row.includes("│")),
          `${view.at}: gutter rows`,
        ).toEqual([]);
        if (view.expanded)
          expect(texts(view.result), `${view.at}: text as given`).toEqual(
            input.split("\n"),
          );
      });
  });

  it("read keeps pi's native view, without the gutter", () => {
    const tool = createReadTool() as ToolDefinition<any>;
    const on = { tool, args: { path: "src/notes.txt" } };
    const inputs = {
      plain: lines(30).join("\n"),
      numbered: numbered(30, token),
    };
    for (const [kind, input] of Object.entries(inputs))
      sweep(6, [toolCase(on, "ok", `${kind} lines`, input)], (view) => {
        const rows = texts(view.result);
        expect(
          rows.filter((row) => /^\s*\d*\s*│/.test(row)),
          `${view.at}: gutter rows`,
        ).toEqual([]);
        // pi shows no file text until the row is expanded.
        expect(rows.filter(Boolean), `${view.at}: text as given`).toEqual(
          view.expanded ? input.split("\n") : [],
        );
      });
  });

  it("CRLF files have the gutter too", () => {
    // a read_range ends after the last line's CR.
    const input = `${numbered(8, token, "\r\n")}\r`;
    sweep(6, [toolCase(github[0]!, "ok", "CRLF lines", input)], (view) => {
      expect(texts(view.result), view.at).toEqual(
        range(8).map((n) => `${n} │ ${token(n)}`),
      );
    });
  });
});

describe("rule 7: bash shows a compound command as a tree", () => {
  const program = (n: number) => `run${n}`;
  const commands = [" && ", " || ", " | ", "; ", "\n"].flatMap((separator) =>
    range(5).flatMap((stages) =>
      [undefined, 30].map((timeout) => ({
        stages,
        separator,
        timeout,
        cmd: range(stages)
          .map((n) => `${program(n)} ${token(n)}`)
          .join(separator),
      })),
    ),
  );
  const title = (c: { stages: number; separator: string; timeout?: unknown }) =>
    `${c.stages} stages by ${JSON.stringify(c.separator)}${c.timeout ? " with timeout" : ""}`;

  it("has one row per stage when collapsed and the full command when expanded", () => {
    for (const command of commands) {
      const { stages, separator, cmd, timeout } = command;
      const c = {
        title: title(command),
        tool: bash,
        args: { cmd, timeout },
      };
      const suffix = timeout ? ` (timeout ${timeout}s)` : "";
      sweep(7, [c], (view) => {
        if (view.expanded) {
          expect(
            joined(visible(view.call)),
            `${view.at}: the whole command`,
          ).toBe(squeeze(`$ ${cmd}${suffix}`));
          return;
        }
        const shownSeparator = separator === "\n" ? "↵" : separator.trim();
        const expected = range(stages).map((n) => {
          const last = n === stages;
          const branch = n === 1 ? "" : last ? "╰ " : "├ ";
          const end = last ? suffix : ` ${shownSeparator}`;
          return `${branch}$ ${program(n)} ${token(n)}${end}`;
        });
        expect(texts(view.call), `${view.at}: tree`).toEqual(
          expected.map((row) =>
            row.length > view.width - 4
              ? `${row.slice(0, view.width - 5).trimEnd()}…`
              : row,
          ),
        );
      });
    }
  });

  it("never repeats the command in the result", () => {
    for (const command of commands.filter(({ stages }) => stages % 2)) {
      const { cmd, timeout } = command;
      if (timeout) continue; // the result does not depend on it.
      const on = { tool: bash, args: { cmd, timeout } };
      const output = range(12).map((n) => `out ${n}`);
      const cases = (["partial", "ok", "error"] as const).map((state) =>
        toolCase(on, state, title(command), output.join("\n")),
      );
      sweep(7, cases, (view) => {
        expect(view.result[0]!.text, `${view.at}: first output row`).toBe(
          "out 1",
        );
        expect(
          texts(view.result).filter((row) => /run\d|t\d{3}|^\$/.test(row)),
          `${view.at}: command text in the result`,
        ).toEqual([]);
      });
    }
  });

  it("hides a command that contains a blank line", () => {
    const on = { tool: bash, args: { cmd: "run1 t001\n\nrun2 t002" } };
    const cases = (["ok", "error"] as const).map((state) =>
      toolCase(on, state, "blank line", "out 1"),
    );
    sweep(7, cases, (view) => {
      expect(texts(view.result), view.at).toEqual(["out 1"]);
    });
  });

  const bashCase = (title: string, output: string, details?: object): Case => ({
    ...shell,
    title,
    result: { ...text(output), details },
  });

  it("keeps the blank row after a command with a trailing newline", () => {
    const command = "printf 'ok'\n";
    const c = bashCase("trailing newline", `$ ${command}\n\nok`, { command });
    sweep(7, [c], (view) => {
      expect(texts(view.result), view.at).toEqual(["", "ok"]);
    });
  });

  it("strips a `$ ` paragraph that is not the known command", () => {
    const output = "$ cmd\n\nout";
    const cases = [
      { ...bashCase("streaming", output), isPartial: true },
      bashCase("no metadata", output),
      bashCase("other command", output, { command: "other" }),
      bashCase("other command, blank line", output, { command: "a\n\nb" }),
      bashCase("aborted", output, {
        command: "other",
        process: { status: "aborted" },
      }),
    ];
    sweep(7, cases, (view) => {
      expect(texts(view.result), view.at).toEqual(["out"]);
    });
  });

  it("keeps timed-out output that starts with `$ `", () => {
    // a timeout reports the output without the command header, so even an
    // exact match is output.
    for (const command of ["make", "make all", "make\n\nmake all"]) {
      const output = `$ ${command}\n\nout\n\ntimed out`;
      const cases = [command, "other"].map((known) =>
        bashCase(`timed out, ran ${JSON.stringify(known)}`, output, {
          command: known,
          process: { status: "timed_out" },
        }),
      );
      sweep(7, cases, (view) => {
        expect(texts(view.result), view.at).toEqual(output.split("\n"));
      });
    }
  });
});

describe("rule 8: sub-agents lead with the failure reason, then the answer", () => {
  const KINDS = {
    error: /^\[[\w ]+\]/,
    summary: /^\d+ comments?: /,
    answer: /^- item \d+$/,
    answerCut: /^… \d+ rows/,
    call: /^[├╰] [✓✕⋯] Grep c\d+/,
    callsCut: /^… \d+ calls/,
    hint: /^\/tool-output/,
  };
  type Kind = keyof typeof KINDS;
  /** names each result row; anything else, like a usage footer, fails here. */
  const kinds = (view: View): Kind[] =>
    texts(view.result).map((row) => {
      const kind = (Object.keys(KINDS) as Kind[]).find((k) =>
        KINDS[k].test(row),
      );
      expect(kind, `${view.at}: unexpected row "${row}"`).toBeDefined();
      return kind!;
    });
  const rowsOf = (view: View, kind: Kind) =>
    texts(view.result).filter((row) => KINDS[kind].test(row));
  const numbersIn = (rows: string[]) =>
    rows.map((row) => Number(row.match(/\d+/)![0]));

  const ascending = (values: number[]) => [...values].sort((a, b) => a - b);

  const answer = (count: number) =>
    range(count)
      .map((n) => `- item ${n}`)
      .join("\n");
  const call = (n: number, isError?: boolean): ToolDisplayItem => ({
    id: `call-${n}`,
    name: "grep",
    summary: `c${n}`,
    ...(isError !== undefined && { isError }),
  });
  const settled = (
    on: (typeof agents)[number],
    title: string,
    over: Partial<SingleResult>,
  ): Case => {
    const details = run(over);
    const isError = details.exitCode > 0;
    const result = subAgentResult(details.output!, details, isError);
    return { title, tool: on.tool, args: on.args, result };
  };
  const failure = { exitCode: 1, stopReason: "error", errorMessage: "busy" };
  const ORDER: Kind[] = ["error", "answer", "answerCut", "call", "callsCut"];

  it("puts the reason above the answer, and calls after it", () => {
    const toolCalls = [call(1, true)];
    for (const on of agents) {
      const cases = [3, 40].map((count) =>
        settled(on, `failed, ${count} items`, {
          ...failure,
          output: answer(count),
          toolCalls,
        }),
      );
      sweep(8, cases, (view) => {
        expect(view.result[0]!.text, `${view.at}: reason first`).toBe(
          "[error] busy",
        );
        const order = kinds(view)
          .filter((kind) => kind !== "hint" && kind !== "answerCut")
          .map((kind) => ORDER.indexOf(kind));
        expect(order, `${view.at}: reason, answer, calls`).toEqual(
          ascending(order),
        );
        expect(new Set(order).size, `${view.at}: all three show`).toBe(3);
      });
    }
  });

  it("keeps both ends of the answer in 8 rows, or 26 expanded", () => {
    for (const on of agents)
      for (const count of [1, 7, 8, 9, 26, 27, 40])
        sweep(
          8,
          [settled(on, `${count} items`, { output: answer(count) })],
          (view) => {
            const max = view.expanded ? 26 : 8;
            const items = numbersIn(rowsOf(view, "answer"));
            const cut = numbersIn(rowsOf(view, "answerCut"));
            expect(
              items.length + cut.length,
              `${view.at}: rows in the answer`,
            ).toBe(Math.min(count, max));
            expect(items[0], `${view.at}: first item`).toBe(1);
            expect(items.at(-1), `${view.at}: last item`).toBe(count);
            expect(items, `${view.at}: items stay in order`).toEqual(
              ascending(items),
            );
            expect(
              items.length + (cut[0] ?? 0),
              `${view.at}: shown and omitted rows add up`,
            ).toBe(count);
            expect(kinds(view).includes("hint"), `${view.at}: hint`).toBe(
              count > max,
            );
          },
        );
  });

  it("shows failed calls first and successes only while running or expanded", () => {
    const outcomes: [string, (boolean | undefined)[]][] = [
      ["3 ok", [false, false, false]],
      ["1 failed of 6", range(6).map((n) => n === 2)],
      ["3 failed of 20", range(20).map((n) => n <= 3)],
      ["4 failed of 6", range(6).map((n) => n <= 4)],
      ["12 failed of 30", range(30).map((n) => n % 5 < 2)],
      ["13 failed of 30", range(30).map((n) => n <= 13)],
      ["2 unfinished of 5", [false, true, undefined, false, undefined]],
    ];
    for (const on of agents)
      for (const [title, errors] of outcomes)
        for (const running of [false, true]) {
          const toolCalls = errors.map((isError, i) => call(i + 1, isError));
          const over = { output: answer(1), toolCalls };
          const c = running
            ? {
                title: `running, ${title}`,
                tool: on.tool,
                args: on.args,
                result: subAgentProgress("", run({ ...over, exitCode: -1 })),
                isPartial: true,
              }
            : settled(on, title, over);
          sweep(8, [c], (view) => {
            const eligible = errors.flatMap((isError, i) =>
              running || view.expanded || isError !== false ? [i + 1] : [],
            );
            const failed = eligible.filter((n) => errors[n - 1] === true);
            const limit = view.expanded ? 12 : 3;
            const shown = rowsOf(view, "call").map((row) =>
              Number(row.match(/c(\d+)/)![1]),
            );
            expect(shown.length, `${view.at}: call rows`).toBe(
              Math.min(eligible.length, limit),
            );
            expect(
              eligible.filter((n) => shown.includes(n)),
              `${view.at}: allowed calls, in order`,
            ).toEqual(shown);
            const shownFailures = shown.filter((n) => failed.includes(n));
            expect(shownFailures.length, `${view.at}: failures first`).toBe(
              Math.min(failed.length, limit),
            );

            const hidden = eligible.length - shown.length;
            const hiddenFailures = failed.length - shownFailures.length;
            const count = `… ${hidden} calls omitted${hiddenFailures ? ` (${hiddenFailures} failed)` : ""}`;
            const fits = count.length <= view.width - 4;
            expect(
              rowsOf(view, "callsCut"),
              `${view.at}: the rest are counted`,
            ).toEqual(
              hidden
                ? [fits ? count : expect.stringMatching(`^… ${hidden} calls`)]
                : [],
            );
            expect(kinds(view).includes("hint"), `${view.at}: hint`).toBe(
              shown.length < errors.length || (hidden > 0 && !fits),
            );
          });
        }
  });

  it("hints at /tool-output only when something is cut or hidden", () => {
    const wide = { ...call(1, true), summary: `c1 ${"x".repeat(200)}` };
    const reason = { ...failure, errorMessage: longLine(80) };
    const HINTS: [string, Partial<SingleResult>, boolean][] = [
      ["nothing cut", { output: answer(2), toolCalls: [call(1, true)] }, false],
      ["answer cut", { output: answer(40) }, true],
      ["reason cut", { output: answer(2), ...reason }, true],
      ["call row cut", { output: answer(2), toolCalls: [wide] }, true],
      [
        "calls hidden",
        { output: answer(2), toolCalls: range(20).map((n) => call(n, false)) },
        true,
      ],
    ];
    for (const on of agents)
      for (const [title, over, hinted] of HINTS)
        sweep(8, [settled(on, title, over)], (view) => {
          const hints = rowsOf(view, "hint");
          expect(hints.length, `${view.at}: hint rows`).toBe(hinted ? 1 : 0);
          if (hinted)
            expect(view.result.at(-1)!.text, `${view.at}: hint is last`).toBe(
              hints[0],
            );
        });
  });

  it("failed code_review shows the reason, then its summary, then the answer", () => {
    const output = range(2)
      .map((n) => `### comment\n- **severity:** high\n- **text:** item ${n}`)
      .join("\n");
    const on = agents.find(({ tool }) => tool === codeReview)!;
    const c = settled(on, "failed with comments", { ...failure, output });
    sweep(8, [c], (view) => {
      const rows = texts(view.result);
      const answer = rows.findIndex((row) => row.includes("### comment"));
      expect(rows[0], `${view.at}: reason first`).toBe("[error] busy");
      // the summary wraps at 20 columns.
      expect(
        rows.slice(1, answer).join(" "),
        `${view.at}: summary, then the answer`,
      ).toBe("2 comments: 2 high");
    });
  });
});

describe("rule 9: empty output says `(no output)`", () => {
  const check = (view: View) =>
    expect(texts(view.result), view.at).toEqual(["(no output)"]);

  it("in bash", () => {
    const cases = (["partial", "ok", "error"] as const).map((state) =>
      toolCase(shell, state, "empty", ""),
    );
    sweep(9, cases, check);
  });

  it("in sub-agents, with and without run details", () => {
    for (const { tool, args } of agents)
      for (const blank of ["", "\n \n"]) {
        const details = run({ output: blank });
        const title = `${JSON.stringify(blank)} output`;
        sweep(
          9,
          [
            { title, tool, args, result: subAgentResult(blank, details) },
            {
              title: `${title}, no details`,
              tool,
              args,
              result: text(blank),
            },
            { title: "no content", tool, args, result: { content: [] } },
          ],
          check,
        );
      }
  });

  it("in the shell fallback for a tool without renderers", () => {
    const { renderCall: _call, renderResult: _result, ...tool } = bash;
    sweep(
      9,
      [
        { title: "no renderers, empty", tool, args: {}, result: text("") },
        {
          title: "no renderers, no content",
          tool,
          args: {},
          result: { content: [] },
        },
      ],
      check,
    );
  });

  it("in windowedResult only when there is no text part", () => {
    for (const { tool, args } of windowed.filter((on) => on !== shell)) {
      const empty = { title: "no content", tool, args };
      sweep(9, [{ ...empty, result: { content: [] } }], check);
      sweep(
        9,
        [{ title: "empty text", tool, args, result: text("") }],
        (view) => expect(texts(view.result), view.at).toEqual([""]),
      );
    }
  });

  it("when the result is only an image the terminal cannot show", () => {
    sweep(9, [...windowed, web[0]!].map(imageCase), check);
  });
});

// --- HTML export ---

type Exported = { collapsed?: string; expanded: string };
/** the export runs the same shell at 100 columns. */
async function htmlExporter(): Promise<(c: Case) => Exported> {
  const load = (path: string) =>
    import(pathToFileURL(`${getPackageDir()}/dist/${path}`).href);
  const { theme } = await load("modes/interactive/theme/theme.js");
  const { createToolHtmlRenderer } = await load(
    "core/export-html/tool-renderer.js",
  );
  return (c) => {
    const renderer = createToolHtmlRenderer({
      getToolRenderers: () => c.tool,
      theme,
      cwd: "/repo",
    });
    renderer.renderCall("call", c.tool.name, c.args);
    return renderer.renderResult(
      "call",
      c.tool.name,
      c.result!.content,
      c.result!.details,
      c.result!.isError ?? false,
    );
  };
}
const htmlText = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&nbsp;", " ")
    .trimEnd();
const htmlRows = (html: string) =>
  html
    .split(/<\/div>/)
    .slice(0, -1)
    .map(htmlText);
