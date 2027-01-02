import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  createReadToolDefinition,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  detectSupportedImageMimeTypeFromFile,
  formatSize,
  type ExtensionAPI,
  type ReadToolDetails,
  type ReadToolInput,
  type Theme,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { withPromptPatch } from "@bds_pi/prompt-patch";
import {
  Type,
  type Static,
  type TObject,
  type TOptional,
  type TString,
  type TUnsafe,
} from "typebox";
import {
  clearConfigCache,
  getEnabledExtensionConfig,
  setGlobalSettingsPath,
  type ExtensionConfigSchema,
} from "@bds_pi/config";
import { isSecretFile, listDirectory, resolveWithVariants } from "@bds_pi/fs";
import type { ToolFailure } from "@bds_pi/tool-failure";
import * as toolPolicy from "@bds_pi/tool-policy";

export {
  expandPath,
  resolveToAbsolute,
  resolveWithVariants,
  isSecretFile,
  listDirectory,
} from "@bds_pi/fs";

export type ReadOptions = {
  maxDirEntries: number;
};

export const DEFAULT_READ_OPTIONS: ReadOptions = { maxDirEntries: 1000 };

type ReadConfig = ReadOptions & Record<string, unknown>;

type ReadExtensionDeps = {
  getEnabledExtensionConfig: typeof getEnabledExtensionConfig;
  withPromptPatch: typeof withPromptPatch;
};

const DEFAULT_DEPS: ReadExtensionDeps = {
  getEnabledExtensionConfig,
  withPromptPatch,
};

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isReadConfig(value: Record<string, unknown>): value is ReadConfig {
  return isPositiveInteger(value.maxDirEntries);
}

const READ_CONFIG_SCHEMA: ExtensionConfigSchema<ReadConfig> = {
  validate: isReadConfig,
};

const CONFIG_DEFAULTS: ReadConfig = {
  maxDirEntries: DEFAULT_READ_OPTIONS.maxDirEntries,
};

const nativeRead = createReadToolDefinition(process.cwd());
const readDescription =
  `Read text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. Other binary files return a note instead of bytes. ` +
  `Text is returned without line numbers, bounded to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). ` +
  "Use read_range [start, end] for a 1-indexed inclusive line range. Continue with later ranges to read further.";
// isolated declarations need a portable type rather than the SDK's nested typebox path.
const readParameters: TObject<{
  path: TString;
  read_range: TOptional<TUnsafe<[number, number]>>;
}> = Type.Object({
  path: nativeRead.parameters.properties.path,
  read_range: Type.Optional(
    // Type.Tuple emits draft-7 items; providers require the 2020-12 form.
    Type.Unsafe<[number, number]>({
      type: "array",
      prefixItems: [Type.Integer({ minimum: 1 }), Type.Integer({ minimum: 1 })],
      minItems: 2,
      maxItems: 2,
      description: "inclusive 1-indexed start and end lines.",
    }),
  ),
});

export type ReadParams = Static<typeof readParameters>;

/** Keep execution and both native renderers on the same inclusive-range adapter. */
function toNativeReadArgs(args: Partial<ReadParams>): ReadToolInput {
  const [offset, end] = args.read_range ?? [];
  return {
    path: args.path ?? "",
    ...(offset === undefined ? {} : { offset }),
    ...(offset === undefined || end === undefined
      ? {}
      : { limit: end - offset + 1 }),
  };
}

const BINARY_SNIFF_BYTES = 8000;

/** Signatures for naming a binary file; detection itself does not depend on this list. */
const BINARY_KINDS: Array<[kind: string, test: (bytes: Buffer) => boolean]> = [
  ["pdf", (b) => b.subarray(0, 5).toString("latin1") === "%PDF-"],
  ["mp4/mov/heic", (b) => b.subarray(4, 8).toString("latin1") === "ftyp"],
  ["mp3", (b) => b.subarray(0, 3).toString("latin1") === "ID3"],
  ["ogg", (b) => b.subarray(0, 4).toString("latin1") === "OggS"],
  ["flac", (b) => b.subarray(0, 4).toString("latin1") === "fLaC"],
  ["wav/avi", (b) => b.subarray(0, 4).toString("latin1") === "RIFF"],
  [
    "mkv/webm",
    (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
  ],
  ["zip", (b) => b.subarray(0, 4).toString("latin1") === "PK\x03\x04"],
  ["gzip", (b) => b[0] === 0x1f && b[1] === 0x8b],
  ["sqlite", (b) => b.subarray(0, 15).toString("latin1") === "SQLite format 3"],
  ["elf", (b) => b.subarray(0, 4).toString("latin1") === "\x7fELF"],
];

/**
 * Name a file the SDK would decode as text but that is binary: a known
 * signature, or a NUL byte in the first 8000 bytes (git's heuristic). UTF-16
 * text has NULs too, so a UTF-16 byte order mark keeps the native read.
 */
export function sniffBinary(bytes: Buffer): string | undefined {
  const kind = BINARY_KINDS.find(([, test]) => test(bytes))?.[0];
  if (kind) return kind;
  const bom = bytes.subarray(0, 2);
  if (
    bom.equals(Buffer.from([0xff, 0xfe])) ||
    bom.equals(Buffer.from([0xfe, 0xff]))
  )
    return undefined;
  return bytes.includes(0) ? "binary" : undefined;
}

async function binaryNote(file: string): Promise<string | undefined> {
  if (await detectSupportedImageMimeTypeFromFile(file)) return undefined;
  const handle = await fs.promises.open(file, "r");
  try {
    const buffer = Buffer.alloc(BINARY_SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, BINARY_SNIFF_BYTES, 0);
    const kind = sniffBinary(buffer.subarray(0, bytesRead));
    if (!kind) return undefined;
    const size = formatSize((await handle.stat()).size);
    return `${path.basename(file)} is a ${kind} file (${size}); read shows only text and images. convert it with bash into text or images you can read.`;
  } finally {
    await handle.close();
  }
}

type ReadDetails = ReadToolDetails & { failure?: ToolFailure };

function errorResult(message: string, failure?: ToolFailure) {
  return {
    content: [{ type: "text" as const, text: message }],
    details: failure ? { failure } : undefined,
    structuredContent: message,
    isError: true,
  };
}

export function createReadTool(
  options: ReadOptions = DEFAULT_READ_OPTIONS,
): ToolDefinition<typeof readParameters, ReadDetails | undefined> {
  const tool: ToolDefinition<typeof readParameters, ReadDetails | undefined> = {
    ...nativeRead,
    description:
      `${readDescription}\n\n` +
      "if path is a directory, its entries are listed. when a native continuation notice gives an offset, use it as read_range's start. " +
      "paths accept absolute or workspace-relative spelling and ~ for the home directory. " +
      "secret files and paths rejected by tool policy cannot be read.",
    parameters: readParameters,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      if (signal?.aborted) throw new Error("Operation aborted");
      if (params.read_range && params.read_range[1] < params.read_range[0]) {
        return errorResult(
          "read_range end must be greater than or equal to start.",
          { cause: "invalid_arguments" },
        );
      }

      const candidate = resolveWithVariants(params.path, ctx.cwd);
      let target = candidate;
      try {
        target = fs.realpathSync(candidate);
      } catch {
        // Keep the expanded candidate so missing paths retain the SDK error.
      }

      const policy = toolPolicy.loadToolPolicy();
      // neither an alias nor its canonical target may bypass a path restriction.
      for (const policyPath of new Set([candidate, target])) {
        const verdict = toolPolicy.evaluateToolPolicy(
          "read",
          { path: policyPath, sessionCwd: ctx.cwd },
          policy,
        );
        if (verdict.action === "reject") {
          return errorResult(
            verdict.message
              ? `path rejected: ${verdict.message}`
              : "path rejected by tool policy.",
            { cause: "policy_rejected", policyRule: verdict.policyRule },
          );
        }
      }

      if (isSecretFile(target) || isSecretFile(candidate)) {
        return errorResult(
          `refused to read ${path.basename(target)}: file may contain secrets. ask the user to share relevant values.`,
        );
      }

      try {
        if (fs.statSync(target).isDirectory()) {
          if (signal?.aborted) throw new Error("Operation aborted");
          const text = listDirectory(target, options.maxDirEntries);
          return {
            content: [{ type: "text" as const, text }],
            details: undefined,
            structuredContent: text,
          };
        }
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.startsWith("cannot list directory:")
        ) {
          return errorResult(error.message);
        }
        // Missing and unreadable paths are reported by the native read operation.
      }

      let note: string | undefined;
      try {
        note = await binaryNote(target);
      } catch {
        // Missing and unreadable paths are reported by the native read operation.
      }
      if (note) return errorResult(note);

      const nativeParams = toNativeReadArgs({ ...params, path: target });
      return nativeRead.execute(
        toolCallId,
        nativeParams,
        signal,
        onUpdate,
        ctx,
      );
    },
    renderCall(args, theme, context) {
      return nativeRead.renderCall!(toNativeReadArgs(args), theme, {
        ...context,
        args: toNativeReadArgs(context.args),
      });
    },
    renderResult(result, options, theme, context) {
      return nativeRead.renderResult!(result, options, theme, {
        ...context,
        args: toNativeReadArgs(context.args),
      });
    },
  };

  return tool;
}

/**
 * Keep config gating at startup registration: sibling extensions import this
 * module while loading, even when read itself is disabled.
 */
function createReadExtension(
  deps: ReadExtensionDeps = DEFAULT_DEPS,
): (pi: ExtensionAPI) => void {
  return function readExtension(pi: ExtensionAPI): void {
    const { enabled, config } = deps.getEnabledExtensionConfig(
      "@bds_pi/read",
      CONFIG_DEFAULTS,
      { schema: READ_CONFIG_SCHEMA },
    );
    if (!enabled) return;
    pi.registerTool(deps.withPromptPatch(createReadTool(config)));
  };
}

const readExtension: (pi: ExtensionAPI) => void = createReadExtension();

export default readExtension;

if (import.meta.vitest) {
  const { afterEach, describe, expect, it, vi } = import.meta.vitest;
  const tmpdir = os.tmpdir();
  const directories: string[] = [];

  function makeDirectory(): string {
    const directory = fs.mkdtempSync(path.join(tmpdir, "pi-read-sdk-"));
    directories.push(directory);
    return directory;
  }

  function callContext(cwd: string) {
    return { cwd } as Parameters<
      NonNullable<ReturnType<typeof createReadTool>["execute"]>
    >[4];
  }

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
    clearConfigCache();
    setGlobalSettingsPath(
      path.join(tmpdir, `missing-read-settings-${Date.now()}.json`),
    );
  });

  describe("read SDK adapter", () => {
    it("validates an optional pair of positive line numbers with a 2020-12 tuple", async () => {
      const { validateToolArguments } = await import("@earendil-works/pi-ai");
      const tool = withPromptPatch(createReadTool());
      expect(tool.parameters.properties.read_range).toMatchObject({
        type: "array",
        prefixItems: [
          { type: "integer", minimum: 1 },
          { type: "integer", minimum: 1 },
        ],
        minItems: 2,
        maxItems: 2,
      });
      const validate = (
        args: Parameters<typeof validateToolArguments>[1]["arguments"],
      ) =>
        validateToolArguments(tool, {
          type: "toolCall",
          id: "range-schema",
          name: tool.name,
          arguments: args,
        });
      expect(validate({ path: "file" })).toEqual({ path: "file" });
      expect(validate({ path: "file", read_range: [1, 3] })).toEqual({
        path: "file",
        read_range: [1, 3],
      });
      for (const range of [[], [1], [1, 2, 3], [0, 2], [-1, 2]]) {
        expect(() => validate({ path: "file", read_range: range })).toThrow();
      }
    });

    it("reads Unicode text and inclusive ranges through the SDK", async () => {
      const cwd = makeDirectory();
      const file = path.join(cwd, "unicode.txt");
      fs.writeFileSync(file, "olá\n世界\nthird\nfourth");
      const tool = createReadTool();

      const ordinary = await tool.execute(
        "ordinary",
        { path: file },
        undefined,
        undefined,
        callContext(cwd),
      );
      const ranged = await tool.execute(
        "range",
        { path: file, read_range: [2, 3] },
        undefined,
        undefined,
        callContext(cwd),
      );

      expect(ordinary.content).toContainEqual({
        type: "text",
        text: "olá\n世界\nthird\nfourth",
      });
      expect(ranged.content[0]).toMatchObject({
        type: "text",
        text: expect.stringMatching(/^世界\nthird\n\n\[1 more lines/),
      });
    });

    it("rejects reversed ranges without reading file content", async () => {
      const cwd = makeDirectory();
      const result = await withPromptPatch(createReadTool()).execute(
        "range",
        { path: path.join(cwd, "absent.txt"), read_range: [5, 2] },
        undefined,
        undefined,
        callContext(cwd),
      );
      expect(result.isError).toBe(true);
      expect(result.details?.failure).toEqual({ cause: "invalid_arguments" });
      expect(result.structuredContent).toBe(
        "read_range end must be greater than or equal to start.",
      );
    });

    it("uses native bounds for large and long text", async () => {
      const cwd = makeDirectory();
      const file = path.join(cwd, "large.txt");
      fs.writeFileSync(
        file,
        `${"x".repeat(20_000)}\n${Array.from({ length: 3000 }, (_, index) => `line ${index + 1}`).join("\n")}`,
      );
      const result = await createReadTool().execute(
        "large",
        { path: file },
        undefined,
        undefined,
        callContext(cwd),
      );
      const text = result.content.find((part) => part.type === "text");

      expect(text?.type).toBe("text");
      if (text?.type === "text")
        expect(text.text).toMatch(/exceeds|Showing lines|limit/);
      expect(result.details?.truncation?.truncated).toBe(true);
    });

    it("keeps native empty and missing-file behavior", async () => {
      const cwd = makeDirectory();
      const empty = path.join(cwd, "empty.txt");
      fs.writeFileSync(empty, "");

      const result = await createReadTool().execute(
        "empty",
        { path: empty },
        undefined,
        undefined,
        callContext(cwd),
      );
      expect(result.content).toContainEqual({ type: "text", text: "" });
      await expect(
        createReadTool().execute(
          "missing",
          { path: path.join(cwd, "missing.txt") },
          undefined,
          undefined,
          callContext(cwd),
        ),
      ).rejects.toThrow();
    });

    it("lists directories with the configured directory cap", async () => {
      const cwd = makeDirectory();
      const directory = path.join(cwd, "entries");
      fs.mkdirSync(directory);
      for (const name of ["a", "b", "c", "d", "e"])
        fs.writeFileSync(path.join(directory, name), "");

      const result = await createReadTool({ maxDirEntries: 4 }).execute(
        "directory",
        { path: directory },
        undefined,
        undefined,
        callContext(cwd),
      );
      expect(result.content[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining("more entries"),
      });
      expect(result.structuredContent).toEqual(
        result.content[0]?.type === "text" ? result.content[0].text : undefined,
      );
    });

    it("sniffs image bytes and forwards native image content and details", async () => {
      const cwd = makeDirectory();
      const image = path.join(cwd, "misleading.txt");
      const bmp = Buffer.alloc(58);
      bmp.write("BM");
      bmp.writeUInt32LE(58, 2);
      bmp.writeUInt32LE(54, 10);
      bmp.writeUInt32LE(40, 14);
      bmp.writeInt32LE(1, 18);
      bmp.writeInt32LE(1, 22);
      bmp.writeUInt16LE(1, 26);
      bmp.writeUInt16LE(24, 28);
      bmp.writeUInt32LE(4, 34);
      fs.writeFileSync(image, bmp);

      const result = await createReadTool().execute(
        "image",
        { path: image },
        undefined,
        undefined,
        callContext(cwd),
      );
      expect(
        result.content.some(
          (part) => part.type === "image" && part.mimeType === "image/png",
        ),
      ).toBe(true);
      expect(result.details).toBeUndefined();
      fs.unlinkSync(image);
    });

    it("refuses binary files with a conversion note and keeps text that only looks odd", async () => {
      const cwd = makeDirectory();
      const write = (name: string, bytes: Buffer | string) => {
        const file = path.join(cwd, name);
        fs.writeFileSync(file, bytes);
        return file;
      };
      const read = (file: string) =>
        createReadTool().execute(
          "binary",
          { path: file },
          undefined,
          undefined,
          callContext(cwd),
        );
      const mp4 = Buffer.concat([
        Buffer.from([0, 0, 0, 0x20]),
        Buffer.from("ftypisom\0\0\x02\0mdat", "latin1"),
      ]);

      for (const [file, kind] of [
        [write("doc.pdf", "%PDF-1.3\n%\xc4\xe5 stream"), "pdf"],
        [write("clip.mp4", mp4), "mp4/mov/heic"],
        [write("song.mp3", Buffer.from("ID3\x04\0\0\0\0", "latin1")), "mp3"],
        [write("blob.bin", Buffer.from([1, 2, 0, 3])), "binary"],
      ] as const) {
        const result = await read(file);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toContain(`is a ${kind} file`);
        expect(result.structuredContent).toContain("convert it with bash");
      }

      const utf16 = write(
        "utf16.txt",
        Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from("hi", "utf16le"),
        ]),
      );
      expect((await read(utf16)).isError).toBeUndefined();
      const latin = write("latin.txt", Buffer.from("caf\xe9\n", "latin1"));
      expect((await read(latin)).isError).toBeUndefined();
    });

    it("checks policy and secret refusal against resolved targets", async () => {
      const cwd = makeDirectory();
      const secret = path.join(cwd, ".env");
      const alias = path.join(cwd, "safe-name.txt");
      fs.writeFileSync(secret, "secret");
      fs.symlinkSync(secret, alias);
      const loadRules = vi.spyOn(toolPolicy, "loadToolPolicy").mockReturnValue([
        {
          tool: "read",
          matches: { path: fs.realpathSync(secret) },
          action: "reject",
          message: "blocked",
        },
      ]);

      const result = await createReadTool().execute(
        "policy",
        { path: alias },
        undefined,
        undefined,
        callContext(cwd),
      );
      expect(result.isError).toBe(true);
      expect(result.content).toContainEqual({
        type: "text",
        text: "path rejected: blocked",
      });

      loadRules.mockReturnValue([{ tool: "read", action: "allow" }]);
      loadRules.mockReturnValue([
        {
          tool: "read",
          matches: { path: alias },
          action: "reject",
          message: "alias blocked",
        },
      ]);
      const aliasResult = await createReadTool().execute(
        "alias",
        { path: alias },
        undefined,
        undefined,
        callContext(cwd),
      );
      expect(aliasResult.structuredContent).toBe(
        "path rejected: alias blocked",
      );

      loadRules.mockReturnValue([{ tool: "read", action: "allow" }]);
      const secretResult = await createReadTool().execute(
        "secret",
        { path: alias },
        undefined,
        undefined,
        callContext(cwd),
      );
      expect(secretResult.isError).toBe(true);
      expect(secretResult.content[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining("may contain secrets"),
      });
    });

    it("propagates SDK cancellation", async () => {
      const cwd = makeDirectory();
      const file = path.join(cwd, "text.txt");
      fs.writeFileSync(file, "content");
      const controller = new AbortController();
      controller.abort();

      await expect(
        createReadTool().execute(
          "cancelled",
          { path: file },
          controller.signal,
          undefined,
          callContext(cwd),
        ),
      ).rejects.toThrow("Operation aborted");
    });

    it("adapts inclusive ranges for native call rendering and reuses native components", () => {
      const tool = createReadTool();
      const theme = {
        fg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      } as Theme;
      const state = {};
      const args = {
        path: "fixture.txt",
        read_range: [3, 5] as [number, number],
      };
      const context = {
        args,
        cwd: process.cwd(),
        expanded: false,
        state,
        showImages: false,
        isError: false,
      } as Parameters<NonNullable<typeof tool.renderCall>>[2];
      const call = tool.renderCall!(args, theme, context);
      const native = nativeRead.renderCall!(
        { path: "fixture.txt", offset: 3, limit: 3 },
        theme,
        { ...context, args: { path: "fixture.txt", offset: 3, limit: 3 } },
      );
      expect(call.render(80)).toEqual(native.render(80));
      const next = tool.renderCall!({ path: "other.txt" }, theme, {
        ...context,
        lastComponent: call,
      });
      expect(next).toBe(call);
      expect(next.render(80).join("\n")).toContain("other.txt");
      const result = {
        content: [{ type: "text" as const, text: "native output" }],
        details: undefined,
      };
      const output = tool.renderResult!(
        result,
        { expanded: false, isPartial: true },
        theme,
        context,
      );
      expect(output.render(80).join("\n").trim()).toBe("");
      const expanded = tool.renderResult!(
        result,
        { expanded: true, isPartial: false },
        theme,
        { ...context, lastComponent: output },
      );
      expect(expanded).toBe(output);
      expect(expanded.render(80).join("\n")).toContain("native output");
      expect(context.state).toBe(state);
      expect(args.read_range).toEqual([3, 5]);
    });

    it("renders normal and error output through the Pi read renderer", async () => {
      const cwd = makeDirectory();
      const file = path.join(cwd, "display.txt");
      fs.writeFileSync(file, "visible output");
      const tool = createReadTool();
      const result = await tool.execute(
        "display",
        { path: file },
        undefined,
        undefined,
        callContext(cwd),
      );
      const theme = {
        fg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      } as Theme;
      const context = {
        args: { path: file },
        cwd,
        showImages: false,
        isError: false,
        lastComponent: undefined,
      } as Parameters<NonNullable<typeof tool.renderResult>>[3];

      const normal = tool.renderResult?.(
        result,
        { expanded: true, isPartial: false },
        theme,
        context,
      );
      expect(normal?.render(80).join("\n")).toContain("visible output");

      vi.spyOn(toolPolicy, "loadToolPolicy").mockReturnValue([
        {
          tool: "read",
          matches: { path: fs.realpathSync(file) },
          action: "reject",
          message: "blocked",
        },
      ]);
      const denied = await tool.execute(
        "denied",
        { path: file },
        undefined,
        undefined,
        callContext(cwd),
      );
      const errorContext = { ...context, isError: true };
      const error = tool.renderResult?.(
        denied,
        { expanded: false, isPartial: false },
        theme,
        errorContext,
      );
      expect(error?.render(80).join("\n")).toContain("path rejected: blocked");
    });
  });

  describe("read extension registration", () => {
    it("registers the default adapter with prompt patching", () => {
      const tools: unknown[] = [];
      const pi = {
        registerTool: (tool: unknown) => tools.push(tool),
      } as unknown as ExtensionAPI;
      const patched: unknown[] = [];
      const extension = createReadExtension({
        getEnabledExtensionConfig: ((_name, defaults) => ({
          enabled: true,
          config: defaults,
        })) as typeof getEnabledExtensionConfig,
        withPromptPatch: ((tool) => {
          patched.push(tool);
          return tool;
        }) as typeof withPromptPatch,
      });

      extension(pi);

      expect(tools).toHaveLength(1);
      expect((tools[0] as ToolDefinition).name).toBe("read");
      expect(patched).toHaveLength(1);
    });
  });
}
