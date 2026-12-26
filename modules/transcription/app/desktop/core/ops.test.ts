// One scenario, four doors: the handler called directly, `serve` (stdio), the HTTP server, and MCP.
// Each runs the real pipeline (real ffmpeg, a real worker process) on a synthetic recording, with stand-in recognition tools.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { existsSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { catalog, contracts, opNames, type Invoke, type QueueItem, type Result } from './contract.ts'
import { httpInvoke } from './client.ts'
import { openEngine } from './engine.ts'
import { statusOf } from './http.ts'
import { tools } from './mcp.ts'
import { cli, env, itemsOf, lineClient, makeRecording, makeStubTools, mcpInvoke, startServer, stopStartedServers, stdioInvoke, testConfig, until, type Stubs } from './testing.ts'

let root: string
beforeAll(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'transcriber-ops-'))) })
afterAll(async () => { stopStartedServers(); await rm(root, { recursive: true, force: true }) })

const outcome = (result: Result) => result.ok ? 'ok' : `${result.failure.kind}/${result.failure.code}`
const value = <T,>(result: Result) => { if (!result.ok) throw Error('expected success, got ' + outcome(result)); return result.value as T }

/** The same steps through any door. Returns what happened, in a form that does not depend on the door. */
async function scenario(invoke: Invoke, dir: string, stubs: Stubs) {
  const recording = join(dir, 'session.mkv')
  makeRecording(recording)
  const seen: Record<string, unknown> = {}
  const item = async () => (await itemsOf(invoke)).find(i => i.path === recording)!

  seen.saveConfig = outcome(await invoke('config.save', { config: testConfig({ allowedRoots: [dir] }) }))
  // invalid input, at the boundary, before any handler: nothing changes
  seen.invalid = [
    outcome(await invoke('queue.add', { paths: [] })),
    outcome(await invoke('queue.add', { paths: 'not-a-list' })),
    outcome(await invoke('queue.add', {})),
    outcome(await invoke('queue.setNames', { itemId: 'x', names: [{ track: -1, name: 'a' }] })),
    outcome(await invoke('queue.cancel', { itemId: 7 })),
    outcome(await invoke('config.save', { config: { ...testConfig(), language: '' } })),
    outcome(await invoke('no.such.operation', {})),
  ]
  seen.afterInvalid = { items: (await itemsOf(invoke)).length, language: value<{ config: { language: string } }>(await invoke('config.get', {})).config.language }

  const [added] = value<QueueItem[]>(await invoke('queue.add', { paths: [recording] }))
  seen.added = { status: added!.status, next: added!.next, path: added!.path === recording }
  seen.duplicateAdd = value<QueueItem[]>(await invoke('queue.add', { paths: [recording] }))[0]!.id === added!.id
  const id = added!.id
  seen.namesBeforeSplit = outcome(await invoke('queue.setNames', { itemId: id, names: [{ track: 1, name: 'x' }] }))
  seen.split = outcome(await invoke('queue.advance', { itemId: id }))
  const reviewed = await until(async () => { const i = await item(); return i.review ? i : undefined }, 'the split')
  seen.review = { tracks: reviewed.review!.tracks.map(t => [t.index, t.title, t.codec]), names: reviewed.review!.names, copies: (await Promise.all(reviewed.review!.tracks.map(t => existsSync(t.path)))) }
  seen.unknownTrack = outcome(await invoke('queue.setNames', { itemId: id, names: [{ track: 9, name: 'ghost' }] }))
  seen.named = value<QueueItem>(await invoke('queue.setNames', { itemId: id, names: [{ track: 1, name: 'Watts' }, { track: 2, name: '' }] })).review!.names

  // a resolved failure while a file runs: refused, and nothing reads as done
  await stubs.hold('whisper')
  seen.transcribe = value<QueueItem>(await invoke('queue.advance', { itemId: id, names: [{ track: 2, name: 'Ana' }] })).status
  await until(async () => (await stubs.pids('whisper')).length > 0, 'recognition to start')
  seen.running = (await item()).status
  seen.cancelRunning = outcome(await invoke('queue.cancel', { itemId: id }))
  seen.removeRunning = outcome(await invoke('queue.remove', { itemId: id }))
  seen.advanceRunning = outcome(await invoke('queue.advance', { itemId: id }))
  seen.stillRunning = (await item()).status
  seen.noTranscriptYet = !(existsSync(join(dir, 'session.md')))
  await stubs.release('whisper')
  const saved = await until(async () => { const i = await item(); return i.status === 'saved' || i.status === 'failed' ? i : undefined }, 'the transcript')
  seen.saved = { status: saved.status, error: saved.error, output: saved.output === join(dir, 'session.md') }
  const text = await readFile(join(dir, 'session.md'), 'utf8')
  seen.transcript = { watts: text.includes('**Watts:** stub words'), ana: text.includes('**Ana:** stub words'), bruno: text.includes('bruno') }
  seen.copiesDeleted = (await Promise.all(reviewed.review!.tracks.map(t => existsSync(t.path))))

  seen.retrySaved = outcome(await invoke('queue.retry', { itemId: id }))
  seen.cancelSaved = outcome(await invoke('queue.cancel', { itemId: id }))
  seen.missing = [outcome(await invoke('queue.remove', { itemId: 'nope' })), outcome(await invoke('queue.advance', { itemId: 'nope' })), outcome(await invoke('queue.retry', { itemId: 'nope' }))]
  seen.play = value(await invoke('queue.play', {}))
  seen.cancelAll = value(await invoke('queue.cancelAll', {}))
  seen.removed = value<string[]>(await invoke('queue.remove', { itemId: id })).length
  seen.empty = (await itemsOf(invoke)).length
  seen.transcriptKept = existsSync(join(dir, 'session.md'))
  seen.checks = value<{ name: string }[]>(await invoke('setup.check', {})).map(c => c.name)
  return seen
}

const expected = {
  saveConfig: 'ok',
  invalid: ['invalid-input/invalid-input', 'invalid-input/invalid-input', 'invalid-input/invalid-input', 'invalid-input/invalid-input', 'invalid-input/invalid-input', 'invalid-input/invalid-config', 'not-found/unknown-operation'],
  afterInvalid: { items: 0, language: 'pt' },
  added: { status: 'staged', next: 'split', path: true },
  duplicateAdd: true,
  namesBeforeSplit: 'conflict/not-advanceable',
  split: 'ok',
  review: { tracks: [[0, 'mixed', 'pcm_s16le'], [1, 'my mic', 'pcm_s16le'], [2, 'desktop audio', 'pcm_s16le']], names: [{ track: 0, name: '' }, { track: 1, name: 'ana' }, { track: 2, name: 'bruno' }], copies: [true, true, true] },
  unknownTrack: 'invalid-input/invalid-names',
  named: [{ track: 0, name: '' }, { track: 1, name: 'Watts' }, { track: 2, name: '' }],
  // approved, and since nothing else is running, already started by the time the call answers
  transcribe: 'processing',
  running: 'processing',
  cancelRunning: 'conflict/not-cancellable',
  removeRunning: 'conflict/not-removable',
  advanceRunning: 'conflict/not-advanceable',
  stillRunning: 'processing',
  noTranscriptYet: true,
  saved: { status: 'saved', error: undefined, output: true },
  transcript: { watts: true, ana: true, bruno: false },
  copiesDeleted: [false, false, false],
  retrySaved: 'conflict/not-retryable',
  cancelSaved: 'conflict/not-cancellable',
  missing: ['not-found/not-found', 'not-found/not-found', 'not-found/not-found'],
  play: { queued: 0, skipped: [] },
  cancelAll: { cancelled: 0 },
  removed: 1,
  empty: 0,
  transcriptKept: true,
  checks: ['ffmpeg', 'ffprobe', 'whisper-cli', 'whisper-vad-speech-segments', 'model', 'speech detector'],
}

async function place(name: string) {
  const dir = join(root, name), home = join(dir, 'home')
  await mkdir(home, { recursive: true })
  return { dir, home, stubs: await makeStubTools(join(dir, 'stubs')) }
}

test('the same operations give the same outcome called directly, over stdio, over HTTP and as MCP tools', async () => {
  const results: Record<string, unknown> = {}

  // direct: the handlers, in this process
  {
    const { dir, home, stubs } = await place('direct')
    const before = { base: process.env.TRANSCRIBER_BASE_PATH, path: process.env.PATH }
    process.env.TRANSCRIBER_BASE_PATH = stubs.path
    const engine = await openEngine({ home, configFile: join(home, 'config.json') }, () => {})
    try { results.direct = await scenario(engine.invoke, dir, stubs) }
    finally {
      await engine.shutdown()
      if (before.base === undefined) delete process.env.TRANSCRIBER_BASE_PATH; else process.env.TRANSCRIBER_BASE_PATH = before.base
      process.env.PATH = before.path
    }
  }
  // stdio: `transcriber serve`
  {
    const { dir, home, stubs } = await place('stdio')
    const client = lineClient(spawn(process.execPath, [cli, 'serve'], { env: env(home, stubs), stdio: ['pipe', 'pipe', 'inherit'] }))
    try { results.stdio = await scenario(stdioInvoke(client), dir, stubs) } finally { await client.close() }
  }
  // HTTP: a real server process
  {
    const { dir, home, stubs } = await place('http')
    const server = await startServer(home, stubs)
    try { results.http = await scenario(httpInvoke(server.record), dir, stubs) } finally { server.child.kill('SIGTERM'); await server.exited }
  }
  // MCP: `transcriber mcp`, which finds that home's server
  {
    const { dir, home, stubs } = await place('mcp')
    const server = await startServer(home, stubs)
    const client = lineClient(spawn(process.execPath, [cli, 'mcp'], { env: env(home, stubs), stdio: ['pipe', 'pipe', 'inherit'] }))
    try {
      const hello = await client.request({ jsonrpc: '2.0', method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) as { result: { protocolVersion: string; capabilities: unknown } }
      expect(hello.result).toMatchObject({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'transcriber' } })
      client.notify({ jsonrpc: '2.0', method: 'notifications/initialized' })
      results.mcp = await scenario(mcpInvoke(client), dir, stubs)
    } finally { await client.close(); server.child.kill('SIGTERM'); await server.exited }
  }

  expect(results.direct).toEqual(expected)
  expect(results.stdio).toEqual(expected)
  expect(results.http).toEqual(expected)
  expect(results.mcp).toEqual(expected)
}, 120_000)

test('a resolved failure never reads as success on any interface: status code, exit status, isError', async () => {
  const { home, stubs } = await place('failures')
  const server = await startServer(home, stubs)
  try {
    const post = (op: string, input: unknown) => fetch(`http://127.0.0.1:${server.record.port}/api/op/${op}`, { method: 'POST', headers: { authorization: 'Bearer ' + server.record.token, 'content-type': 'application/json' }, body: JSON.stringify(input) })
    // HTTP: one status per failure kind, and a body that says the same
    const cases: [string, unknown, number, string][] = [
      ['queue.cancel', { itemId: 'nope' }, 404, 'not-found'],
      ['queue.cancel', {}, 400, 'invalid-input'],
      ['queue.add', { paths: ['/etc/hosts'] }, 403, 'denied'],
      ['server.stop', { force: 'yes' }, 400, 'invalid-input'],
      ['nope', {}, 404, 'not-found'],
    ]
    for (const [op, input, status, kind] of cases) {
      const response = await post(op, input)
      expect([op, response.status]).toEqual([op, status])
      expect(await response.json()).toMatchObject({ ok: false, failure: { kind } })
    }
    expect(Object.values(statusOf).every(status => status >= 400)).toBe(true)
    // a conflict: a file that is waiting cannot be removed
    const rec = join(home, 'a.mkv'); makeRecording(rec, 1)
    expect((await post('config.save', { config: testConfig({ allowedRoots: [home] }) })).status).toBe(200)
    const added = await (await post('queue.add', { paths: [rec] })).json() as { value: QueueItem[] }
    const id = added.value[0]!.id
    const conflict = await post('queue.remove', { itemId: id })
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toMatchObject({ ok: false, failure: { kind: 'conflict', code: 'not-removable' } })

    // CLI: the same conflict exits non-zero and prints nothing on stdout; success exits 0
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env: env(home, stubs), encoding: 'utf8' })
    const refused = run('queue.remove', id)
    expect([refused.status, refused.stdout]).toEqual([1, ''])
    expect(refused.stderr).toContain('conflict (not-removable)')
    expect(run('call', 'queue.remove', JSON.stringify({ itemId: id })).status).toBe(1)
    expect(run('call', 'queue.cancel', '{}').status).toBe(2)
    expect(run('call', 'queue.cancel', '{not json').status).toBe(2)
    expect(run('queue.cancel', 'nope').status).toBe(1)
    const listed = run('queue.list')
    expect(listed.status).toBe(0)
    expect((JSON.parse(listed.stdout) as { items: QueueItem[] }).items.map(i => i.status)).toEqual(['staged'])

    // MCP: the same conflict is an error result with its kind
    const client = lineClient(spawn(process.execPath, [cli, 'mcp'], { env: env(home, stubs), stdio: ['pipe', 'pipe', 'inherit'] }))
    try {
      const reply = await client.request({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'queue_remove', arguments: { itemId: id } } }) as { result: { isError: boolean; structuredContent: unknown } }
      expect(reply.result.isError).toBe(true)
      expect(reply.result.structuredContent).toMatchObject({ ok: false, failure: { kind: 'conflict', code: 'not-removable' } })
      const fine = await client.request({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'queue_list', arguments: {} } }) as { result: { isError: boolean } }
      expect(fine.result.isError).toBe(false)
      expect(await client.request({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'server_stop', arguments: {} } })).toMatchObject({ error: { code: -32602 } })
      expect(await client.request({ jsonrpc: '2.0', method: 'nope' })).toMatchObject({ error: { code: -32601 } })
      expect(await client.request({ jsonrpc: '2.0', method: 'ping' })).toMatchObject({ result: {} })
    } finally { await client.close() }

    // an unexpected exception (here: the settings path is a folder) is neither a success nor an expected failure
    const broken = await place('broken')
    await mkdir(join(broken.home, 'config.json'))
    const other = await startServer(broken.home, broken.stubs)
    try {
      const response = await fetch(`http://127.0.0.1:${other.record.port}/api/op/config.get`, { method: 'POST', headers: { authorization: 'Bearer ' + other.record.token, 'content-type': 'application/json' }, body: '{}' })
      expect(response.status).toBe(500)
      const body = await response.json() as Record<string, unknown>
      expect(body.ok).toBe(false); expect(body.failure).toBeUndefined(); expect(body.unexpected).toBeDefined()
      await expect(httpInvoke(other.record)('config.get', {})).rejects.toThrow()
      expect(spawnSync(process.execPath, [cli, 'call', 'config.get'], { env: env(broken.home, broken.stubs), encoding: 'utf8' }).status).toBe(70)
    } finally { other.child.kill('SIGTERM'); await other.exited }
  } finally { server.child.kill('SIGTERM'); await server.exited }
}, 60_000)

test('every interface is projected from the one catalog: nothing is listed twice by hand', async () => {
  const { home, stubs } = await place('catalog')
  const server = await startServer(home, stubs)
  try {
    // HTTP: the catalog it serves is the contract, minus what is hidden from browsers; every operation has a route
    const served = await (await fetch(`http://127.0.0.1:${server.record.port}/api/ops`, { headers: { authorization: 'Bearer ' + server.record.token } })).json() as { name: string }[]
    expect(served.map(op => op.name)).toEqual(opNames.filter(name => name !== 'server.stop'))
    for (const name of opNames.filter(name => contracts[name].effect === 'read')) {
      const result = await httpInvoke(server.record)(name, {})
      expect([name, result.ok || result.failure.code !== 'unknown-operation']).toEqual([name, true])
    }
    // MCP: one tool per operation, with the operation's own schema and effect
    const client = lineClient(spawn(process.execPath, [cli, 'mcp'], { env: env(home, stubs), stdio: ['pipe', 'pipe', 'inherit'] }))
    try {
      const listed = await client.request({ jsonrpc: '2.0', method: 'tools/list' }) as { result: { tools: { name: string; inputSchema: { type: string; required?: string[] }; annotations: { destructiveHint: boolean; readOnlyHint: boolean } }[] } }
      expect(listed.result.tools.map(t => t.name)).toEqual(opNames.filter(name => name !== 'server.stop').map(name => name.replace('.', '_')))
      expect(listed.result.tools).toEqual(JSON.parse(JSON.stringify(tools())))
      const byName = new Map(listed.result.tools.map(t => [t.name, t]))
      expect(byName.get('queue_add')!.inputSchema).toMatchObject({ type: 'object', required: ['paths'] })
      expect(listed.result.tools.filter(t => t.annotations.destructiveHint).map(t => t.name)).toEqual(['queue_cancel', 'queue_cancelAll'])
      expect(byName.get('queue_list')!.annotations.readOnlyHint).toBe(true)
    } finally { await client.close() }
    // CLI: `ops` prints the same catalog, and help names every operation
    const printed = JSON.parse(spawnSync(process.execPath, [cli, 'ops', '--json'], { encoding: 'utf8' }).stdout)
    expect(printed).toEqual(JSON.parse(JSON.stringify(catalog())))
    const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }).stdout
    for (const name of opNames) expect(help).toContain(name)
  } finally { server.child.kill('SIGTERM'); await server.exited }
}, 60_000)

test('MCP follows the published protocol in both eras: per-request metadata and server/discover (2026-07-28), and the initialize handshake (2025-11-25 and earlier)', async () => {
  const { home, stubs } = await place('mcp-protocol')
  const server = await startServer(home, stubs)
  const client = lineClient(spawn(process.execPath, [cli, 'mcp'], { env: env(home, stubs), stdio: ['pipe', 'pipe', 'inherit'] }))
  const meta = (version = '2026-07-28') => ({ 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': {} })
  const rpc = (method: string, params?: Record<string, unknown>) => client.request({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) as Promise<{ jsonrpc: string; id: string; result?: Record<string, any>; error?: { code: number; message: string; data?: any } }>
  try {
    // modern: no handshake. Discovery is mandatory and carries versions, capabilities, identity and caching hints.
    const discovered = await rpc('server/discover', { _meta: meta() })
    expect(discovered.jsonrpc).toBe('2.0')
    expect(discovered.result).toMatchObject({ resultType: 'complete', capabilities: { tools: {} }, cacheScope: 'public', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'transcriber' } } })
    expect(discovered.result!.supportedVersions).toContain('2026-07-28')
    expect(discovered.result!.ttlMs).toBeGreaterThanOrEqual(0)
    expect(typeof discovered.result!.instructions).toBe('string')
    // any request may come first; results say they are complete; lists carry caching hints
    const list = await rpc('tools/list', { _meta: meta() })
    expect(list.result).toMatchObject({ resultType: 'complete', cacheScope: 'public' })
    expect(list.result!.ttlMs).toBeGreaterThanOrEqual(0)
    expect(list.result!.tools.length).toBe(opNames.length - 1)
    for (const tool of list.result!.tools) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_.-]{1,128}$/)
      expect(tool.inputSchema.type).toBe('object')
      expect(typeof tool.description).toBe('string')
    }
    expect(new Set(list.result!.tools.map((t: { name: string }) => t.name)).size).toBe(list.result!.tools.length)
    const called = await rpc('tools/call', { name: 'queue_list', arguments: {}, _meta: meta() })
    expect(called.result).toMatchObject({ resultType: 'complete', isError: false, structuredContent: { ok: true, value: { items: [] } } })
    expect(called.result!.content[0]).toMatchObject({ type: 'text' })
    expect(JSON.parse(called.result!.content[0].text)).toEqual(called.result!.structuredContent.value)   // structured content is also serialized as text
    // a tool execution error (here: invalid input) is a result with isError; a protocol error (unknown tool) is a JSON-RPC error
    expect((await rpc('tools/call', { name: 'queue_cancel', arguments: {}, _meta: meta() })).result).toMatchObject({ resultType: 'complete', isError: true, structuredContent: { ok: false, failure: { kind: 'invalid-input' } } })
    expect((await rpc('tools/call', { name: 'invalid_tool_name', arguments: {}, _meta: meta() })).error).toMatchObject({ code: -32602 })
    expect((await rpc('tools/call', { name: 'queue_list', arguments: [], _meta: meta() })).error).toMatchObject({ code: -32602 })
    // an unsupported version is refused per request, naming the versions that are supported
    const refused = await rpc('tools/list', { _meta: meta('1900-01-01') })
    expect(refused.error).toMatchObject({ code: -32022, data: { requested: '1900-01-01' } })
    expect(refused.error!.data.supported).toContain('2026-07-28')
    expect(refused.result).toBeUndefined()
    // required metadata missing: invalid params
    expect((await rpc('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } })).error).toMatchObject({ code: -32602 })
    expect((await rpc('server/discover')).error).toMatchObject({ code: -32602 })
    expect((await rpc('resources/list', { _meta: meta() })).error).toMatchObject({ code: -32601 })

    // legacy: the same version back when supported, otherwise the latest this server speaks
    for (const version of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
      expect((await rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '0' } })).result).toMatchObject({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'transcriber' } })
    }
    expect((await rpc('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'test', version: '0' } })).result!.protocolVersion).toBe('2025-11-25')
    client.notify({ jsonrpc: '2.0', method: 'notifications/initialized' })           // a notification gets no answer
    const legacyList = await rpc('tools/list')
    expect(legacyList.result!.tools).toEqual(list.result!.tools)                       // one projection, both eras
    expect(legacyList.result!.resultType).toBeUndefined()
    expect((await rpc('ping')).result).toEqual({})
    // malformed lines are answered as JSON-RPC errors, and nothing but protocol messages is ever written to stdout
    client.notify('not json' as never)
    await until(() => client.others.some(m => (m.error as { code?: number } | undefined)?.code === -32700), 'the parse error')
    expect(client.others.every(m => m.jsonrpc === '2.0')).toBe(true)
  } finally { await client.close(); server.child.kill('SIGTERM'); await server.exited }
}, 60_000)
