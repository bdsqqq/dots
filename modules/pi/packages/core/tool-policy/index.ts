/**
 * tool policy evaluation for tool calls.
 *
 * reads rules from ~/.pi/agent/tool-policy.json. these rules are product
 * guardrails for tool routing and ergonomics, not a security boundary.
 * rules are evaluated first-match-wins, matching tool name and params via
 * glob patterns. default action when no rule matches: allow.
 *
 * shape mirrors a simple permission rule format (tool + glob matches + action):
 *   { id?, tool, matches?, action, message? }
 *
 * only "allow" and "reject" actions for now — no "ask" or "delegate"
 * because pi's tool execute API has no confirmation mechanism.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expandPath, isPathWithin, resolveToAbsolute } from "@bds_pi/fs";
import { isPolicyRuleId } from "@bds_pi/tool-failure";

// --- types ---

type ToolPolicyPattern = string | string[];

export interface ToolPolicyRule {
  /** names the rule in telemetry, so unique in its file; see `policyRuleIdentifier`. */
  id?: string;
  tool: string;
  matches?: {
    cmd?: ToolPolicyPattern;
    cwd?: ToolPolicyPattern;
    path?: ToolPolicyPattern;
    within?: ToolPolicyPattern;
  };
  action: "allow" | "reject";
  message?: string;
}

export interface ToolPolicyParams {
  cmd?: string;
  cwd?: string;
  path?: string;
  paths?: string[];
  sessionCwd?: string;
}

export interface ToolPolicyVerdict {
  action: "allow" | "reject";
  message?: string;
  /** identifies the rejecting rule; only on a reject. */
  policyRule?: string;
}

// --- glob matching ---

/**
 * convert a simple glob pattern (only `*` wildcards) to a regex.
 * covers common cases: `*git push*`, `rm *`, `*`.
 * `\*` matches a literal asterisk and `\\` a literal backslash; in JSON,
 * write them as `"\\*"` and `"\\\\"`.
 */
function globToRegex(pattern: string): RegExp {
  const source = pattern.replace(/\\[*\\]|[.+^${}()|[\]\\]|\*/g, (token) => {
    if (token === "*") return ".*";
    return token.length === 2 ? token : `\\${token}`;
  });
  return new RegExp(`^${source}$`, "i");
}

function toPatterns(patterns: ToolPolicyPattern): string[] {
  return Array.isArray(patterns) ? patterns : [patterns];
}

function matchesGlob(value: string, patterns: ToolPolicyPattern): boolean {
  return toPatterns(patterns).some((pattern) =>
    globToRegex(pattern).test(value),
  );
}

function collectObservedPaths(params: ToolPolicyParams): string[] {
  return [params.path, ...(params.paths ?? [])].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

function collectWithinPaths(params: ToolPolicyParams): string[] {
  const observedPaths = collectObservedPaths(params);

  if (typeof params.cwd === "string" && params.cwd.length > 0) {
    observedPaths.push(params.cwd);
  }

  return observedPaths;
}

function resolvePathLike(
  value: string,
  sessionCwd: string | undefined,
): string | null {
  if (sessionCwd) return resolveToAbsolute(value, sessionCwd);

  const expanded = expandPath(value);
  return path.isAbsolute(expanded) ? expanded : null;
}

function matchesWithin(
  params: ToolPolicyParams,
  roots: ToolPolicyPattern,
): boolean {
  const observedPaths = collectWithinPaths(params);
  if (observedPaths.length === 0) return false;

  const resolvedRoots = toPatterns(roots)
    .map((root) => resolvePathLike(root, params.sessionCwd))
    .filter((root): root is string => root !== null);
  if (resolvedRoots.length === 0) return false;

  return observedPaths.every((observedPath) => {
    const resolvedTarget = resolvePathLike(observedPath, params.sessionCwd);
    if (!resolvedTarget) return false;
    return resolvedRoots.some((root) => isPathWithin(root, resolvedTarget));
  });
}

// --- rule identity ---

/**
 * a bounded identifier for a rule that survives reordering and rewording: its
 * `id` when well formed, else a digest of what it matches. to resolve a digest,
 * hash the rules of the policy file that was live at the time.
 */
export function policyRuleIdentifier(rule: ToolPolicyRule): string {
  if (isPolicyRuleId(rule.id)) return rule.id;
  const matches = Object.entries(rule.matches ?? {})
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, patterns]) => [key, toPatterns(patterns)]);
  const digest = createHash("sha256")
    .update(JSON.stringify([rule.tool, matches, rule.action]))
    .digest("hex");
  return `sha256:${digest.slice(0, 16)}`;
}

// --- evaluation ---

export function evaluateToolPolicy(
  toolName: string,
  params: ToolPolicyParams,
  rules: ToolPolicyRule[],
): ToolPolicyVerdict {
  for (const rule of rules) {
    if (!globToRegex(rule.tool).test(toolName)) continue;

    if (rule.matches?.cmd && !matchesGlob(params.cmd ?? "", rule.matches.cmd)) {
      continue;
    }

    if (rule.matches?.cwd) {
      if (!params.cwd || !matchesGlob(params.cwd, rule.matches.cwd)) continue;
    }

    if (rule.matches?.path) {
      const observedPaths = collectObservedPaths(params);
      if (
        observedPaths.length === 0 ||
        !observedPaths.some((observedPath) =>
          matchesGlob(observedPath, rule.matches!.path!),
        )
      ) {
        continue;
      }
    }

    if (rule.matches?.within && !matchesWithin(params, rule.matches.within)) {
      continue;
    }

    return {
      action: rule.action,
      message: rule.message,
      ...(rule.action === "reject"
        ? { policyRule: policyRuleIdentifier(rule) }
        : {}),
    };
  }

  return { action: "allow" };
}

// --- loading ---

const TOOL_POLICY_PATH = path.join(
  os.homedir(),
  ".pi",
  "agent",
  "tool-policy.json",
);

export function loadToolPolicy(): ToolPolicyRule[] {
  try {
    const raw = fs.readFileSync(TOOL_POLICY_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
}

// --- tests ---

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  const RULES: ToolPolicyRule[] = [
    {
      tool: "Bash",
      matches: {
        cmd: [
          "*git add -A*",
          "*git add .",
          "*git add . *",
          "*git add ./",
          "*git add ./ *",
          "*git add ..",
          "*git add .. *",
          "*git add \\*",
          "*git add \\* *",
          "*git add .\\*",
          "*git add .\\* *",
          "*git add ./\\*",
          "*git add ./\\* *",
          "*git add ../\\*",
          "*git add ../\\* *",
        ],
      },
      action: "reject",
      message:
        "stage files explicitly with 'git add <file>' — unstaged changes may not be yours",
    },
    {
      tool: "Bash",
      matches: {
        cmd: ["*git push --force*", "*git push -f*", "*--force-with-lease*"],
      },
      action: "reject",
      message:
        "never force push. if diverged: 'git fetch origin && git rebase origin/main && git push'",
    },
    {
      tool: "Bash",
      matches: { cmd: ["rm *", "* && rm *", "* || rm *", "* ; rm *"] },
      action: "reject",
      message: "use 'trash <file>' instead of rm — recoverable deletion",
    },
    { tool: "*", action: "allow" },
  ];

  describe("policyRuleIdentifier", () => {
    const rule = (over: Partial<ToolPolicyRule> = {}): ToolPolicyRule => ({
      tool: "Bash",
      matches: { cmd: "rm *", cwd: ["/repo"] },
      action: "reject",
      message: "use trash",
      ...over,
    });
    const rejectedBy = (rules: ToolPolicyRule[]) =>
      evaluateToolPolicy("Bash", { cmd: "rm foo", cwd: "/repo" }, rules)
        .policyRule;
    const other: ToolPolicyRule = {
      tool: "Bash",
      matches: { cmd: "git push -f*" },
      action: "reject",
    };

    it("is stable across reordering, rewording and equivalent spelling", () => {
      const original = rejectedBy([rule(), other]);
      expect(original).toMatch(/^sha256:[a-f0-9]{16}$/);
      expect(rejectedBy([other, rule()])).toBe(original);
      expect(rejectedBy([rule({ message: "reworded" })])).toBe(original);
      expect(
        rejectedBy([rule({ matches: { cwd: "/repo", cmd: ["rm *"] } })]),
      ).toBe(original);
    });

    it("changes with a pattern", () => {
      expect(
        rejectedBy([rule({ matches: { cmd: "rm*", cwd: ["/repo"] } })]),
      ).not.toBe(rejectedBy([rule()]));
    });

    it("prefers an id, which survives a pattern edit, unless it is out of shape", () => {
      expect(rejectedBy([rule({ id: "rm" })])).toBe("rm");
      expect(rejectedBy([rule({ id: "rm", matches: { cmd: "rm*" } })])).toBe(
        "rm",
      );
      for (const id of ["", "Use Trash", "-rm", "x".repeat(49)])
        expect(rejectedBy([rule({ id })])).toBe(rejectedBy([rule()]));
    });
  });

  it("finds no two rules sharing an identifier in the repo's policy file", () => {
    const rules: ToolPolicyRule[] = JSON.parse(
      fs.readFileSync(
        new URL("../../../tool-policy.json", import.meta.url),
        "utf8",
      ),
    );
    const identifiers = rules.map(policyRuleIdentifier);
    expect(identifiers).not.toEqual([]);
    expect(identifiers).toEqual([...new Set(identifiers)]);
  });

  describe("evaluateToolPolicy", () => {
    it("allows normal commands", () => {
      expect(evaluateToolPolicy("Bash", { cmd: "git status" }, RULES)).toEqual({
        action: "allow",
      });
      expect(evaluateToolPolicy("Bash", { cmd: "ls -la" }, RULES)).toEqual({
        action: "allow",
      });
      expect(
        evaluateToolPolicy("Bash", { cmd: "nix build .#foo" }, RULES),
      ).toEqual({
        action: "allow",
      });
    });

    it("rejects git add -A", () => {
      const v = evaluateToolPolicy("Bash", { cmd: "git add -A" }, RULES);
      expect(v.action).toBe("reject");
      expect(v.message).toContain("stage files explicitly");
    });

    it.each([
      "git add .",
      "git add . --verbose",
      "git add ./",
      "git add ..",
      "git -C repo status && git add .",
      "git add *",
      "git add * --verbose",
      "git add .*",
      "git add ./*",
      "git add ../*",
    ])("rejects whole-directory staging: %s", (cmd) => {
      expect(evaluateToolPolicy("Bash", { cmd }, RULES).action).toBe("reject");
    });

    it.each([
      "git add .github/workflows/ci.yml",
      "git add .gitignore src/foo.ts",
      "git add ./src/foo.ts",
      "git add ../sibling/foo.ts",
      "git add src/*.ts",
      "git add *.ts",
    ])("allows explicit paths and narrower globs: %s", (cmd) => {
      expect(evaluateToolPolicy("Bash", { cmd }, RULES).action).toBe("allow");
    });

    it("allows explicit git add", () => {
      const v = evaluateToolPolicy(
        "Bash",
        { cmd: "git add src/foo.ts" },
        RULES,
      );
      expect(v.action).toBe("allow");
    });

    it("treats escaped asterisks and backslashes as literals", () => {
      const verdict = (pattern: string, cmd: string) =>
        evaluateToolPolicy("Bash", { cmd }, [
          { tool: "Bash", matches: { cmd: pattern }, action: "reject" },
        ]).action;

      expect(verdict("echo \\*", "echo *")).toBe("reject");
      expect(verdict("echo \\*", "echo foo")).toBe("allow");
      expect(verdict("echo \\\\*", "echo \\foo")).toBe("reject");
      expect(verdict("echo \\\\*", "echo foo")).toBe("allow");
      expect(verdict("echo a\\b", "echo a\\b")).toBe("reject");
    });

    it("rejects force push variants", () => {
      expect(
        evaluateToolPolicy("Bash", { cmd: "git push --force" }, RULES).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Bash", { cmd: "git push -f origin main" }, RULES)
          .action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy(
          "Bash",
          { cmd: "git push --force-with-lease" },
          RULES,
        ).action,
      ).toBe("reject");
    });

    it("allows normal git push", () => {
      expect(
        evaluateToolPolicy("Bash", { cmd: "git push" }, RULES).action,
      ).toBe("allow");
      expect(
        evaluateToolPolicy("Bash", { cmd: "git push origin main" }, RULES)
          .action,
      ).toBe("allow");
    });

    it("rejects rm commands", () => {
      expect(
        evaluateToolPolicy("Bash", { cmd: "rm foo.txt" }, RULES).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Bash", { cmd: "rm -rf /tmp/junk" }, RULES).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Bash", { cmd: "ls && rm foo" }, RULES).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Bash", { cmd: "false || rm foo" }, RULES).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Bash", { cmd: "echo hi ; rm foo" }, RULES).action,
      ).toBe("reject");
    });

    it("allows non-Bash tools via wildcard catch-all", () => {
      expect(evaluateToolPolicy("Read", { cmd: "/etc/passwd" }, RULES)).toEqual(
        {
          action: "allow",
        },
      );
    });

    it("allows everything when no rules", () => {
      expect(evaluateToolPolicy("Bash", { cmd: "rm -rf /" }, [])).toEqual({
        action: "allow",
      });
    });

    it("matches tool name with glob", () => {
      const rules: ToolPolicyRule[] = [
        { tool: "mcp__*", action: "reject", message: "no mcp" },
        { tool: "*", action: "allow" },
      ];
      expect(
        evaluateToolPolicy("mcp__playwright_click", {}, rules).action,
      ).toBe("reject");
      expect(evaluateToolPolicy("Bash", { cmd: "ls" }, rules).action).toBe(
        "allow",
      );
    });

    it("matches cwd globs", () => {
      const rules: ToolPolicyRule[] = [
        {
          tool: "Read",
          matches: { cwd: "/repo/*/docs" },
          action: "reject",
          message: "docs cwd",
        },
        { tool: "*", action: "allow" },
      ];

      expect(
        evaluateToolPolicy("Read", { cwd: "/repo/app/docs" }, rules).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Read", { cwd: "/repo/app/src" }, rules).action,
      ).toBe("allow");
    });

    it("matches path globs against path and paths", () => {
      const rules: ToolPolicyRule[] = [
        {
          tool: "Edit",
          matches: { path: ["src/*.ts", "docs/*.md"] },
          action: "reject",
          message: "tracked path",
        },
        { tool: "*", action: "allow" },
      ];

      expect(
        evaluateToolPolicy("Edit", { path: "src/index.ts" }, rules).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Edit", { paths: ["docs/readme.md"] }, rules).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy("Edit", { path: "assets/logo.svg" }, rules).action,
      ).toBe("allow");
    });

    it("matches within relative to session cwd", () => {
      const rules: ToolPolicyRule[] = [
        {
          tool: "Write",
          matches: { within: "." },
          action: "reject",
          message: "workspace only",
        },
        { tool: "*", action: "allow" },
      ];

      expect(
        evaluateToolPolicy(
          "Write",
          { path: "src/index.ts", sessionCwd: "/repo/project" },
          rules,
        ).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy(
          "Write",
          { path: "/tmp/escape.ts", sessionCwd: "/repo/project" },
          rules,
        ).action,
      ).toBe("allow");
      expect(
        evaluateToolPolicy(
          "Write",
          { path: "../sibling/escape.ts", sessionCwd: "/repo/project" },
          rules,
        ).action,
      ).toBe("allow");
    });

    it("checks within against all observed paths", () => {
      const rules: ToolPolicyRule[] = [
        {
          tool: "Edit",
          matches: { within: "." },
          action: "reject",
          message: "workspace only",
        },
        { tool: "*", action: "allow" },
      ];

      expect(
        evaluateToolPolicy(
          "Edit",
          {
            paths: ["src/index.ts", "docs/readme.md"],
            sessionCwd: "/repo/project",
          },
          rules,
        ).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy(
          "Edit",
          {
            paths: ["src/index.ts", "../sibling/escape.ts"],
            sessionCwd: "/repo/project",
          },
          rules,
        ).action,
      ).toBe("allow");
    });

    it("normalizes within roots and observed paths like file tools", () => {
      const rules: ToolPolicyRule[] = [
        {
          tool: "Read",
          matches: { within: "@docs" },
          action: "reject",
          message: "docs only",
        },
        { tool: "*", action: "allow" },
      ];

      expect(
        evaluateToolPolicy(
          "Read",
          { path: "@docs/readme.md", sessionCwd: "/repo/project" },
          rules,
        ).action,
      ).toBe("reject");
      expect(
        evaluateToolPolicy(
          "Read",
          { path: "~/notes/todo.md", sessionCwd: "/repo/project" },
          rules,
        ).action,
      ).toBe("allow");
    });

    it("checks within against bash cwd even without explicit path args", () => {
      const rules: ToolPolicyRule[] = [
        {
          tool: "Bash",
          matches: { cmd: "printf ok", within: "." },
          action: "allow",
        },
        {
          tool: "Bash",
          matches: { cmd: "printf ok" },
          action: "reject",
          message: "workspace only",
        },
        { tool: "*", action: "allow" },
      ];

      expect(
        evaluateToolPolicy(
          "Bash",
          {
            cmd: "printf ok",
            cwd: "/repo/project",
            sessionCwd: "/repo/project",
          },
          rules,
        ).action,
      ).toBe("allow");
      expect(
        evaluateToolPolicy(
          "Bash",
          {
            cmd: "printf ok",
            cwd: "/tmp",
            sessionCwd: "/repo/project",
          },
          rules,
        ),
      ).toEqual({
        action: "reject",
        message: "workspace only",
        policyRule: expect.stringMatching(/^sha256:/),
      });
    });
  });
}
