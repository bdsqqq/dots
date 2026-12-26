#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { text as readAll } from 'node:stream/consumers'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { call, catalog, contracts, isOpName, type FailureKind, type Invoke, type QueueItem, type Result } from './contract.ts'
import { httpInvoke, resilientInvoke, streamEvents } from './client.ts'
import { createEngine, serve } from './engine.ts'
import { ensureServer, probe, stopServer } from './lifecycle.ts'
import { configPath } from './config.ts'
import { fetchModels, verify } from './models.ts'
import { mcp } from './mcp.ts'
import { AlreadyRunning, defaultIdleExitSeconds, defaultPort, logFile, readServerFile, runServer } from './server.ts'
import { work } from './work.ts'

/** Exit statuses: a resolved failure is never 0. Wrong input is 2 (like a usage error); anything unexpected is 70. */
const exitOf: Record<FailureKind, number> = { 'invalid-input': 2, denied: 1, 'not-found': 1, conflict: 1, unavailable: 1 }

function usage() {
  const ops = catalog().map(op => `  ${(op.name + (op.cli ? ` <${op.cli.positional}>` : '')).padEnd(30)} ${op.effect === 'read' ? ' ' : op.effect === 'destructive' ? '!' : '*'} ${op.summary.split('. ')[0]}`).join('\n')
  return `transcriber — transcribe recordings with the saved configuration

  transcriber run <file>...        transcribe now, in the background server; prints each transcript's path
  transcriber check                verify tools and model files (runs no model)
  transcriber config               print the configuration path and contents
  transcriber models verify        check the pinned model files' hashes
  transcriber models fetch         download missing pinned model files (about 1.6 GB), verifying each

  transcriber start [--json]       make sure the server is running; print where it is
  transcriber stop [--force]       stop the server (the queue is kept); --force also stops a running file
  transcriber status [--json]      what the server is doing, or that it is not running
  transcriber open [--print]       open the interface in the browser (or only print its address)

  transcriber ops [--json]         list every operation with its input schema
  transcriber call <op> [json|-]   call an operation; prints the result as JSON
  transcriber <op> [args] [--input json]   the same, with the operation's main input as arguments
  transcriber mcp                  the operations as MCP tools over stdio, for agents
  transcriber serve                NDJSON over stdio; lives as long as stdin, keeps nothing

operations (* changes state, ! discards work):
${ops}

the server starts when first needed and exits after ${defaultIdleExitSeconds / 60} minutes with nothing to do and no window open.
configuration: ${configPath()} (override with TRANSCRIBER_CONFIG)`
}

const { positionals, values } = parseArgs({
  args: process.argv.slice(2), allowPositionals: true, strict: true,
  options: {
    json: { type: 'boolean' }, force: { type: 'boolean' }, print: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    input: { type: 'string' }, port: { type: 'string' }, 'dev-origin': { type: 'string' }, web: { type: 'string' }, 'idle-exit': { type: 'string' },
  },
})
const [command, ...rest] = positionals

/** Operations that must reach the one shared queue go to the server, started if needed. */
const remote = (): Invoke => resilientInvoke(async () => {
  const server = await ensureServer()
  if (server.notice) console.error(server.notice)
  return server
})
/** Settings and checks are files on disk: they need no server. Same handlers, called directly. */
const local = (): Invoke => createEngine({ worker: false }, () => {}).invoke

/** Prints an outcome and sets the exit status from it. The one place the CLI decides what a result means. */
function finish(result: Result) {
  if (result.ok) { console.log(JSON.stringify(result.value, null, 2)); process.exitCode = 0 }
  else { console.error(`${result.failure.kind} (${result.failure.code}): ${result.failure.message}`); process.exitCode = exitOf[result.failure.kind] }
}
async function guarded(run: () => Promise<void>) {
  try { await run() } catch (error) { console.error('unexpected: ' + (error instanceof Error ? error.message : String(error))); process.exitCode = 70 }
}
async function readInput(source: string | undefined): Promise<unknown> {
  const text = source === '-' ? await readAll(process.stdin) : source
  if (text === undefined || !text.trim()) return {}
  try { return JSON.parse(text) } catch { console.error('invalid-input (invalid-json): the input is not valid JSON'); process.exit(2) }
}

if (values.help || !command) { console.log(usage()); process.exitCode = command || values.help ? 0 : 2 }
else if (command === 'serve') await serve({ workRoot: process.env.TRANSCRIBER_WORK_ROOT })
else if (command === 'work') await work()
else if (command === 'server') {
  const port = Number(values.port ?? process.env.TRANSCRIBER_PORT ?? defaultPort)
  const idle = Number(values['idle-exit'] ?? process.env.TRANSCRIBER_IDLE_EXIT_SECONDS ?? defaultIdleExitSeconds)
  // The built page in the live tree (`pnpm run build:web`); --web overrides it.
  const beside = join(import.meta.dirname, '..', 'web', 'dist')
  try {
    const server = await runServer({ port, idleExitSeconds: idle, devOrigin: values['dev-origin'], webDirectory: values.web ?? (existsSync(join(beside, 'index.html')) ? beside : undefined) })
    console.error(`${new Date().toISOString()} transcriber server ${server.version} pid ${server.pid} on http://127.0.0.1:${server.port}`)
  } catch (error) {
    // Another server already owns the queue: that is the one to use.
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(error instanceof AlreadyRunning ? 3 : 1)
  }
} else if (command === 'start') await guarded(async () => {
  const server = await ensureServer()
  if (values.json) console.log(JSON.stringify({ pid: server.pid, port: server.port, token: server.token, version: server.version, url: `http://127.0.0.1:${server.port}`, started: server.started, ...(server.notice ? { notice: server.notice } : {}) }))
  else console.log(`${server.started ? 'started' : 'running'}: pid ${server.pid}, http://127.0.0.1:${server.port}${server.notice ? '\n' + server.notice : ''}`)
})
else if (command === 'stop') await guarded(async () => {
  const result = await stopServer({ force: values.force })
  if (result.stopped) console.log(result.reason ?? 'stopped')
  else { console.error(result.reason); process.exitCode = 1 }
})
else if (command === 'status') await guarded(async () => {
  // Asking must not start anything.
  const status = await probe(await readServerFile())
  if (values.json) console.log(JSON.stringify(status ?? { running: false }))
  else if (!status) console.log('not running (it starts when first needed)')
  else console.log(`running: pid ${status.pid}, port ${status.port}, ${status.clients} window(s), ${status.activeJob ? 'transcribing ' + status.activeJob : 'no file running'}, ${status.children} worker(s)`
    + (status.idleExitAt ? `, exits if idle at ${status.idleExitAt}` : '') + status.notices.map(n => '\nnotice: ' + n).join(''))
  process.exitCode = status ? 0 : 1
})
else if (command === 'open') await guarded(async () => {
  const server = await ensureServer()
  // The token rides in the fragment, which is never sent to a server or written to its log.
  const url = `http://127.0.0.1:${server.port}/#token=${server.token}`
  if (values.print) console.log(url)
  else spawn(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], { stdio: 'ignore', detached: true }).on('error', () => console.log(url)).unref()
})
else if (command === 'mcp') await mcp(remote())
else if (command === 'ops') {
  if (values.json) console.log(JSON.stringify(catalog(), null, 2))
  else for (const op of catalog()) console.log(`${op.name}  [${op.effect}]${op.failures.length ? '  fails: ' + op.failures.join(', ') : ''}\n  ${op.summary}\n  input: ${JSON.stringify({ ...op.input, $schema: undefined })}\n`)
}
else if (command === 'check') await guarded(async () => {
  const result = await call(local(), 'setup.check', {})
  if (!result.ok) return finish(result)
  for (const c of result.value) console.log(`${c.ok ? 'ok ' : 'MISSING'}  ${c.name}  ${c.detail}`)
  process.exitCode = result.value.every(c => c.ok) ? 0 : 1
})
else if (command === 'config') await guarded(async () => finish(await call(local(), 'config.get', {})))
else if (command === 'models' && (rest[0] === 'verify' || rest[0] === 'fetch')) await guarded(async () => {
  const states = rest[0] === 'fetch' ? await fetchModels({ log: line => console.error(line) }) : await verify()
  for (const s of states) console.log(`${s.state === 'ok' ? 'ok      ' : s.state.toUpperCase().padEnd(8)}  ${s.name}  ${s.path}`)
  process.exitCode = states.every(s => s.state === 'ok') ? 0 : 1
})
else if (command === 'run' && rest.length) await guarded(async () => {
  // A terminal run is explicit: no review step. The work happens in the server, so it survives this terminal.
  const server = await ensureServer()
  if (server.notice) console.error(server.notice)
  const mine = new Set<string>(), finished = new Map<string, QueueItem>()
  const abort = new AbortController()
  const events = streamEvents(server, abort.signal)
  const seen = (item: QueueItem) => {
    if (!mine.has(item.id)) return
    if (item.status === 'processing' && item.step) console.error(`${item.name}: ${item.step}`)
    if (finished.has(item.id) || !['saved', 'failed', 'cancelled'].includes(item.status)) return
    finished.set(item.id, item)
    if (item.status === 'saved') console.log(item.output)
    else console.error(`${item.name}: ${item.status}${item.error ? ': ' + item.error : ''}`)
  }
  // Watching starts before adding, so no change to these files can be missed.
  const first = await events.next()
  const added = await call(httpInvoke(server), 'queue.add', { paths: rest.map(path => resolve(path)), mode: 'run' })
  if (!added.ok) { abort.abort(); return finish(added) }
  for (const item of added.value) mine.add(item.id)
  if (!first.done && first.value.type === 'snapshot') first.value.items.forEach(seen)
  added.value.forEach(seen)
  process.once('SIGINT', () => { console.error('\nstopped watching; the files keep running in the server (`transcriber status`, `transcriber call queue.cancelAll`)'); process.exit(130) })
  if (finished.size < mine.size) for await (const event of events) {
    if (event.type === 'item') seen(event.item)
    if (event.type === 'removed') for (const id of event.ids) if (mine.has(id) && !finished.has(id)) finished.set(id, { id } as QueueItem)
    if (finished.size >= mine.size) break
  }
  abort.abort()
  if (finished.size < mine.size) { console.error(`the server stopped before these files finished; see ${logFile()}`); process.exitCode = 1; return }
  process.exitCode = [...finished.values()].every(item => item.status === 'saved') ? 0 : 1
})
else if (command === 'call' && rest[0]) await guarded(async () => finish(await remote()(rest[0]!, await readInput(values.input ?? rest[1]))))
else if (isOpName(command)) await guarded(async () => {
  // Generated from the contract: the positional arguments fill the key the operation declares.
  const contract = contracts[command] as { cli?: { positional: string; paths?: boolean }; input: { toJsonSchema(): unknown } }
  const input = await readInput(values.input) as Record<string, unknown>
  if (rest.length) {
    if (!contract.cli) { console.error(`${command} takes no arguments; use --input '<json>'`); process.exitCode = 2; return }
    const schema = contract.input.toJsonSchema() as { properties?: Record<string, { type?: string }> }
    const args = contract.cli.paths ? rest.map(path => resolve(path)) : rest
    input[contract.cli.positional] = schema.properties?.[contract.cli.positional]?.type === 'array' ? args : args[0]
  }
  finish(await remote()(command, input))
})
else { console.error(usage()); process.exitCode = 2 }
