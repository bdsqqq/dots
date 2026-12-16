/**
 * `transcriber server`: the one long-lived process, and it is small. It holds the queue, answers clients,
 * and starts a worker only while there is a file to split or transcribe. No client owns its lifetime:
 * it is started by whoever needs it first and exits by itself once nobody does.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDirectory } from './config.ts'
import { openEngine, type EngineDeps } from './engine.ts'
import { startHttp, type Http } from './http.ts'
import { VERSION } from './version.ts'

export type ServerFile = { pid: number; port: number; token: string; version: string; startedAt: string }
export const serverFile = (home = dataDirectory()) => join(home, 'server.json')
export const lockFile = (home = dataDirectory()) => join(home, 'server.lock')
export const logFile = (home = dataDirectory()) => join(home, 'server.log')
export const defaultPort = 47823
export const defaultIdleExitSeconds = 600

export class AlreadyRunning extends Error { readonly pid: number; constructor(pid: number) { super(`A Transcriber server is already running (pid ${pid}).`); this.pid = pid } }

export const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' } }

export async function readServerFile(home = dataDirectory()): Promise<ServerFile | undefined> {
  try {
    const value = JSON.parse(await readFile(serverFile(home), 'utf8')) as ServerFile
    return typeof value?.pid === 'number' && typeof value.port === 'number' && typeof value.token === 'string' ? value : undefined
  } catch { return undefined }
}

/** One server per data folder: two would each believe they own the queue file. */
async function acquireLock(home: string) {
  const file = lockFile(home)
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await writeFile(file, String(process.pid), { flag: 'wx', mode: 0o600 }); return }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const pid = Number(await readFile(file, 'utf8').catch(() => ''))
    const age = Date.now() - ((await stat(file).catch(() => undefined))?.mtimeMs ?? 0)
    const recorded = await readServerFile(home)
    // A live holder is believed while it is starting (young lock) or is the server on record.
    // Otherwise the pid was reused by something unrelated after a crash: the lock is stale.
    if (pid && pid !== process.pid && alive(pid) && (age < 15_000 || recorded?.pid === pid)) throw new AlreadyRunning(pid)
    await rm(file, { force: true })
  }
  throw Error('Could not take the server lock: ' + file)
}

export type ServerOptions = Pick<EngineDeps, 'model' | 'split' | 'worker' | 'configFile'> & {
  home?: string
  port?: number
  /** Seconds with nothing to do and nobody watching before the server exits. 0 keeps it running. */
  idleExitSeconds?: number
  devOrigin?: string
  webDirectory?: string
  /** Tests run the server inside the test process and must not have it exit that process. */
  exit?: (code: number) => void
}

export async function runServer(options: ServerOptions = {}) {
  const home = options.home ?? dataDirectory()
  await mkdir(home, { recursive: true, mode: 0o700 })
  await acquireLock(home)
  const exit = options.exit ?? (code => process.exit(code))
  const idleSeconds = options.idleExitSeconds ?? defaultIdleExitSeconds
  let http: Http | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined, idleExitAt: string | null = null
  let recheck: ReturnType<typeof setTimeout> | undefined
  let stopping: Promise<void> | undefined

  const engine = await openEngine({ ...options, home }, event => {
    if (event.type !== 'reply' && event.type !== 'ready') http?.broadcast(event)
    touch()
  }).catch(async error => { await rm(lockFile(home), { force: true }); throw error })

  /** Needed: a file is waiting its turn or being worked on, or a window is open. Files waiting for review do not count: they are on disk. */
  const needed = () => (http?.clients() ?? 0) > 0 || engine.queue.busy || engine.queue.splitting
    || engine.queue.items().some(item => item.status === 'queued' || item.status === 'processing')
  function evaluate() {
    recheck = undefined
    if (stopping) return
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined }
    idleExitAt = null
    if (!idleSeconds || needed()) return
    idleExitAt = new Date(Date.now() + idleSeconds * 1000).toISOString()
    idleTimer = setTimeout(() => { if (needed()) evaluate(); else void shutdown() }, idleSeconds * 1000)
  }
  /** Something happened: start the idle count again. Deferred a moment so the queue has settled into its new state. */
  function touch() { recheck ??= setTimeout(evaluate, 50) }

  async function shutdown() {
    stopping ??= (async () => {
      if (idleTimer) clearTimeout(idleTimer)
      if (recheck) clearTimeout(recheck)
      // Freeze what is on disk, stop the worker and everything it started, and only then give up the address.
      await engine.shutdown()
      await http?.stop()
      if ((await readServerFile(home))?.pid === process.pid) await rm(serverFile(home), { force: true })
      await rm(lockFile(home), { force: true })
      exit(0)
    })()
    return stopping
  }

  const token = randomBytes(32).toString('base64url')
  try { http = await startHttp({ engine, token, port: options.port ?? defaultPort, devOrigin: options.devOrigin, webDirectory: options.webDirectory, onActivity: touch }) }
  catch (error) { await rm(lockFile(home), { force: true }); throw error }
  engine.attach(() => ({ port: http!.port, clients: http!.clients(), idleExitAt }), () => { setTimeout(() => void shutdown(), 50) })
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => void shutdown())

  const record: ServerFile = { pid: process.pid, port: http.port, token, version: VERSION, startedAt: new Date().toISOString() }
  const staged = serverFile(home) + '.' + process.pid + '.tmp'
  await writeFile(staged, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 })
  await rename(staged, serverFile(home))
  evaluate()
  return { ...record, engine, shutdown }
}
