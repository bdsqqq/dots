/**
 * model dial: one selectable model, `dial/auto`, whose thinking level picks
 * both the physical model and its effort.
 *
 * the steps follow the tokens-per-task frontier of the models in use, so a
 * higher step buys capability at the lowest token cost available for it.
 * the mapping mirrors the "models" section of the global agent guidance;
 * change both together.
 */
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
  ModelRoute,
  ModelRouteRequest,
} from "@earendil-works/pi-coding-agent";

interface Step {
  provider: string;
  id: string;
  thinkingLevel: ModelThinkingLevel;
}

type DialLevel = "low" | "medium" | "high" | "xhigh";

/** virtual level -> physical model and effort. */
export const STEPS: Record<DialLevel, Step> = {
  low: {
    provider: "openai-codex",
    id: "gpt-6.3-astra",
    thinkingLevel: "medium",
  },
  medium: {
    provider: "claude-code",
    id: "claude-opus-5-6",
    thinkingLevel: "low",
  },
  high: {
    provider: "claude-code",
    id: "claude-opus-5-6",
    thinkingLevel: "high",
  },
  xhigh: {
    provider: "claude-code",
    id: "claude-fable-5-2",
    thinkingLevel: "high",
  },
};

const LEVELS = Object.keys(STEPS) as DialLevel[];
const FALLBACK: DialLevel = "medium";

/** the step for a selected level; levels the dial does not offer use the default step. */
export function stepFor(level: ModelThinkingLevel): Step {
  return STEPS[
    (LEVELS as string[]).includes(level) ? (level as DialLevel) : FALLBACK
  ];
}

type Registry = Pick<ExtensionContext["modelRegistry"], "find">;

export function route(
  request: Pick<
    ModelRouteRequest,
    "reason" | "thinkingLevel" | "previous" | "failed"
  >,
  registry: Registry,
): ModelRoute {
  // tool follow-ups, retries and requests outside the loop stay on the model
  // that is already answering: switching mid-turn discards the prompt cache
  // and the thinking signatures of the turn.
  const sticky = request.failed ?? request.previous;
  if (request.reason !== "user" && sticky) {
    return {
      model: sticky.model,
      thinkingLevel:
        sticky.thinkingLevel ?? stepFor(request.thinkingLevel).thinkingLevel,
    };
  }

  const step = stepFor(request.thinkingLevel);
  const model: Model<Api> | undefined = registry.find(step.provider, step.id);
  if (!model) {
    throw new Error(
      `model dial: ${step.provider}/${step.id} is not in the catalog (step "${request.thinkingLevel}")`,
    );
  }
  return { model, thinkingLevel: step.thinkingLevel };
}

const PROVIDER = "dial";
const ID = "auto";

/**
 * compact above this many tokens on the large-window steps.
 *
 * pi resolves `compaction.modelOverrides` by the selected model, which here is
 * the dial, while the window comes from the routed model. one reserve cannot
 * fit both a 272k and a 1M window, so the dial triggers compaction itself and
 * leaves smaller windows to pi's default threshold.
 */
export const COMPACT_ABOVE_TOKENS = 400_000;

export function wantsCompaction(
  selected: { provider: string; id: string } | undefined,
  usage: { tokens: number | null; contextWindow: number } | undefined,
): boolean {
  if (selected?.provider !== PROVIDER || selected.id !== ID) return false;
  if (!usage || usage.tokens === null) return false;
  return (
    usage.contextWindow > COMPACT_ABOVE_TOKENS &&
    usage.tokens > COMPACT_ABOVE_TOKENS
  );
}

export default function modelDialExtension(pi: ExtensionAPI): void {
  pi.registerVirtualModel({
    provider: PROVIDER,
    id: ID,
    name: "Dial",
    thinkingLevels: LEVELS,
    // shown before the first response only; the smallest window among the steps.
    contextWindow: 272_000,
    maxTokens: 128_000,
    route: (request, ctx) => route(request, ctx.modelRegistry),
  });

  let compacting = false;
  pi.on("turn_end", (_event, ctx) => {
    if (compacting || !wantsCompaction(ctx.model, ctx.getContextUsage()))
      return;
    compacting = true;
    const done = () => {
      compacting = false;
    };
    ctx.compact({ onComplete: done, onError: done });
  });
}

if (import.meta.vitest) {
  const { describe, expect, it } = import.meta.vitest;

  const model = (provider: string, id: string) =>
    ({ provider, id }) as Model<Api>;
  const catalog = [
    model("openai-codex", "gpt-6.3-astra"),
    model("claude-code", "claude-opus-5-6"),
    model("claude-code", "claude-fable-5-2"),
  ];
  const registry = (models = catalog): Registry => ({
    find: ((provider: string, id: string) =>
      models.find(
        (m) => m.provider === provider && m.id === id,
      )) as Registry["find"],
  });
  const picked = (r: ModelRoute) =>
    `${r.model.provider}/${r.model.id}:${r.thinkingLevel}`;

  describe("model dial", () => {
    it("maps each level of a new user turn to its model and effort", () => {
      const at = (thinkingLevel: ModelThinkingLevel) =>
        picked(route({ reason: "user", thinkingLevel }, registry()));
      expect(at("low")).toBe("openai-codex/gpt-6.3-astra:medium");
      expect(at("medium")).toBe("claude-code/claude-opus-5-6:low");
      expect(at("high")).toBe("claude-code/claude-opus-5-6:high");
      expect(at("xhigh")).toBe("claude-code/claude-fable-5-2:high");
    });

    it("uses the default step for a level the dial does not offer", () => {
      expect(
        picked(route({ reason: "user", thinkingLevel: "off" }, registry())),
      ).toBe("claude-code/claude-opus-5-6:low");
    });

    it("keeps tool follow-ups on the model that started the turn", () => {
      const previous = { model: catalog[0]!, thinkingLevel: "medium" as const };
      const r = route(
        { reason: "continuation", thinkingLevel: "xhigh", previous },
        registry(),
      );
      expect(picked(r)).toBe("openai-codex/gpt-6.3-astra:medium");
    });

    it("switches on the next user turn after the level changed", () => {
      const previous = { model: catalog[0]!, thinkingLevel: "medium" as const };
      const r = route(
        { reason: "user", thinkingLevel: "high", previous },
        registry(),
      );
      expect(picked(r)).toBe("claude-code/claude-opus-5-6:high");
    });

    it("retries on the model that failed", () => {
      const failed = {
        model: catalog[2]!,
        thinkingLevel: "high" as const,
        message: {} as never,
      };
      const r = route(
        { reason: "retry", thinkingLevel: "low", failed },
        registry(),
      );
      expect(picked(r)).toBe("claude-code/claude-fable-5-2:high");
    });

    it("names the missing model when a step is not in the catalog", () => {
      expect(() =>
        route(
          { reason: "user", thinkingLevel: "xhigh" },
          registry(catalog.slice(0, 2)),
        ),
      ).toThrow(/claude-code\/claude-fable-5-2 is not in the catalog/);
    });
    it("asks for compaction only on the dial, above 400k, on a large window", () => {
      const dial = { provider: "dial", id: "auto" };
      const big = (tokens: number | null) => ({
        tokens,
        contextWindow: 1_000_000,
      });
      expect(wantsCompaction(dial, big(400_001))).toBe(true);
      expect(wantsCompaction(dial, big(400_000))).toBe(false);
      expect(wantsCompaction(dial, big(null))).toBe(false);
      expect(
        wantsCompaction(dial, { tokens: 260_000, contextWindow: 272_000 }),
      ).toBe(false);
      expect(
        wantsCompaction(
          { provider: "claude-code", id: "claude-opus-5-6" },
          big(900_000),
        ),
      ).toBe(false);
      expect(wantsCompaction(undefined, big(900_000))).toBe(false);
    });

    it("starts one compaction at a time when a turn ends above the threshold", () => {
      const handlers = new Map<
        string,
        (event: unknown, ctx: unknown) => void
      >();
      const pi = {
        registerVirtualModel: () => {},
        on: (event: string, handler: (event: unknown, ctx: unknown) => void) =>
          handlers.set(event, handler),
      } as unknown as ExtensionAPI;
      modelDialExtension(pi);
      const started: Array<{ onComplete: () => void }> = [];
      let tokens = 450_000;
      const ctx = {
        model: { provider: "dial", id: "auto" },
        getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
        compact: (options: { onComplete: () => void }) => started.push(options),
      };
      handlers.get("turn_end")!({}, ctx);
      handlers.get("turn_end")!({}, ctx);
      expect(started).toHaveLength(1);
      started[0]!.onComplete();
      tokens = 90_000;
      handlers.get("turn_end")!({}, ctx);
      expect(started).toHaveLength(1);
      tokens = 410_000;
      handlers.get("turn_end")!({}, ctx);
      expect(started).toHaveLength(2);
    });
  });
}
