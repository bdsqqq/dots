/**
 * explicit delegation: a T3 `delegate_task` call must name the child's model
 * and effort.
 *
 * without a `target`, T3 gives the child the parent's model and effort. this
 * blocks such a call and tells the agent what to set, so the choice is made
 * per job from the "models" section of the global guidance.
 *
 * a backstop, not the main control: across 509 delegations in eight days of
 * december 2026, 5 named no model. what agents choose is steered by the guidance itself.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DELEGATE_TOOL = /^mcp__t3[-_]code__delegate_task$/;

/** option ids that carry effort, by provider driver: pi, codex, claude. */
const EFFORT_OPTIONS = ["thinking", "reasoningEffort", "effort"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/** the parts of an explicit target that a delegate_task input leaves out. */
export function missingFromTarget(input: unknown): string[] {
  const target = isRecord(input) ? input.target : undefined;
  const missing: string[] = [];
  if (!isRecord(target) || !isNonEmptyString(target.model))
    missing.push("target.model");
  const options = isRecord(target) ? target.options : undefined;
  const hasEffort =
    isRecord(options) &&
    EFFORT_OPTIONS.some((id) => isNonEmptyString(options[id]));
  if (!hasEffort)
    missing.push(`target.options effort (${EFFORT_OPTIONS.join(", ")})`);
  return missing;
}

export function blockReason(missing: string[]): string {
  return [
    `delegate_task needs an explicit model and effort; missing: ${missing.join("; ")}.`,
    "a child no longer inherits yours.",
    'pick both for this job from the "models" section of the global guidance,',
    "then set target.providerInstanceId, target.model and the effort option",
    "(`thinking` on provider pi). orchestrator_capabilities lists the valid values.",
  ].join(" ");
}

export default function explicitDelegationExtension(pi: ExtensionAPI): void {
  pi.on("tool_call", (event) => {
    if (!DELEGATE_TOOL.test(event.toolName)) return undefined;
    const missing = missingFromTarget(event.input);
    if (missing.length === 0) return undefined;
    return { block: true, reason: blockReason(missing) };
  });
}

if (import.meta.vitest) {
  const { describe, expect, it } = import.meta.vitest;

  function call(toolName: string, input: unknown) {
    let handler: ((event: unknown) => unknown) | undefined;
    const pi = {
      on: (_event: string, next: (event: unknown) => unknown) => {
        handler = next;
      },
    } as unknown as ExtensionAPI;
    explicitDelegationExtension(pi);
    return handler!({ toolName, input }) as
      | { block: boolean; reason: string }
      | undefined;
  }

  const explicit = {
    task: "x",
    target: {
      providerInstanceId: "pi",
      model: "claude-code/claude-opus-5-6",
      options: { thinking: "low" },
    },
  };

  describe("explicit delegation", () => {
    it("lets a delegation through when it names model and effort", () => {
      expect(call("mcp__t3-code__delegate_task", explicit)).toBeUndefined();
      expect(
        call("mcp__t3_code__delegate_task", {
          task: "x",
          target: {
            model: "gpt-6.3-astra",
            options: { reasoningEffort: "medium" },
          },
        }),
      ).toBeUndefined();
    });

    it("blocks a delegation that would inherit the parent's model", () => {
      const result = call("mcp__t3-code__delegate_task", { task: "x" });
      expect(result?.block).toBe(true);
      expect(result?.reason).toContain("target.model");
      expect(result?.reason).toContain("no longer inherits");
    });

    it("blocks a delegation that names a model but no effort", () => {
      const result = call("mcp__t3-code__delegate_task", {
        task: "x",
        target: { model: "claude-code/claude-opus-5-6", options: {} },
      });
      expect(result?.block).toBe(true);
      expect(result?.reason).not.toContain("target.model;");
      expect(result?.reason).toContain("effort");
    });

    it("treats blank values as missing", () => {
      expect(
        missingFromTarget({
          target: { model: " ", options: { thinking: "" } },
        }),
      ).toHaveLength(2);
    });

    it("leaves every other tool alone", () => {
      expect(
        call("mcp__t3-code__t3_thread_send", { message: "x" }),
      ).toBeUndefined();
      expect(call("bash", { cmd: "ls" })).toBeUndefined();
    });
  });
}
