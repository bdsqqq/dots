/**
 * `transcriber work`: one job, then exit. The server starts this only when there is something to do,
 * so ffmpeg, whisper and the loaded model exist only for the length of a job and the server itself stays small.
 *
 * stdin: one JSON line (the job), then nothing. stdin closing means the server is gone: stop and exit.
 * stdout: NDJSON `{type:'step'}` lines, then exactly one `{type:'done'}` or `{type:'failed'}`.
 */
import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Config, SpeakerTrack } from './contract.ts'
import { splitForReview } from './split.ts'
import { transcribeRecording } from './transcribe.ts'

export type Job =
  | { kind: 'transcribe'; config: Config; input: string; speakers?: readonly SpeakerTrack[]; workRoot: string }
  | { kind: 'split'; input: string; previewDirectory: string }
export type WorkerMessage =
  | { type: 'step'; step: string }
  | { type: 'done'; value: unknown }
  | { type: 'failed'; error: { code?: string; message: string } }

/**
 * Stops everything this worker started. Under the supervisor the worker leads its own process group,
 * so the whole group is signalled (a tool's own children included); run by hand, only direct children are.
 */
function stopChildren() {
  spawnSync('/usr/bin/pkill', ['-TERM', '-P', String(process.pid)])
  if (process.env.TRANSCRIBER_WORK_GROUP === '1') { try { process.kill(-process.pid, 'SIGTERM') } catch { /* nothing left */ } }
}

export async function work(input: NodeJS.ReadableStream = process.stdin, write = (line: string) => { process.stdout.write(line) }) {
  const send = (message: WorkerMessage) => write(JSON.stringify(message) + '\n')
  const abort = new AbortController()
  let finished = false
  let stopping = false
  const stop = (status: number) => { if (stopping) return; stopping = true; abort.abort(); stopChildren(); process.exit(status) }
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => stop(143))
  const lines = createInterface({ input })
  const first = Promise.withResolvers<string | undefined>()
  lines.once('line', line => first.resolve(line))
  // The server holds the other end open for as long as it lives, so this also covers a server that was killed outright.
  lines.once('close', () => { first.resolve(undefined); if (!finished) stop(1) })
  const line = await first.promise
  if (line === undefined) return
  try {
    const job = JSON.parse(line) as Job
    const onStep = (step: string) => send({ type: 'step', step })
    const value = job.kind === 'transcribe'
      ? await transcribeRecording({ workRoot: job.workRoot, onStep }, job.config, job.input, job.speakers)
      : await splitForReview({ previewDirectory: job.previewDirectory, onStep }, job.input, abort.signal)
    finished = true
    send({ type: 'done', value })
  } catch (error) {
    finished = true
    const code = (error as { code?: unknown })?.code
    send({ type: 'failed', error: { ...(typeof code === 'string' ? { code } : {}), message: error instanceof Error ? error.message : String(error) } })
  }
  process.exitCode = 0
  lines.close()
  // Give stdout a turn to drain before the process ends.
  await new Promise(resolve => process.stdout.write('', resolve))
  process.exit(0)
}
