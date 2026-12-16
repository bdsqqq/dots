/**
 * `transcriber mcp`: the operations as Model Context Protocol tools, over stdio (JSON-RPC 2.0, one message per line).
 * The tool list is projected from contract.ts; a tool call is the same `invoke` every other interface uses.
 *
 * Written against the published specification (modelcontextprotocol.io/specification), read on 2026-12-01:
 *  - 2026-07-28 ("modern", the current revision): no handshake. Every request carries its protocol version and the
 *    client's capabilities in `params._meta`; `server/discover` is mandatory; results carry `resultType`, and
 *    `server/discover` and `tools/list` carry caching hints (`ttlMs`, `cacheScope`).
 *  - 2025-11-25 and earlier ("legacy"): an `initialize` handshake, then `tools/list` and `tools/call`.
 * Both are served ("dual-era"), chosen by how the client opens, as the versioning page describes.
 * Written by hand because the surface needed is small, and the official SDK brings a second schema library.
 */
import { createInterface } from 'node:readline'
import { contracts, opNames, type Invoke, type OpName } from './contract.ts'
import { VERSION } from './version.ts'

export const modernVersions = ['2026-07-28']
export const legacyVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const versionKey = 'io.modelcontextprotocol/protocolVersion'
const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities'
const serverInfo = { name: 'transcriber', version: VERSION }
const capabilities = { tools: {} }
/** The tool list is fixed for a build and the same for every caller. */
const cache = { ttlMs: 300_000, cacheScope: 'public' as const }

/** The spec allows letters, digits, `_`, `-` and `.` in tool names. Underscores are used because they are the most widely accepted. */
const toolName = (op: string) => op.replace(/\./g, '_')
const listed = () => opNames.filter(name => !(contracts[name] as { hide?: readonly string[] }).hide?.includes('mcp'))

export function tools() {
  return listed().map(name => {
    const contract = contracts[name]
    const { $schema: _dialect, ...inputSchema } = contract.input.toJsonSchema() as Record<string, unknown>
    return {
      name: toolName(name), description: contract.summary, inputSchema,
      annotations: { readOnlyHint: contract.effect === 'read', destructiveHint: contract.effect === 'destructive', openWorldHint: false },
    }
  })
}

const instructions = 'Transcribes local recordings with whisper on this Mac. Files are added by absolute path and wait for review; '
  + 'queue_advance splits a file into per-track listening copies, queue_setNames names its speakers, and queue_play or a second queue_advance starts transcription, which is slow and uses the GPU. '
  + 'Transcripts are written beside each recording; read them from the "output" path. queue_cancel and queue_cancelAll discard work; config_save changes which folders may be read.'

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
class ProtocolError extends Error { readonly code: number; readonly data?: unknown; constructor(code: number, message: string, data?: unknown) { super(message); this.code = code; this.data = data } }

export async function mcp(invoke: Invoke, input: NodeJS.ReadableStream = process.stdin, write = (line: string) => { process.stdout.write(line) }) {
  const reply = (id: Message['id'], result: unknown) => write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
  const fail = (id: Message['id'], code: number, message: string, data?: unknown) => write(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } }) + '\n')
  const byTool = new Map<string, OpName>(listed().map(name => [toolName(name), name]))

  async function callTool(params: Message['params']) {
    const op = typeof params?.name === 'string' ? byTool.get(params.name) : undefined
    // Protocol errors (the spec's term): an unknown tool or a malformed call is a JSON-RPC error, not a tool result.
    if (!op) throw new ProtocolError(-32602, 'Unknown tool: ' + String(params?.name))
    const args = params?.arguments ?? {}
    if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new ProtocolError(-32602, 'Tool arguments must be an object')
    try {
      const result = await invoke(op, args)
      // Tool execution errors: a resolved failure (wrong input included) is a result with isError, its kind intact.
      const body = result.ok ? { ok: true, value: result.value } : { ok: false, failure: result.failure }
      return { content: [{ type: 'text', text: JSON.stringify(result.ok ? result.value : result.failure, null, 2) }], structuredContent: body, isError: !result.ok }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: 'Unexpected error: ' + message }], structuredContent: { ok: false, unexpected: { message } }, isError: true }
    }
  }

  /** 2026-07-28: stateless; every result says it is complete and who answered. */
  async function modern(method: string | undefined, params: Message['params'], meta: Record<string, unknown>) {
    const requested = meta[versionKey]
    if (typeof requested !== 'string' || !modernVersions.includes(requested)) {
      throw new ProtocolError(-32022, 'Unsupported protocol version', { supported: [...modernVersions, ...legacyVersions], requested })
    }
    const declared = meta[capabilitiesKey]
    if (typeof declared !== 'object' || declared === null) throw new ProtocolError(-32602, `Invalid params: _meta["${capabilitiesKey}"] is required`)
    const complete = (result: Record<string, unknown>) => ({ resultType: 'complete', ...result, _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo } })
    switch (method) {
      case 'server/discover': return complete({ supportedVersions: [...modernVersions, ...legacyVersions], capabilities, instructions, ...cache })
      case 'tools/list': return complete({ tools: tools(), ...cache })
      case 'tools/call': return complete(await callTool(params))
      default: throw new ProtocolError(-32601, 'Method not found: ' + String(method))
    }
  }

  /** 2025-11-25 and earlier: the handshake, then the same tools. */
  async function legacy(method: string | undefined, params: Message['params']) {
    switch (method) {
      case 'initialize': {
        const wanted = typeof params?.protocolVersion === 'string' ? params.protocolVersion : ''
        // The same version if supported, otherwise the latest this server speaks; the client decides whether to go on.
        return { protocolVersion: legacyVersions.includes(wanted) ? wanted : legacyVersions[0], capabilities, serverInfo, instructions }
      }
      case 'ping': return {}
      case 'tools/list': return { tools: tools() }
      case 'tools/call': return callTool(params)
      // A request without the per-request metadata the modern revision requires.
      case 'server/discover': throw new ProtocolError(-32602, `Invalid params: _meta["${versionKey}"] is required`)
      default: throw new ProtocolError(-32601, 'Method not found: ' + String(method))
    }
  }

  async function respond(message: Message) {
    const { id, method, params } = message
    // Notifications (notifications/initialized, notifications/cancelled) carry no id and get no answer.
    if (id === undefined || id === null) return
    const meta = params?._meta
    const isModern = method !== 'initialize' && typeof meta === 'object' && meta !== null && versionKey in meta
    try { reply(id, isModern ? await modern(method, params, meta as Record<string, unknown>) : await legacy(method, params)) }
    catch (error) {
      if (error instanceof ProtocolError) fail(id, error.code, error.message, error.data)
      else fail(id, -32603, error instanceof Error ? error.message : String(error))
    }
  }

  const pending = new Set<Promise<void>>()
  for await (const line of createInterface({ input })) {
    if (!line.trim()) continue
    let message: Message
    try { message = JSON.parse(line) } catch { fail(null, -32700, 'Parse error'); continue }
    if (typeof message !== 'object' || message === null || Array.isArray(message)) { fail(null, -32600, 'Invalid request'); continue }
    const task: Promise<void> = respond(message).finally(() => pending.delete(task))
    pending.add(task)
  }
  // stdin closed: the client is done. Answer what is in flight, then exit.
  await Promise.all(pending)
}
