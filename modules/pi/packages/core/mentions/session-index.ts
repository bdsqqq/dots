import * as fs from "node:fs";
import * as path from "node:path";
import { walkDirSync } from "@bds_pi/fs";
import { resolveNativeSessionSelection } from "@bds_pi/sessions";
import { createCache, getOrSet } from "./cache";

/**
 * shared session parsing for mentions.
 *
 * keep this small and boring: parse once, derive branch/session summaries,
 * let callers layer their own filtering or rendering.
 */

export interface SessionHeader {
  type: "session";
  version: number;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

export interface SessionEntry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  [key: string]: unknown;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | {
      type: "toolCall";
      id: string;
      name: string;
      arguments?: Record<string, unknown>;
    }
  | { type: string; [key: string]: unknown };

export interface MessageEntry extends SessionEntry {
  type: "message";
  message: {
    role: string;
    content: ContentPart[];
    [key: string]: unknown;
  };
}

export interface ParsedSessionFile {
  filePath: string;
  header: SessionHeader | null;
  entries: SessionEntry[];
  sessionName: string;
}

export interface BranchResult {
  sessionId: string;
  sessionName: string;
  leafId: string;
  workspace: string;
  filePath: string;
  timestampStart: string;
  timestampEnd: string;
  filesTouched: string[];
  models: string[];
  messageCount: number;
  firstUserMessage: string;
  searchableText: string;
  parentSessionPath?: string;
}

export interface MentionableSession {
  sessionId: string;
  sessionName: string;
  workspace: string;
  filePath: string;
  startedAt: string;
  updatedAt: string;
  firstUserMessage: string;
  searchableText: string;
  branchCount: number;
  parentSessionPath?: string;
}

export interface MentionableSessionQuery {
  text?: string;
  workspace?: string;
  limit?: number;
}

/**
 * where pi stores sessions: PI_CODING_AGENT_SESSION_DIR, then the `sessionDir`
 * setting, then the grouped default. resolved per call so a setting change is
 * seen without a stale module-level constant. a flat store holds session files
 * directly; the grouped default nests them one folder per workspace.
 */
function defaultMentionSessions(): { dir: string; flat: boolean } | null {
  try {
    const selection = resolveNativeSessionSelection();
    return { dir: selection.root, flat: selection.kind === "flat" };
  } catch {
    // unreadable or malformed settings: autocomplete degrades to no results
    return null;
  }
}

const sessionMentionCache = createCache<string, MentionableSession[]>();

/** tool argument keys that usually contain file paths */
const PATH_KEYS = ["path", "filePath", "file_path"];

export function isTextContent(
  part: ContentPart,
): part is { type: "text"; text: string } {
  return part.type === "text" && typeof part.text === "string";
}

export function extractFilePaths(
  args: Record<string, unknown> | undefined,
): string[] {
  if (!args) return [];
  const paths: string[] = [];

  for (const key of PATH_KEYS) {
    const value = args[key];
    if (typeof value === "string") paths.push(value);
  }

  return paths;
}

/** extract file paths from free text — @-mentions and absolute paths */
export function extractFilePathsFromText(text: string): string[] {
  const paths: string[] = [];

  for (const match of text.matchAll(/@([\w./-]+\/[\w./-]+)/g)) {
    if (match[1]) paths.push(match[1]);
  }

  for (const match of text.matchAll(/(?:^|\s)(\/[\w./-]+)/gm)) {
    if (match[1]) paths.push(match[1]);
  }

  return paths;
}

export function listSessionFiles(sessionsDir: string, flat = false): string[] {
  if (flat)
    return fs
      .readdirSync(sessionsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
      .map((entry) => path.join(sessionsDir, entry.name));
  return walkDirSync(sessionsDir, {
    filter: (entry) => entry.isFile() && entry.name.endsWith(".jsonl"),
  });
}

export function parseSessionFile(filePath: string): ParsedSessionFile {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch {
    return { filePath, header: null, entries: [], sessionName: "" };
  }

  const lines = raw.split("\n").filter((line) => line.trim());
  let header: SessionHeader | null = null;
  const entries: SessionEntry[] = [];
  let sessionName = "";

  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.type === "session") {
        header = entry as SessionHeader;
      } else if (
        entry.type === "session_info" &&
        typeof entry.name === "string"
      ) {
        sessionName = entry.name;
      }

      if (typeof entry.id === "string") entries.push(entry as SessionEntry);
    } catch {
      /* skip malformed lines */
    }
  }

  return { filePath, header, entries, sessionName };
}

export function extractFirstUserMessage(entries: SessionEntry[]): string {
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const msg = (entry as MessageEntry).message;
    if (msg?.role !== "user") continue;

    for (const part of msg.content || []) {
      if (isTextContent(part) && part.text) return part.text.slice(0, 200);
    }
  }

  return "";
}

export function enumerateBranches(
  header: SessionHeader,
  entries: SessionEntry[],
  sessionName: string,
  filePath: string,
): BranchResult[] {
  const parentSessionPath = header.parentSession;
  const children = new Map<string | null, SessionEntry[]>();

  for (const entry of entries) {
    const parent = entry.parentId ?? null;
    const bucket = children.get(parent);
    if (bucket) bucket.push(entry);
    else children.set(parent, [entry]);
  }

  const hasChildren = new Set<string>();
  for (const entry of entries) {
    if (entry.parentId) hasChildren.add(entry.parentId);
  }

  const leaves = entries.filter((entry) => !hasChildren.has(entry.id));
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);

  const branches: BranchResult[] = [];

  for (const leaf of leaves) {
    if (
      leaf.type === "session" ||
      leaf.type === "model_change" ||
      leaf.type === "thinking_level_change"
    ) {
      let hasMessages = false;
      let current: SessionEntry | undefined = leaf;
      while (current) {
        if (current.type === "message") {
          hasMessages = true;
          break;
        }
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
      if (!hasMessages) continue;
    }

    const chain: SessionEntry[] = [];
    let current: SessionEntry | undefined = leaf;
    while (current) {
      chain.unshift(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }

    const files = new Set<string>();
    const models = new Set<string>();
    const textChunks: string[] = [];
    let messageCount = 0;
    let firstUserMessage = "";

    for (const entry of chain) {
      if (entry.type === "model_change" && typeof entry.modelId === "string") {
        models.add(entry.modelId);
      }

      if (entry.type !== "message") continue;
      const msg = (entry as MessageEntry).message;
      if (!msg) continue;
      messageCount++;

      if (msg.role === "user") {
        for (const part of msg.content || []) {
          if (!isTextContent(part) || !part.text) continue;
          if (!firstUserMessage) firstUserMessage = part.text.slice(0, 200);
          textChunks.push(part.text);
          for (const filePath of extractFilePathsFromText(part.text)) {
            files.add(filePath);
          }
        }
      }

      if (msg.role === "assistant") {
        for (const part of msg.content || []) {
          if (isTextContent(part) && part.text) {
            textChunks.push(part.text);
          }
          if (part.type === "toolCall" && part.arguments) {
            for (const filePath of extractFilePaths(
              part.arguments as Record<string, unknown>,
            )) {
              files.add(filePath);
            }
          }
        }
      }
    }

    const timestamps = chain
      .map((entry) => entry.timestamp)
      .filter(Boolean)
      .sort();

    branches.push({
      sessionId: header.id,
      sessionName,
      leafId: leaf.id,
      workspace: header.cwd,
      filePath,
      timestampStart: timestamps[0] || header.timestamp,
      timestampEnd: timestamps[timestamps.length - 1] || header.timestamp,
      filesTouched: [...files],
      models: [...models],
      messageCount,
      firstUserMessage,
      searchableText: textChunks.join("\n"),
      parentSessionPath,
    });
  }

  return branches;
}

function matchesMentionableText(
  session: MentionableSession,
  query: string,
): boolean {
  const lower = query.toLowerCase();
  return (
    session.sessionId.toLowerCase().includes(lower) ||
    session.sessionName.toLowerCase().includes(lower) ||
    session.firstUserMessage.toLowerCase().includes(lower) ||
    session.searchableText.toLowerCase().includes(lower)
  );
}

export function summarizeMentionableSession(
  parsed: ParsedSessionFile,
): MentionableSession | null {
  if (!parsed.header) return null;

  const branches = enumerateBranches(
    parsed.header,
    parsed.entries,
    parsed.sessionName,
    parsed.filePath,
  );

  if (branches.length === 0) return null;

  const firstWithUserMessage =
    branches.find((branch) => branch.firstUserMessage) ?? branches[0];
  if (!firstWithUserMessage) return null;

  const searchableText = branches
    .map((branch) => branch.searchableText)
    .filter(Boolean)
    .join("\n");

  const startedAt =
    branches
      .map((branch) => branch.timestampStart)
      .filter(Boolean)
      .sort()[0] || parsed.header.timestamp;

  const updatedAt =
    branches
      .map((branch) => branch.timestampEnd)
      .filter(Boolean)
      .sort()
      .at(-1) || parsed.header.timestamp;

  const firstUserMessage = firstWithUserMessage.firstUserMessage;

  return {
    sessionId: parsed.header.id,
    sessionName: parsed.sessionName,
    workspace: parsed.header.cwd,
    filePath: parsed.filePath,
    startedAt,
    updatedAt,
    firstUserMessage,
    searchableText,
    branchCount: branches.length,
    parentSessionPath: parsed.header.parentSession,
  };
}

export function clearSessionMentionCache(): void {
  sessionMentionCache.clear();
}

export function getSessionMentionsIndex(
  sessionsDir?: string,
): MentionableSession[] {
  const selected = sessionsDir
    ? { dir: sessionsDir, flat: false }
    : defaultMentionSessions();
  if (!selected || !fs.existsSync(selected.dir)) return [];
  const { dir, flat } = selected;
  return getOrSet(sessionMentionCache, `${flat ? "flat" : "tree"}:${dir}`, () =>
    listMentionableSessions(dir, {}, flat),
  );
}

export function listMentionableSessions(
  sessionsDir: string,
  query: MentionableSessionQuery = {},
  flat = false,
): MentionableSession[] {
  const sessions = listSessionFiles(sessionsDir, flat)
    .map((filePath) => summarizeMentionableSession(parseSessionFile(filePath)))
    .filter((session): session is MentionableSession => session !== null);

  return searchMentionableSessions(sessions, query);
}

export function searchMentionableSessions(
  sessions: MentionableSession[],
  query: MentionableSessionQuery = {},
): MentionableSession[] {
  let filtered = sessions;

  if (query.workspace) {
    const workspace = query.workspace.toLowerCase();
    filtered = filtered.filter((session) =>
      session.workspace.toLowerCase().includes(workspace),
    );
  }

  if (query.text) {
    filtered = filtered.filter((session) =>
      matchesMentionableText(session, query.text!),
    );
  }

  filtered = [...filtered].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );

  if (query.limit !== undefined) {
    return filtered.slice(0, query.limit);
  }

  return filtered;
}

export function resolveMentionableSession(
  sessions: MentionableSession[],
  value: string,
):
  | { status: "resolved"; session: MentionableSession }
  | { status: "ambiguous"; sessions: MentionableSession[] }
  | { status: "not_found" } {
  const normalized = value.toLowerCase();
  const candidates = searchMentionableSessions(sessions).filter(
    (session) =>
      session.sessionId.toLowerCase() === normalized ||
      session.sessionId.toLowerCase().startsWith(normalized),
  );

  if (candidates.length === 0) return { status: "not_found" };
  if (candidates.length === 1)
    return { status: "resolved", session: candidates[0]! };

  const exact = candidates.find(
    (session) => session.sessionId.toLowerCase() === normalized,
  );
  if (exact) return { status: "resolved", session: exact };

  return { status: "ambiguous", sessions: candidates };
}

if (import.meta.vitest) {
  const { describe, expect, it, afterEach } = import.meta.vitest;
  const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");

  const tempDirs: string[] = [];

  function createSessionsDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "mentions-session-index-"));
    tempDirs.push(dir);
    return dir;
  }

  function writeSessionFile(
    dir: string,
    name: string,
    lines: unknown[],
  ): string {
    const filePath = join(dir, name);
    writeFileSync(
      filePath,
      `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
    );
    return filePath;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("getSessionMentionsIndex", () => {
    it("finds sessions in the configured session dir without an explicit path", () => {
      const dir = createSessionsDir();
      writeSessionFile(dir, "2026-03-06T17-30-00-000Z_cfg12345.jsonl", [
        {
          type: "session",
          id: "cfg12345",
          timestamp: "2026-03-06T17:30:00.000Z",
          cwd: "/tmp/cfg",
        },
        {
          type: "message",
          id: "m1",
          parentId: null,
          timestamp: "2026-03-06T17:30:02.000Z",
          message: { role: "user", content: [{ type: "text", text: "cfg" }] },
        },
      ]);
      const previous = process.env.PI_CODING_AGENT_SESSION_DIR;
      process.env.PI_CODING_AGENT_SESSION_DIR = dir;
      try {
        expect(getSessionMentionsIndex().map((s) => s.sessionId)).toEqual([
          "cfg12345",
        ]);
      } finally {
        if (previous === undefined)
          delete process.env.PI_CODING_AGENT_SESSION_DIR;
        else process.env.PI_CODING_AGENT_SESSION_DIR = previous;
      }
    });
  });

  describe("unreadable settings", () => {
    it("returns no sessions instead of throwing", () => {
      const agentDir = createSessionsDir();
      writeFileSync(join(agentDir, "settings.json"), "{ not json");
      const prevDir = process.env.PI_CODING_AGENT_DIR;
      const prevSessions = process.env.PI_CODING_AGENT_SESSION_DIR;
      process.env.PI_CODING_AGENT_DIR = agentDir;
      delete process.env.PI_CODING_AGENT_SESSION_DIR;
      try {
        expect(getSessionMentionsIndex()).toEqual([]);
      } finally {
        if (prevDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = prevDir;
        if (prevSessions !== undefined)
          process.env.PI_CODING_AGENT_SESSION_DIR = prevSessions;
      }
    });
  });

  describe("session index cache", () => {
    it("does not reuse a recursive scan for a flat lookup of the same path", () => {
      const dir = createSessionsDir();
      const nested = join(dir, "nested");
      require("node:fs").mkdirSync(nested);
      writeSessionFile(nested, "2026-03-06T17-30-00-000Z_deep1234.jsonl", [
        { type: "session", id: "deep1234", timestamp: "2026-03-06T17:30:00.000Z", cwd: "/x" },
        {
          type: "message",
          id: "m1",
          parentId: null,
          timestamp: "2026-03-06T17:30:02.000Z",
          message: { role: "user", content: [{ type: "text", text: "deep" }] },
        },
      ]);
      const previous = process.env.PI_CODING_AGENT_SESSION_DIR;
      process.env.PI_CODING_AGENT_SESSION_DIR = dir;
      try {
        expect(getSessionMentionsIndex(dir).length).toBe(1);
        expect(getSessionMentionsIndex().length).toBe(0);
      } finally {
        if (previous === undefined)
          delete process.env.PI_CODING_AGENT_SESSION_DIR;
        else process.env.PI_CODING_AGENT_SESSION_DIR = previous;
      }
    });
  });

  describe("flat session store", () => {
    it("does not descend into subdirectories of a flat root", () => {
      const dir = createSessionsDir();
      const nested = join(dir, "nested");
      require("node:fs").mkdirSync(nested);
      const session = (id: string) => [
        { type: "session", id, timestamp: "2026-03-06T17:30:00.000Z", cwd: "/x" },
        {
          type: "message",
          id: `m-${id}`,
          parentId: null,
          timestamp: "2026-03-06T17:30:02.000Z",
          message: { role: "user", content: [{ type: "text", text: id }] },
        },
      ];
      writeSessionFile(dir, "2026-03-06T17-30-00-000Z_top12345.jsonl", session("top12345"));
      writeSessionFile(nested, "2026-03-06T17-30-00-000Z_deep1234.jsonl", session("deep1234"));
      expect(listSessionFiles(dir, true).map((f) => f.split("/").pop())).toEqual([
        "2026-03-06T17-30-00-000Z_top12345.jsonl",
      ]);
      expect(listSessionFiles(dir).length).toBe(2);
    });
  });

  describe("enumerateBranches", () => {
    it("extracts first user message and touched files from a branch", () => {
      const parsed = parseSessionFile(
        writeSessionFile(
          createSessionsDir(),
          "2026-03-06T17-00-00-000Z_alpha-session.jsonl",
          [
            {
              type: "session",
              version: 1,
              id: "alpha-session",
              timestamp: "2026-03-06T17:00:00.000Z",
              cwd: "/repo/app",
            },
            {
              type: "session_info",
              id: "info-1",
              parentId: null,
              timestamp: "2026-03-06T17:00:01.000Z",
              name: "alpha work",
            },
            {
              type: "message",
              id: "msg-user-1",
              parentId: "info-1",
              timestamp: "2026-03-06T17:00:02.000Z",
              message: {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: "check @modules/pi/packages/core/mentions/index.ts and /tmp/demo.ts",
                  },
                ],
              },
            },
            {
              type: "message",
              id: "msg-assistant-1",
              parentId: "msg-user-1",
              timestamp: "2026-03-06T17:00:03.000Z",
              message: {
                role: "assistant",
                content: [
                  { type: "text", text: "looking now" },
                  {
                    type: "toolCall",
                    id: "tool-1",
                    name: "read",
                    arguments: { path: "/repo/app/src/index.ts" },
                  },
                ],
              },
            },
          ],
        ),
      );

      expect(parsed.header).not.toBeNull();
      const branches = enumerateBranches(
        parsed.header!,
        parsed.entries,
        parsed.sessionName,
        parsed.filePath,
      );

      expect(branches).toHaveLength(1);
      expect(branches[0]).toEqual(
        expect.objectContaining({
          sessionId: "alpha-session",
          sessionName: "alpha work",
          firstUserMessage:
            "check @modules/pi/packages/core/mentions/index.ts and /tmp/demo.ts",
          filesTouched: expect.arrayContaining([
            "modules/pi/packages/core/mentions/index.ts",
            "/tmp/demo.ts",
            "/repo/app/src/index.ts",
          ]),
        }),
      );
    });
  });

  describe("listMentionableSessions + resolveMentionableSession", () => {
    it("resolves unique session prefixes", () => {
      const dir = createSessionsDir();

      writeSessionFile(dir, "2026-03-06T17-30-00-000Z_alpha1234.jsonl", [
        {
          type: "session",
          version: 1,
          id: "alpha1234",
          timestamp: "2026-03-06T17:30:00.000Z",
          cwd: "/repo/app",
        },
        {
          type: "session_info",
          id: "info-1",
          parentId: null,
          timestamp: "2026-03-06T17:30:01.000Z",
          name: "alpha",
        },
        {
          type: "message",
          id: "msg-user-1",
          parentId: "info-1",
          timestamp: "2026-03-06T17:30:02.000Z",
          message: {
            role: "user",
            content: [{ type: "text", text: "alpha task" }],
          },
        },
      ]);

      const sessions = listMentionableSessions(dir);
      expect(sessions.map((session) => session.sessionId)).toEqual([
        "alpha1234",
      ]);

      expect(resolveMentionableSession(sessions, "alpha")).toEqual({
        status: "resolved",
        session: expect.objectContaining({ sessionId: "alpha1234" }),
      });
    });
  });
}
