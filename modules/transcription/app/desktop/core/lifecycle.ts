/** Finding, starting and stopping the server. Every client goes through `ensureServer`; none of them owns the server. */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { closeSync, openSync } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { dataDirectory } from './config.ts'
import { call, type ServerStatus } from './contract.ts'
import { httpInvoke } from './client.ts'
import { alive, logFile, readServerFile, serverFile, type ServerFile } from './server.ts'
import { selfCommand } from './self.ts'
import { VERSION } from './version.ts'

export type Ensured = ServerFile & { started: boolean; notice?: string }

/** The running server's status, or undefined when the record is stale or nothing answers. */
export async function probe(record: ServerFile | undefined): Promise<ServerStatus | undefined> {
  if (!record || !alive(record.pid)) return undefined
  // A server that does not answer within two seconds is treated as absent. The timer must not outlive the answer.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([call(httpInvoke(record), 'server.status', {}), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 2000) })])
    return result?.ok && result.value.pid === record.pid ? result.value : undefined
  } catch { return undefined } finally { clearTimeout(timer) }
}

async function waitFor<T>(read: () => Promise<T | undefined>, ms: number): Promise<T | undefined> {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(50)) { const value = await read(); if (value !== undefined) return value }
  return undefined
}

/**
 * Returns a running server, starting one if there is none. Safe to call from several clients at once:
 * a second server refuses to start (the lock), and both callers find the first one.
 */
export async function ensureServer(options: {
  home?: string; env?: NodeJS.ProcessEnv; command?: readonly string[]
  /** The build asking. A running server from another build is replaced once that loses nothing in flight. */
  version?: string
} = {}): Promise<Ensured> {
  const home = options.home ?? dataDirectory()
  let record = await readServerFile(home)
  const status = await probe(record)
  if (record && status) {
    if (status.version === (options.version ?? VERSION)) return { ...record, started: false }
    // An older build is replaced only when that loses nothing in flight.
    if (status.activeJob || status.children > 0) return { ...record, started: false, notice: `A server from another build (${status.version}) is still working; it will be replaced once it is idle.` }
    const stopped = await stopServer({ home })
    // It became busy in the meantime: keep using it rather than lose that work.
    if (!stopped.stopped) return { ...record, started: false, notice: `A server from another build (${status.version}) is still working; it will be replaced once it is idle.` }
  }
  await mkdir(home, { recursive: true, mode: 0o700 })
  if (((await stat(logFile(home)).catch(() => undefined))?.size ?? 0) > 1_000_000) await rm(logFile(home), { force: true })
  const log = openSync(logFile(home), 'a', 0o600)
  const command = options.command ?? selfCommand(['server'])
  // Detached, in its own session, with no pipe back to this process: it must outlive whoever started it.
  const child = spawn(command[0]!, command.slice(1), { detached: true, stdio: ['ignore', log, log], env: { ...(options.env ?? process.env), TRANSCRIBER_HOME: home } })
  closeSync(log)
  child.unref()
  // If ours gives up because another start won the lock, the winner's record is the one found here.
  const found = await waitFor(async () => {
    record = await readServerFile(home)
    return (await probe(record)) ? record : undefined
  }, 15_000)
  if (!found) throw Error(`The server did not start. See ${logFile(home)}.`)
  return { ...found, started: found.pid === child.pid }
}

/** Asks the server to stop and waits until its process is gone. Returns false when it refused (a file is running and `force` is not set). */
export async function stopServer(options: { home?: string; force?: boolean } = {}): Promise<{ stopped: boolean; reason?: string }> {
  const home = options.home ?? dataDirectory()
  const record = await readServerFile(home)
  if (!record || !(await probe(record))) { await rm(serverFile(home), { force: true }); return { stopped: true, reason: 'not running' } }
  const result = await call(httpInvoke(record), 'server.stop', { force: !!options.force })
  if (!result.ok) return { stopped: false, reason: result.failure.message }
  const gone = await waitFor(async () => alive(record.pid) ? undefined : true, 15_000)
  if (!gone) return { stopped: false, reason: `The server (pid ${record.pid}) did not exit.` }
  return { stopped: true }
}
