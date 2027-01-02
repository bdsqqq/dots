/**
 * model dial: one selectable model, `dial/auto`, whose thinking level picks
 * both the physical model and its effort.
 *
 * the steps follow the tokens-per-task frontier of the models in use, so a
 * higher step buys capability at the lowest token cost available for it.
 * the mapping mirrors the "models" section of the global agent guidance;
 * change both together.
 *
 * compaction is pi's: our sdk patch reads `compaction.modelOverrides` for the
 * routed model. do not trigger it here with `ctx.compact()`, which aborts the
 * run and never resumes it.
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
  // two of the three steps replay history through pi-claude-code, which pi loads
  // from this workspace's node_modules (see "packages" in settings.json).
  describe("the claude-code package the dial routes to", () => {
    const user = (content: string) =>
      ({ role: "user", content, timestamp: 0 }) as const;
    const interrupted = (stopReason: "toolUse" | "aborted") => ({
      role: "assistant",
      stopReason,
      content: [
        { type: "toolCall", id: "call-1", name: "read", arguments: {} },
      ],
    });
    const replay = async (stopReason: "toolUse" | "aborted") => {
      const path = "@earendil-works/pi-claude-code/src/transcript.ts";
      const { prepareMessages, prepareFrames } = await import(path);
      const messages = [user("go"), interrupted(stopReason), user("continue")];
      const blocks = prepareFrames(
        prepareMessages(messages, model("claude-code", "claude-opus-5-6")),
      ).flatMap((frame: { message: { content: unknown } }) =>
        Array.isArray(frame.message.content) ? frame.message.content : [],
      ) as { type: string; tool_use_id?: string; id?: string }[];
      return {
        calls: blocks.filter((b) => b.type === "tool_use").map((b) => b.id),
        results: blocks
          .filter((b) => b.type === "tool_result")
          .map((b) => b.tool_use_id),
      };
    };

    // claude rejects a tool_use with no tool_result (status 400), which is how a
    // restart left sessions unable to continue in december 2026.
    it("answers a tool call that was cut off before its result", async () => {
      const { calls, results } = await replay("toolUse");
      expect(calls).toHaveLength(1);
      expect(results).toEqual(calls);
    });

    it("drops the tool call of an aborted turn", async () => {
      expect(await replay("aborted")).toEqual({ calls: [], results: [] });
    });
  });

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

    it("compacts a large-window step above 400k and finishes the task", async () => {
      const { readFile } = await import("node:fs/promises");
      const { tmpdir } = await import("node:os");
      const sdk = await import("@earendil-works/pi-coding-agent");
      const ai = await import("@earendil-works/pi-ai");
      const { Type } = await import("typebox");
      const { compaction } = JSON.parse(
        await readFile(
          new URL("../../../settings.json", import.meta.url),
          "utf8",
        ),
      );
      const faux = ai.fauxProvider({
        provider: "claude-code",
        models: [{ id: "claude-opus-5-6", contextWindow: 1_000_000 }],
      });
      const modelRuntime = await sdk.ModelRuntime.create({
        credentials: new ai.InMemoryCredentialStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      modelRuntime.registerNativeProvider(faux.provider);
      await modelRuntime.setRuntimeApiKey("claude-code", "test");
      expect(modelRuntime.hasConfiguredAuth("claude-code")).toBe(true);
      const settingsManager = sdk.SettingsManager.inMemory({ compaction });
      const cwd = tmpdir();
      const resourceLoader = new sdk.DefaultResourceLoader({
        cwd,
        agentDir: cwd,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        extensionFactories: [
          modelDialExtension,
          (pi) =>
            pi.registerTool({
              name: "big",
              label: "big",
              description: "returns about 150k tokens",
              parameters: Type.Object({}),
              execute: async () => ({
                content: [{ type: "text", text: "word".repeat(150_000) }],
                details: undefined,
              }),
            }),
        ],
      });
      await resourceLoader.reload();
      const { session } = await sdk.createAgentSession({
        cwd,
        agentDir: cwd,
        modelRuntime,
        model: faux.getModel(),
        settingsManager,
        resourceLoader,
        sessionManager: sdk.SessionManager.inMemory(cwd),
      });
      try {
        await session.bindExtensions({ mode: "json" });
        await session.setModel(modelRuntime.getModel(PROVIDER, ID)!);
        session.setThinkingLevel("medium");
        const events: string[] = [];
        session.subscribe((event) => {
          if (event.type === "compaction_end")
            events.push(`${event.type}:${event.reason}`);
          if (event.type === "agent_end") events.push(event.type);
        });
        const call = () =>
          ai.fauxAssistantMessage([ai.fauxToolCall("big", {})], {
            stopReason: "toolUse",
          });
        faux.setResponses([
          call(),
          call(),
          call(),
          ai.fauxAssistantMessage("summary"),
          ai.fauxAssistantMessage("done"),
        ]);
        await session.prompt("read three big things, then say done");
        await session.waitForIdle();
        expect(events).toEqual(["compaction_end:threshold", "agent_end"]);
        expect(session.getLastAssistantText()).toBe("done");
      } finally {
        session.dispose();
      }
    });
  });
}
