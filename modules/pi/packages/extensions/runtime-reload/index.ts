import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * slash commands for hosts that drive pi over rpc (t3 code).
 *
 * pi's built-in `/reload` and `/quit` exist only in the tui; in rpc mode an
 * unregistered `/reload` is sent to the model as plain text. commands are
 * registered only outside the tui, so the tui keeps its built-ins without a
 * startup conflict warning.
 *
 * - `/reload` reloads extensions, skills, prompts, settings, and context files
 *   in the running process.
 * - `/restart` exits the process so the host spawns a fresh one on the next
 *   turn. needed after `pnpm install` or sdk patch changes, which `/reload`
 *   cannot pick up because node has already loaded those modules.
 */
export default function runtimeReloadExtension(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode === "tui") return;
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
        "Restarting pi; the next message starts a fresh process",
        "info",
      );
      ctx.shutdown();
    },
  });
}

if (import.meta.vitest) {
  const { describe, expect, it } = import.meta.vitest;

  function harness() {
    const commands = new Map<
      string,
      { handler: (args: string, ctx: unknown) => Promise<void> }
    >();
    const pi = {
      registerCommand: (name: string, command: never) =>
        commands.set(name, command),
    } as unknown as ExtensionAPI;
    registerCommands(pi);

    const calls: string[] = [];
    const ctx = {
      reload: async () => {
        calls.push("reload");
      },
      shutdown: () => {
        calls.push("shutdown");
      },
      ui: { notify: (message: string) => calls.push(`notify:${message}`) },
    };
    return { commands, calls, ctx };
  }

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
    it("leaves the tui built-ins alone", () => {
      expect(startIn("tui")).toEqual([]);
    });

    it("registers /reload and /restart for rpc hosts", () => {
      expect(startIn("rpc")).toEqual(["reload", "restart"]);
    });

    it("reloads in place on /reload without exiting", async () => {
      const h = harness();
      await h.commands.get("reload")!.handler("", h.ctx);
      expect(h.calls.at(-1)).toBe("reload");
      expect(h.calls).not.toContain("shutdown");
    });

    it("exits the process on /restart", async () => {
      const h = harness();
      await h.commands.get("restart")!.handler("", h.ctx);
      expect(h.calls.at(-1)).toBe("shutdown");
      expect(h.calls).not.toContain("reload");
    });
  });
}
