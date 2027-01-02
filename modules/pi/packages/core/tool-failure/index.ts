/**
 * how a tool states why it failed, and how an observer reads that statement.
 *
 * the statement is `details.failure` on a RETURNED result with `isError: true`.
 * the SDK keeps only the message of a thrown error, so a throw cannot carry it.
 * a cause is a code, never text: the result itself already holds the message.
 */

export const TOOL_FAILURE_CAUSES = [
  "policy_rejected",
  "invalid_arguments",
  "timeout",
  "aborted",
  "nonzero_exit",
  "signal_exit",
  "spawn_error",
  "not_executed",
  "unknown",
] as const;

export type ToolFailureCause = (typeof TOOL_FAILURE_CAUSES)[number];

export interface ToolFailure {
  cause: ToolFailureCause;
  /** the tool-policy rule that rejected the call; only with `policy_rejected`. */
  policyRule?: string;
}

export interface FailedToolResult {
  content: { type: "text"; text: string }[];
  details: { failure: ToolFailure };
  structuredContent: undefined;
  isError: true;
}

/** an authored rule `id`: short, lowercase and safe to copy into telemetry. */
export function isPolicyRuleId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,47}$/.test(value);
}

/**
 * build the result of a call the tool refused, in place of throwing `message`.
 *
 * `structuredContent` is present but undefined on purpose: `withPromptPatch`
 * then adds none, and a codemode script's call rejects with `message`, as it
 * does for a throw. with structured content it would resolve instead.
 */
export function failedToolResult(
  message: string,
  failure: ToolFailure,
): FailedToolResult {
  return {
    content: [{ type: "text", text: message }],
    details: { failure },
    structuredContent: undefined,
    isError: true,
  };
}

/**
 * read a tool's statement from an untrusted result. undefined when there is no
 * valid one; a malformed `policyRule` is dropped and the cause kept.
 */
export function readToolFailure(result: unknown): ToolFailure | undefined {
  try {
    const failure = (
      result as { details?: { failure?: Record<string, unknown> } } | undefined
    )?.details?.failure;
    const stated = failure?.cause;
    const cause = TOOL_FAILURE_CAUSES.find((known) => known === stated);
    if (!cause) return undefined;
    const rule = cause === "policy_rejected" ? failure?.policyRule : undefined;
    return isPolicyRuleId(rule) ||
      (typeof rule === "string" && /^sha256:[a-f0-9]{16}$/.test(rule))
      ? { cause, policyRule: rule }
      : { cause };
  } catch {
    // results come from any tool; a throwing getter must not break its observer.
    return undefined;
  }
}

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("readToolFailure", () => {
    it("reads back what failedToolResult states", () => {
      for (const failure of [
        { cause: "invalid_arguments" },
        { cause: "policy_rejected", policyRule: "git-add-all" },
        { cause: "policy_rejected", policyRule: "sha256:0123456789abcdef" },
      ] as const)
        expect(readToolFailure(failedToolResult("no", failure))).toEqual(
          failure,
        );
    });

    it("ignores results without a valid cause", () => {
      for (const result of [
        undefined,
        null,
        "text",
        {},
        { details: null },
        { details: { failure: "timeout" } },
        { details: { failure: { cause: "made_up" } } },
        { details: { failure: { cause: ["timeout"] } } },
        { details: { failure: { cause: "timeout".repeat(10_000) } } },
        {
          get details() {
            throw new Error("hostile");
          },
        },
      ])
        expect(readToolFailure(result)).toBeUndefined();
    });

    it("keeps the cause and drops a malformed or misplaced policyRule", () => {
      for (const policyRule of [
        "Has Spaces",
        "x".repeat(49),
        "sha256:short",
        "trailing-newline\n",
        42,
      ])
        expect(
          readToolFailure({
            details: { failure: { cause: "policy_rejected", policyRule } },
          }),
        ).toEqual({ cause: "policy_rejected" });
      expect(
        readToolFailure({
          details: { failure: { cause: "timeout", policyRule: "rm" } },
        }),
      ).toEqual({ cause: "timeout" });
    });
  });
}
