import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Job, WorkerMessage } from './work.ts'

/** A worker's own failure, carrying the reason code it reported (e.g. "missing-track"). */
export class JobError extends Error { readonly code?: string; constructor(message: string, code?: string) { super(message); this.code = code } }

/**
 * Starts one worker process per job and makes sure none outlives its usefulness.
 * Each worker leads its own process group, so one signal reaches it and every ffmpeg/whisper it started,
 * including one spawned a moment after the signal was decided on.
 */
export function createSupervisor(command: readonly string[], options: { killAfterMs?: number; env?: () => NodeJS.ProcessEnv } = {}) {
  const active = new Map<ChildProcess, { kind: Job['kind']; exited: Promise<void>; kill?: ReturnType<typeof setTimeout> }>()
  const killAfter = options.killAfterMs ?? 3000

  function signalGroup(child: ChildProcess, signal: NodeJS.Signals) {
    if (child.pid === undefined) return
    try { process.kill(-child.pid, signal) } catch { /* the group is already gone */ }
  }
  /** Asks a worker's whole group to stop; insists if it has not gone after a few seconds. Safe to call repeatedly. */
  function stopOne(child: ChildProcess) {
    const entry = active.get(child)
    if (!entry) return
    signalGroup(child, 'SIGTERM')
    entry.kill ??= setTimeout(() => signalGroup(child, 'SIGKILL'), killAfter)
  }

  function run<T>(job: Job, onStep: (step: string) => void, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'))
      const child = spawn(command[0]!, command.slice(1), { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...(options.env?.() ?? process.env), TRANSCRIBER_WORK_GROUP: '1' } })
      const exited = Promise.withResolvers<void>()
      active.set(child, { kind: job.kind, exited: exited.promise })
      let outcome: WorkerMessage | undefined, stderr = ''
      child.stderr!.on('data', chunk => { stderr = (stderr + chunk).slice(-2000) })
      createInterface({ input: child.stdout! }).on('line', line => {
        let message: WorkerMessage
        try { message = JSON.parse(line) } catch { return }
        if (message.type === 'step') onStep(message.step)
        else outcome = message
      })
      const abort = () => stopOne(child)
      signal?.addEventListener('abort', abort, { once: true })
      child.once('error', error => { active.delete(child); exited.resolve(); reject(error) })
      child.once('close', (code, killedBy) => {
        signal?.removeEventListener('abort', abort)
        const entry = active.get(child)
        if (entry?.kill) clearTimeout(entry.kill)
        // The worker is gone; anything it left in its group has no one to report to.
        signalGroup(child, 'SIGKILL')
        active.delete(child); exited.resolve()
        if (signal?.aborted) reject(new DOMException('aborted', 'AbortError'))
        else if (outcome?.type === 'done') resolve(outcome.value as T)
        else if (outcome?.type === 'failed') reject(new JobError(outcome.error.message, outcome.error.code))
        else reject(new JobError(`process failed (${killedBy ?? code}): worker\n${stderr}`.trim()))
      })
      // The job, and then silence: the pipe stays open so the worker can tell when this process dies.
      child.stdin!.on('error', () => {})
      child.stdin!.write(JSON.stringify(job) + '\n')
    })
  }

  return {
    run,
    /** Stops running workers (of one kind, or all) and their children. Called repeatedly by the queue until the job settles. */
    stop(kind?: Job['kind']) { for (const [child, entry] of active) if (!kind || entry.kind === kind) stopOne(child) },
    /** Stops everything and resolves once every worker has really exited. */
    async shutdown() { for (const child of active.keys()) stopOne(child); await Promise.all([...active.values()].map(entry => entry.exited)) },
    /** Worker processes alive right now. */
    get count() { return active.size },
    pids: () => [...active.keys()].map(child => child.pid).filter((pid): pid is number => pid !== undefined),
  }
}
export type Supervisor = ReturnType<typeof createSupervisor>
