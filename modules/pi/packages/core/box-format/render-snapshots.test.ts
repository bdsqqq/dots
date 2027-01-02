/**
 * Byte-level record of what the terminal shows for tool rows, so renderer
 * refactors can prove they changed nothing.
 *
 * Rows go through the patched ToolExecutionComponent because it owns the status
 * marker, gutter and footer; calling renderCall/renderResult alone misses them.
 * It also swallows renderer exceptions into a fallback, so read new snapshots
 * before accepting them.
 *
 * Each group writes two files in `render-snapshots/`:
 * - `<group>.txt`: readable rows at 80 and 20 columns, styling stripped.
 * - `<group>.ansi.txt`: exact rows at 80 columns. `␛` is ESC, `␇` is BEL and
 *   `⏎` ends a row so trailing padding stays visible.
 */

import {
  initTheme,
  ToolExecutionComponent,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  setCapabilities,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { createBashTool } from "@bds_pi/bash";
import { osc8Link } from "@bds_pi/box-format";
import { createCodeReviewTool } from "@bds_pi/code-review";
import { createDelegateTool } from "@bds_pi/delegate";
import { createFinderTool } from "@bds_pi/finder";
import { createReadGithubTool, createSearchGithubTool } from "@bds_pi/github";
import { createLibrarianTool } from "@bds_pi/librarian";
import { createOracleTool } from "@bds_pi/oracle";
import { createReadWebPageTool } from "@bds_pi/read-web-page";
import { createSkillTool } from "@bds_pi/skill";
import {
  subAgentProgress,
  subAgentResult,
  type SingleResult,
} from "@bds_pi/sub-agent-render";
import { createWebSearchTool } from "@bds_pi/web-search";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// chalk picks its color level at import, and vitest workers have no TTY.
vi.hoisted(() => {
  process.env.FORCE_COLOR = "3";
});

type ShellResult = Parameters<ToolExecutionComponent["updateResult"]>[0];
type Result = Omit<ShellResult, "isError"> & { isError?: boolean };
type Case = {
  title: string;
  tool: ToolDefinition<any>;
  args: Record<string, unknown>;
  /** omitted while the call is still pending. */
  result?: Result;
  isPartial?: boolean;
};

const capabilities = getCapabilities();
beforeAll(() => {
  // Terminal detection reads the environment; fix it before the theme does.
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  initTheme("dark", false);
});
afterAll(() => setCapabilities(capabilities));

function renderRows(
  c: Case,
  width: number,
  expanded: boolean,
): readonly string[] {
  const component = new ToolExecutionComponent(
    c.tool.name,
    "call",
    c.args,
    {},
    c.tool,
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
  const rows = component.render(width, false);
  for (const row of rows)
    expect(
      visibleWidth(row),
      `${c.title} at ${width}: ${row}`,
    ).toBeLessThanOrEqual(width);
  return rows;
}

const plain = (row: string) => stripTerminalSequences(row).trimEnd();
const visibleEscapes = (row: string) =>
  `${row.replaceAll("\x1b", "␛").replaceAll("\x07", "␇")}⏎`;

function snapshot(
  cases: Case[],
  widths: number[],
  format: (row: string) => string,
): string {
  const blocks = cases.flatMap((c) =>
    widths.map((width) => {
      const view = (expanded: boolean) =>
        renderRows(c, width, expanded).map(format).join("\n");
      const collapsed = view(false);
      const expanded = view(true);
      const title = `=== ${c.title} · ${width} columns`;
      return expanded === collapsed
        ? `${title} · collapsed and expanded\n${collapsed}\n`
        : `${title} · collapsed\n${collapsed}\n\n${title} · expanded\n${expanded}\n`;
    }),
  );
  return blocks.join("\n");
}

const text = (value: string, isError = false): Result => ({
  content: [{ type: "text", text: value }],
  isError,
});
const numbered = (count: number, line: (n: number) => string) =>
  Array.from({ length: count }, (_, i) => line(i + 1)).join("\n");

const LONG_PROMPT =
  "find where the transcript shell adds its status marker, its gutter and its footer, then list every caller";
const repository = "https://github.com/owner/repo";

// --- shell ---

const bash = createBashTool();
const COMPOUND = {
  cmd: "cd /tmp && ls -la | head -40 && echo done",
  timeout: 30,
};
const shellCases: Case[] = [
  {
    title: "compound command, 30 lines",
    tool: bash,
    args: COMPOUND,
    result: text(`$ ls -la | head -40\n\n${numbered(30, (n) => `line ${n}`)}`),
  },
  {
    title: "compound command, 30 lines and a wrapped one",
    tool: bash,
    args: COMPOUND,
    result: text(
      `$ ls -la | head -40\n\n${numbered(30, (n) => `line ${n}`)}\na very long line that wraps ${"x".repeat(120)}`,
    ),
  },
  {
    title: "linked output",
    tool: bash,
    args: { cmd: "gh pr view" },
    result: text(
      `$ gh pr view\n\nsee ${osc8Link("https://example.com/pull/1", "pull request 1")} for details`,
    ),
  },
  {
    title: "error",
    tool: bash,
    args: { cmd: "exit 23" },
    result: text("$ exit 23\n\nboom\n[exit code 23]", true),
  },
  { title: "pending", tool: bash, args: { cmd: "sleep 5" } },
  {
    title: "empty output",
    tool: bash,
    args: { cmd: "true" },
    result: text("$ true\n\n"),
  },
];

// --- github ---

const githubCases: Case[] = [
  {
    title: "read_github, line-number gutter",
    tool: createReadGithubTool(),
    args: { repository, path: "src/index.ts" },
    result: text(
      numbered(30, (n) => `${String(n).padStart(3)}: const x${n} = ${n};`),
    ),
  },
  {
    title: "search_github, windowed",
    tool: createSearchGithubTool(),
    args: { repository, pattern: "foo" },
    result: text(numbered(30, (n) => `src/file${n}.ts: match foo`)),
  },
];

// --- web ---

const webSearch = createWebSearchTool(
  {} as Parameters<typeof createWebSearchTool>[0],
);
const readWebPage = createReadWebPageTool() as ToolDefinition<any>;
const searchArgs = { objective: "short objective" };
const pageArgs = { url: "https://example.com/docs" };
const crlf = (count: number) =>
  numbered(count, (n) => `line ${n}`).replaceAll("\n", "\r\n");
/** one color and one link, each opened on an early line and closed on the last. */
const spanning = (count: number) =>
  `plain\n\x1b[31mred ${osc8Link(
    "https://example.com",
    numbered(count, (n) => `linked ${n}`),
  )}\x1b[39m`;

const webCases: Case[] = [
  {
    title: "web_search, 25 lines",
    tool: webSearch,
    args: {
      objective: LONG_PROMPT,
      search_queries: ["pi agent", "tool renderer"],
    },
    result: text(numbered(25, (n) => `result ${n} https://example.com/${n}`)),
  },
  {
    title: "read_web_page, 25 lines",
    tool: readWebPage,
    args: pageArgs,
    result: text(numbered(25, (n) => `paragraph ${n} of the page`)),
  },
  {
    title: "web_search, CRLF, cut",
    tool: webSearch,
    args: searchArgs,
    result: text(crlf(12)),
  },
  {
    title: "read_web_page, CRLF, not cut",
    tool: readWebPage,
    args: pageArgs,
    result: text(crlf(6)),
  },
  {
    title: "web_search, color and link across lines, not cut",
    tool: webSearch,
    args: searchArgs,
    result: text(spanning(4)),
  },
  {
    title: "read_web_page, color and link across lines, cut",
    tool: readWebPage,
    args: pageArgs,
    result: text(spanning(12)),
  },
];

// --- skill ---

const skill = createSkillTool();
const skillCases: Case[] = [
  {
    title: "loaded",
    tool: skill,
    args: { name: "review" },
    result: text('<loaded_skill name="review">instructions</loaded_skill>'),
  },
  {
    title: "not found, long list",
    tool: skill,
    args: { name: "missing" },
    result: text(
      `skill "missing" not found.\n\n${numbered(20, (n) => `skill-${n}`)}`,
      true,
    ),
  },
];

// --- sub-agents ---

const ANSWER = [
  "## Found",
  "",
  "the shell lives in [the patch](https://example.com/patch), **not** in the tools.",
  "",
  numbered(40, (n) => `- \`src/file${n}.ts:${n}\` renders a row`),
  "",
  "conclusion: one shell owns the gutter.",
].join("\n");

const run = (
  agent: string,
  over: Partial<SingleResult> = {},
): SingleResult => ({
  agent,
  task: LONG_PROMPT,
  exitCode: 0,
  output: ANSWER,
  toolCalls: Array.from({ length: 6 }, (_, i) => ({
    id: `child-${i}`,
    name: i % 2 ? "read" : "grep",
    summary: i % 2 ? `src/file${i}.ts:1-40` : `/gutter/ in src/${i}`,
    isError: i === 2,
  })),
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    contextTokens: 0,
    turns: 1,
  },
  ...over,
});

const finder = createFinderTool();
const codeReview = createCodeReviewTool();
const files = ["src/a.ts", "src/b.ts"];
const agentCalls: [ToolDefinition<any>, Record<string, unknown>][] = [
  [finder, { query: LONG_PROMPT }],
  [createLibrarianTool(), { query: LONG_PROMPT }],
  [createOracleTool(), { task: LONG_PROMPT, files }],
  [codeReview, { diff_description: LONG_PROMPT, files }],
  [createDelegateTool(), { prompt: "unused", description: LONG_PROMPT }],
];

const reviewComment = (severity: string, line: number) =>
  [
    "### comment",
    "- **filename:** src/a.ts",
    `- **start line:** ${line}`,
    `- **end line:** ${line}`,
    `- **severity:** ${severity}`,
    "- **comment type:** bug",
    `- **text:** problem on line ${line}`,
    "- **why:** it drops a row",
    "- **fix:** keep the row",
  ].join("\n");

const subAgentCases: Case[] = [
  ...agentCalls.flatMap(([tool, args]): Case[] => [
    { title: `${tool.name}, pending`, tool, args },
    {
      title: `${tool.name}, answer with a failed child call`,
      tool,
      args,
      result: subAgentResult(ANSWER, run(tool.name)),
    },
  ]),
  {
    title: "code_review, comment summary",
    tool: codeReview,
    args: { diff_description: "main..feature", files: ["src/a.ts"] },
    result: subAgentResult(
      "",
      run("code_review", {
        task: "main..feature",
        output: [
          reviewComment("high", 3),
          reviewComment("low", 9),
          reviewComment("high", 12),
        ].join("\n\n"),
      }),
    ),
  },
  {
    title: "finder, running",
    tool: finder,
    args: { query: "short query" },
    result: subAgentProgress(
      "partial answer",
      run("finder", {
        task: "short query",
        exitCode: -1,
        output: "partial answer",
      }),
    ),
    isPartial: true,
  },
  {
    title: "finder, failed",
    tool: finder,
    args: { query: "short query" },
    result: subAgentResult(
      "partial answer",
      run("finder", {
        task: "short query",
        exitCode: 1,
        output: "partial answer",
        stopReason: "error",
        errorMessage: "provider overloaded",
      }),
      true,
    ),
  },
  {
    title: "finder, result without details",
    tool: finder,
    args: { query: "short query" },
    result: text("finder is unavailable"),
  },
];

it.each([
  ["bash", shellCases],
  ["github", githubCases],
  ["web", webCases],
  ["skill", skillCases],
  ["sub-agents", subAgentCases],
])("%s rows match the recorded terminal output", async (group, cases) => {
  await expect(snapshot(cases, [80, 20], plain)).toMatchFileSnapshot(
    `render-snapshots/${group}.txt`,
  );
  await expect(snapshot(cases, [80], visibleEscapes)).toMatchFileSnapshot(
    `render-snapshots/${group}.ansi.txt`,
  );
});
