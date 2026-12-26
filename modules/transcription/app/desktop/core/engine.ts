import { createInterface } from 'node:readline'
import { spawnSync } from 'node:child_process'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { splitForReview } from './split.ts'
import { configPath, ConfigError, dataDirectory, loadConfig, type Config } from './config.ts'
import { searchPath } from './preflight.ts'
import { createQueue, QueueError, type PersistedItem } from './queue.ts'
import { RecordingError, transcribeRecording, type TranscribeDeps } from './transcribe.ts'
import { legacyCommands, type EngineEvent } from './protocol.ts'
import type { EngineEvent as CoreEvent, Invoke, ServerStatus, TrackPreview } from './contract.ts'
import { createInvoke, failureOf, OperationFailure } from './operations.ts'
import { defaultRoots, PathError, realRoots } from './roots.ts'
import { openStore, recover, sweepPartials, type Store } from './store.ts'
import { createSupervisor } from './supervisor.ts'
import { selfCommand } from './self.ts'
import { VERSION } from './version.ts'

export type EngineDeps = {
  configFile?: string
  workRoot?: string
  /** Tests substitute a controlled recognizer. Functions cannot cross a process boundary, so this runs the work in this process. */
  model?: TranscribeDeps['model']
  /** Tests substitute the extraction so review can be exercised without ffmpeg. Also runs in this process. */
  split?: typeof splitForReview
  /** The command that runs one job in its own process (default: this program's `work`). `false` runs jobs in this process. */
  worker?: readonly string[] | false
  /** Refuse recordings outside the allowed folders. The server always does; a caller that already holds the user's own paths need not. */
  enforceRoots?: boolean
  /** Where listening copies live. */
  previews?: string
  /** A queue restored from disk; with it, state is written back after every change and listening copies outlive the process. */
  restored?: { store: Store; items: PersistedItem[]; notices: string[] }
}

/** One implementation behind every interface: `invoke` is the only way in. */
export function createEngine(deps: EngineDeps, emit: (event: EngineEvent) => void) {
  const file = deps.configFile ?? configPath()
  const workRoot = deps.workRoot ?? join(tmpdir(), 'transcriber')
  const store = deps.restored?.store
  const load = async () => {
    const config = await loadConfig(file)
    // whisper/ffmpeg are spawned by name; extend the minimal Finder PATH explicitly.
    process.env.PATH = searchPath(config, process.env.TRANSCRIBER_BASE_PATH ?? process.env.PATH)
    return config
  }
  const previews = deps.previews ?? join(workRoot, 'previews')
  // Without a store nothing refers to old listening copies: a crashed run may have left some behind, clear them.
  if (!store) void rm(previews, { recursive: true, force: true })

  const inProcess = !!deps.model || !!deps.split || deps.worker === false
  const supervisor = inProcess ? undefined : createSupervisor(deps.worker || selfCommand(['work']))
  let revision = store?.initial.revision ?? 0
  const notices = [...(deps.restored?.notices ?? [])]
  let serverInfo: () => Pick<ServerStatus, 'port' | 'clients' | 'idleExitAt'> = () => ({ port: null, clients: 0, idleExitAt: null })
  let stop: ((force: boolean) => void) | undefined
  /** Every change to shared state gets a revision, so clients can tell whether they have seen it. */
  const publish = (event: CoreEvent) => { if (event.type !== 'idle' && event.type !== 'notice') revision++; emit(event) }

  const queue = createQueue({
    loadConfig: load,
    transcribe: (step, config, path, speakers) => supervisor
      ? supervisor.run<{ output: string }>({ kind: 'transcribe', config, input: path, speakers, workRoot }, step.onStep ?? (() => {}))
      : transcribeRecording({ ...step, workRoot, model: deps.model }, config, path, speakers),
    split: async (id, input, onStep, signal) => {
      const previewDirectory = join(previews, id)
      const tracks = supervisor
        ? await supervisor.run<TrackPreview[]>({ kind: 'split', input, previewDirectory }, onStep, signal)
        : await (deps.split ?? splitForReview)({ previewDirectory, onStep }, input, signal)
      // The ticket is the only name a client needs to play a listening copy; paths are never taken from a request.
      return tracks.map(track => ({ ...track, ticket: randomBytes(18).toString('base64url') }))
    },
    dropPreviews: id => { void rm(join(previews, id), { recursive: true, force: true }) },
    stopWork: () => supervisor ? supervisor.stop('transcribe') : stopChildren(),
    onChange: item => publish({ type: 'item', item }),
    onRemove: ids => publish({ type: 'removed', ids }),
    onIdle: () => publish({ type: 'idle' }),
    initial: deps.restored?.items,
    persist: store ? items => store.set({ revision, items }) : undefined,
  })

  const invoke: Invoke = createInvoke({
    queue, configFile: file, load,
    roots: async () => {
      if (!deps.enforceRoots) return undefined
      const config = await loadConfig(file)
      return realRoots(config.allowedRoots ?? defaultRoots())
    },
    revision: () => revision,
    emit: publish,
    flush: async () => { await store?.flush() },
    status: () => ({
      version: VERSION, pid: process.pid, ...serverInfo(),
      activeJob: queue.items().find(i => i.status === 'processing')?.path ?? null,
      children: supervisor?.count ?? 0, notices: [...notices],
    }),
    get stop() { return stop },
  })

  /**
   * The stdio request shape: `{ id, op, input }`, or the older `{ id, type, ...input }` (see protocol.ts).
   * Resolves with the operation's value; an expected failure is thrown, so it can never be read as a value.
   */
  async function handle(raw: unknown): Promise<unknown> {
    const request = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    let name: string, input: unknown
    if (typeof request.op === 'string') { name = request.op; input = request.input }
    else {
      const { id: _id, type: legacy, ...rest } = request
      const mapped = typeof legacy === 'string' && Object.hasOwn(legacyCommands, legacy) ? legacyCommands[legacy] : undefined
      if (!mapped) throw new OperationFailure('invalid-input', 'invalid-command', 'Invalid command: expected { id, op, input } with a known operation')
      name = mapped; input = rest
    }
    const result = await invoke(name, input)
    if (!result.ok) throw new OperationFailure(result.failure.kind, result.failure.code, result.failure.message)
    return result.value
  }

  return {
    invoke, handle, queue, load, file,
    revision: () => revision,
    /** The file behind a listening-copy ticket, if that copy still belongs to a file in review. */
    previewPath: (ticket: string) => queue.items().flatMap(i => i.review?.tracks ?? []).find(track => track.ticket === ticket)?.path,
    /** The server tells the engine what only it knows (its port, its clients) and how to stop it. */
    attach(info: typeof serverInfo, stopServer: (force: boolean) => void) { serverInfo = info; stop = stopServer },
    previews: () => rm(previews, { recursive: true, force: true }),
    /**
     * Stops running work and waits until no worker process is left.
     * With a store, what is on disk is frozen first: a file that was running is found "processing" by the next start,
     * which reports it interrupted, never saved.
     */
    async shutdown() {
      await store?.freeze()
      if (supervisor) await supervisor.shutdown(); else stopChildren()
      if (!store) await rm(previews, { recursive: true, force: true })
    },
    workers: () => supervisor?.pids() ?? [],
  }
}
export type Engine = ReturnType<typeof createEngine>

/**
 * The durable engine the server runs: the queue is read from `home`, settled (see store.ts `recover`), and written back
 * after every change. Files that were approved before the restart continue by themselves.
 */
export async function openEngine(deps: Omit<EngineDeps, 'restored'> & { home?: string }, emit: (event: EngineEvent) => void) {
  const home = deps.home ?? dataDirectory()
  await mkdir(home, { recursive: true, mode: 0o700 })
  const store = await openStore(join(home, 'state.json'))
  const { items, interrupted } = await recover(store.initial.items)
  const notices = [...(store.notice ? [store.notice] : [])]
  if (interrupted.length) notices.push(`Interrupted by a restart, not transcribed: ${interrupted.map(i => i.name).join(', ')}. Retry them to run them again.`)
  const previews = deps.previews ?? join(home, 'previews')
  const workRoot = deps.workRoot ?? join(home, 'work')
  // Leftovers of jobs that no longer exist: scratch folders, hidden partial transcripts, listening copies of files no longer in review.
  await rm(workRoot, { recursive: true, force: true })
  await Promise.all(interrupted.map(item => sweepPartials(item.path)))
  const reviewing = new Set(items.filter(i => i.status === 'staged' && i.review).map(i => i.id))
  for (const name of await readdir(previews).catch(() => [] as string[])) if (!reviewing.has(name)) await rm(join(previews, name), { recursive: true, force: true })
  const engine = createEngine({ ...deps, workRoot, previews, enforceRoots: deps.enforceRoots ?? true, restored: { store, items, notices } }, emit)
  store.set({ revision: engine.revision(), items })
  await store.flush()
  engine.queue.resume()
  return engine
}

/**
 * In-process work only: ffmpeg/whisper are direct children of this process and outlive it unless stopped.
 * (Jobs run by the supervisor are stopped through their process group instead.)
 */
export function stopChildren() { spawnSync('/usr/bin/pkill', ['-TERM', '-P', String(process.pid)]) }

/**
 * The stdio adapter: NDJSON requests in, replies and events out. The engine lives exactly as long as stdin stays open,
 * and keeps nothing afterwards. Paths are taken as given: whoever starts this process already acts as the user.
 */
export async function serve(deps: EngineDeps, input: NodeJS.ReadableStream = process.stdin, write = (line: string) => { process.stdout.write(line) }) {
  const emit = (event: EngineEvent) => write(JSON.stringify(event) + '\n')
  const engine = createEngine(deps, emit)
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => { void engine.shutdown().finally(() => process.exit(143)) })
  let config: Config
  try { config = await engine.load() }
  catch (error) { emit({ type: 'reply', id: 'startup', ok: false, error: describe(error) }); config = (await import('./config.ts')).defaultConfig }
  emit({ type: 'ready', configPath: engine.file, config, items: engine.queue.items() })
  const lines = createInterface({ input })
  for await (const line of lines) {
    if (!line.trim()) continue
    let id = 'unknown'
    try {
      const raw = JSON.parse(line)
      id = typeof raw?.id === 'string' ? raw.id : id
      emit({ type: 'reply', id, ok: true, value: await engine.handle(raw) })
    } catch (error) { emit({ type: 'reply', id, ok: false, error: describe(error) }) }
  }
  // stdin closed: the client is gone. Stop in-flight work.
  await engine.shutdown()
  process.exit(0)
}

export function describe(error: unknown): { code: string; message: string; kind?: import('./contract.ts').FailureKind } {
  const failure = failureOf(error)
  if (failure) return { code: failure.code, message: failure.message, kind: failure.kind }
  if (error instanceof ConfigError || error instanceof RecordingError || error instanceof QueueError || error instanceof PathError) return { code: error.code, message: error.message }
  return { code: 'unexpected', message: error instanceof Error ? error.message : String(error) }
}
