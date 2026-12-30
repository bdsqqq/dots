/**
 * Handlers for the operations declared in contract.ts, and the one place they are invoked from.
 * Node only. Every interface (direct call, CLI, stdio, HTTP, MCP) reaches a handler through `invoke`,
 * so input validation and failure classification cannot be skipped by choosing a different door.
 */
import { access } from 'node:fs/promises'
import { type } from 'arktype'
import { contracts, isOpName, type Config, type EngineEvent, type Failure, type FailureKind, type Input, type Invoke, type OpName, type Output, type ServerStatus } from './contract.ts'
import { ConfigError, loadConfig, saveConfig } from './config.ts'
import { preflight } from './preflight.ts'
import { QueueError, type createQueue } from './queue.ts'
import { listDirectory, PathError, resolveInside } from './roots.ts'

/** An expected failure raised by a handler. */
export class OperationFailure extends Error {
  readonly kind: FailureKind; readonly code: string
  constructor(kind: FailureKind, code: string, message: string) { super(message); this.kind = kind; this.code = code }
}

/** Everything a handler may touch is listed here; nothing is read from argv, a request, or process globals. */
export type OperationDeps = {
  queue: ReturnType<typeof createQueue>
  configFile: string
  /** The settings, with the tool search path applied to this process. */
  load: () => Promise<Config>
  /** The real folders paths must be inside, or undefined when the caller is trusted with any path. */
  roots: () => Promise<readonly string[] | undefined>
  revision: () => number
  emit: (event: EngineEvent) => void
  /** Resolves once the state produced so far is on disk. */
  flush: () => Promise<void>
  status: () => ServerStatus
  /** Absent when there is no server to stop. */
  stop?: (force: boolean) => void
}

type Handlers = { [K in OpName]: (input: Input<K>) => Output<K> | Promise<Output<K>> }

function handlers(deps: OperationDeps): Handlers {
  const { queue } = deps
  return {
    'queue.list': () => ({ revision: deps.revision(), items: queue.items() }),
    'queue.add': async input => {
      const roots = await deps.roots()
      // The setting decides unless the caller is explicit. Review is the default: nothing runs until asked.
      const mode = input.mode ?? ((await loadConfig(deps.configFile)).onDrop === 'immediate' ? 'run' : 'review')
      // Every path is judged before any is added: a refused path adds nothing.
      const paths = roots ? await Promise.all(input.paths.map(path => resolveInside(roots, path))) : input.paths
      return queue.add(paths, mode === 'review' ? 'split' : undefined)
    },
    'queue.advance': input => {
      if (input.names) queue.setNames(input.itemId, input.names)
      return queue.advance(input.itemId)
    },
    'queue.setNames': input => queue.setNames(input.itemId, input.names),
    'queue.play': input => queue.play(input.names),
    'queue.cancel': input => queue.cancel(input.itemId),
    'queue.cancelAll': () => queue.cancelAll(),
    'queue.retry': input => queue.retry(input.itemId),
    'queue.remove': input => queue.remove(input.itemId),
    'queue.clearFinished': () => queue.clearFinished(),
    'queue.refresh': async () => {
      // The list describes transcripts that exist. One the user deleted is not worth showing.
      const saved = queue.items().filter(i => i.status === 'saved' && i.output)
      const present = await Promise.all(saved.map(i => access(i.output!).then(() => true, () => false)))
      return queue.dropFinished(saved.filter((_, n) => !present[n]).map(i => i.id))
    },
    'config.get': async () => ({ path: deps.configFile, config: await loadConfig(deps.configFile) }),
    'config.save': async input => {
      let config: Config
      // Here a rejected config is the caller's input, not a broken installation.
      try { config = await saveConfig(input.config, deps.configFile) }
      catch (error) { if (error instanceof ConfigError) throw new OperationFailure('invalid-input', error.code, error.message); throw error }
      deps.emit({ type: 'config', path: deps.configFile, config })
      return { path: deps.configFile, config }
    },
    'setup.check': async () => preflight(await deps.load()),
    'paths.list': async input => {
      const roots = await deps.roots()
      if (!roots) throw new OperationFailure('unavailable', 'no-path-policy', 'Listing folders needs the server.')
      return listDirectory(roots, input.directory)
    },
    'server.status': () => deps.status(),
    'server.stop': input => {
      if (!deps.stop) throw new OperationFailure('unavailable', 'no-server', 'There is no server to stop.')
      if (!input.force && (queue.busy || queue.splitting)) throw new OperationFailure('conflict', 'busy', 'A file is being processed. Cancel it first, or stop with force; the queue is kept either way.')
      deps.stop(!!input.force)
      return { stopping: true }
    },
  }
}

const queueKinds: Record<QueueError['code'], FailureKind> = {
  'not-found': 'not-found', 'invalid-names': 'invalid-input',
  'not-cancellable': 'conflict', 'not-removable': 'conflict', 'not-advanceable': 'conflict', 'not-retryable': 'conflict', busy: 'conflict', 'no-names': 'conflict',
}

/** Classifies an expected failure. Anything unrecognized is NOT a failure result: it stays an exception. */
export function failureOf(error: unknown): Failure | undefined {
  if (error instanceof OperationFailure || error instanceof PathError) return { kind: error.kind, code: error.code, message: error.message }
  if (error instanceof QueueError) return { kind: queueKinds[error.code], code: error.code, message: error.message }
  // Settings on disk that cannot be read: the caller sent nothing wrong, the engine cannot proceed.
  if (error instanceof ConfigError) return { kind: 'unavailable', code: error.code, message: error.message }
  return undefined
}

/** The callable boundary. Untrusted input is validated here, on every path, before a handler sees it. */
export function createInvoke(deps: OperationDeps): Invoke {
  const table = handlers(deps) as Record<OpName, (input: never) => unknown>
  return async (name, raw) => {
    if (!isOpName(name)) return { ok: false, failure: { kind: 'not-found', code: 'unknown-operation', message: 'No such operation: ' + name } }
    const contract = contracts[name]
    const input = contract.input(raw ?? {})
    if (input instanceof type.errors) return { ok: false, failure: { kind: 'invalid-input', code: ('invalidCode' in contract && contract.invalidCode) || 'invalid-input', message: input.summary } }
    try {
      const value = await table[name](input as never)
      // Accepted is not yet kept: answer only once the change would survive a restart.
      if (contract.effect !== 'read') await deps.flush()
      return { ok: true, value }
    } catch (error) {
      const failure = failureOf(error)
      if (!failure) throw error
      return { ok: false, failure }
    }
  }
}
