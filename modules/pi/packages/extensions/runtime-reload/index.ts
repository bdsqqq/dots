import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * slash commands for hosts that drive pi over rpc (t3 code).
 *
 * pi's built-in `/reload` and `/quit` exist only in the tui; in rpc mode an
 * unregistered `/reload` is sent to the model as plain text. commands are
 * registered only in rpc mode: the tui keeps its built-ins without a startup
 * conflict warning, and print/json modes cannot shut down on request.
 *
 * - `/reload` reloads extensions, skills, prompts, settings, and context files
 *   in the running process.
 * - `/restart` asks pi to exit so the host spawns a fresh one on the next
 *   turn. needed after `pnpm install` or sdk patch changes, which `/reload`
 *   cannot pick up because node has already loaded those modules. t3 code
 *   does not know the exit is intentional, so the `/restart` turn itself may
 *   be reported as failed; the next message starts a fresh process.
 */
export default function runtimeReloadExtension(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "rpc") return;
    registerCommands(pi);
  });
}

function registerCommands(pi: ExtensionAPI): void {
  pi.registerCommand("reload", {
    description:
      "Reload extensions, skills, prompts, settings, and context files",
    handler: async (_args, ctx) => {
      // ctx is stale once reload starts, so notify first and return after.
      ctx.ui.notify("Reloading extensions, skills, and settings", "info");
      await ctx.reload();
    },
  });

  pi.registerCommand("restart", {
    description:
      "Exit this pi process; the host starts a fresh one on the next message",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        "Exiting pi; the next message starts a fresh process",
        "info",
      );
      ctx.shutdown();
    },
  });
}

if (import.meta.vitest) {
  const { describe, expect, it } = import.meta.vitest;

  function startIn(mode: string) {
    const commands: string[] = [];
    let onStart: ((event: unknown, ctx: unknown) => void) | undefined;
    const pi = {
      on: (event: string, handler: typeof onStart) => {
        if (event === "session_start") onStart = handler;
      },
      registerCommand: (name: string) => commands.push(name),
    } as unknown as ExtensionAPI;
    runtimeReloadExtension(pi);
    onStart!({ reason: "startup" }, { mode });
    return commands;
  }

  describe("runtime-reload", () => {
    it("leaves tui built-ins and print/json modes alone", () => {
      expect(startIn("tui")).toEqual([]);
      expect(startIn("print")).toEqual([]);
      expect(startIn("json")).toEqual([]);
    });

    it("registers /reload and /restart for rpc hosts", () => {
      expect(startIn("rpc")).toEqual(["reload", "restart"]);
    });
  });
}
