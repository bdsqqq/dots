/** Shared by the tests only: synthetic recordings, stand-in recognition tools, and clients for each interface. */
import { setTimeout as sleep } from 'node:timers/promises'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import { defaultConfig } from './config.ts'
import type { Config, Invoke, QueueItem, Result } from './contract.ts'
import { readServerFile, type ServerFile } from './server.ts'

export const cli = join(import.meta.dirname, 'cli.ts')

/** Synthetic OBS layout: 0 mixed, 1 mic, 2 desktop. Tones, never speech. */
export function makeRecording(path: string, seconds = 2) {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...[300, 500, 700].flatMap(f => ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${seconds}`]),
    '-map', '0:a', '-map', '1:a', '-map', '2:a', '-c:a', 'pcm_s16le', '-metadata:s:a:0', 'title=mixed', '-metadata:s:a:1', 'title=my mic', '-metadata:s:a:2', 'title=desktop audio', path])
}

/**
 * Stand-ins for whisper-cli and whisper-vad-speech-segments, so the real pipeline runs (real ffmpeg, real worker
 * process, real process groups) without any model. Each records its pid in <control>/<tool>.pids, and waits while
 * <control>/hold-<tool> exists, which is how a test keeps a job "running" for as long as it needs.
 */
export async function makeStubTools(directory: string) {
  const bin = join(directory, 'bin'), control = join(directory, 'control')
  await mkdir(bin, { recursive: true }); await mkdir(control, { recursive: true })
  const script = (tool: string, body: string) => `#!/usr/bin/env bash\necho $$ >> "${control}/${tool}.pids"\nwhile [ -e "${control}/hold-${tool}" ]; do sleep 0.05; done\n${body}\n`
  await writeFile(join(bin, 'whisper-vad-speech-segments'), script('vad', 'echo "VAD segment 0: start = 0.10, end = 1.50"\necho "Final speech segments after filtering: 1"'))
  await writeFile(join(bin, 'whisper-cli'), script('whisper', `seen=0
for a in "$@"; do
  if [ $seen = 1 ]; then printf '{"transcription":[{"text":" stub words","offsets":{"from":100,"to":900}}]}' > "$a.json"; fi
  if [ "$a" = "-f" ]; then seen=1; fi
done
exit 0`))
  for (const tool of ['whisper-vad-speech-segments', 'whisper-cli']) await chmod(join(bin, tool), 0o755)
  const pids = async (tool: 'vad' | 'whisper') => (await readFile(join(control, tool + '.pids'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number)
  return {
    bin, control, pids,
    /** PATH with the stand-ins first, so they are found before any real tool. */
    path: [bin, process.env.PATH].join(delimiter),
    hold: (tool: 'vad' | 'whisper') => writeFile(join(control, 'hold-' + tool), ''),
    release: (tool: 'vad' | 'whisper') => rm(join(control, 'hold-' + tool), { force: true }),
  }
}
export type Stubs = Awaited<ReturnType<typeof makeStubTools>>

export const testConfig = (patch: Partial<Config> = {}) => ({ ...defaultConfig, toolDirectories: [], ...patch }) as Config

export const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
/** pid, ppid and process group of every process, from `ps` (the same on macOS and linux; pgrep is not everywhere). */
const processTable = () => { try { return execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n').map(line => line.trim().split(/\s+/).map(Number) as [number, number, number]) } catch { return [] } }
export const childrenOf = (pid: number) => processTable().filter(([, ppid]) => ppid === pid).map(([child]) => child)
export const groupOf = (pgid: number) => processTable().filter(([, , group]) => group === pgid).map(([member]) => member)
/** Every process below `pid`, however deep. */
export function descendants(pid: number): number[] { return childrenOf(pid).flatMap(child => [child, ...descendants(child)]) }

export async function until<T>(read: () => T | undefined | false | Promise<T | undefined | false>, what: string, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const value = await read(); if (value) return value }
  throw Error('timed out waiting for ' + what)
}

export const env = (home: string, stubs?: Stubs, extra: Record<string, string> = {}) => ({
  ...process.env, TRANSCRIBER_HOME: home, TRANSCRIBER_CONFIG: join(home, 'config.json'), TRANSCRIBER_WORK_ROOT: join(home, 'serve-work'),
  ...(stubs ? { TRANSCRIBER_BASE_PATH: stubs.path } : {}), ...extra,
})

/** Starts a real `transcriber server` process on a free port and waits until it answers. */
export async function startServer(home: string, stubs?: Stubs, options: { idleExit?: number; args?: string[] } = {}) {
  await mkdir(home, { recursive: true })
  const child = spawn(process.execPath, [cli, 'server', '--port', '0', '--idle-exit', String(options.idleExit ?? 0), ...(options.args ?? [])], { env: env(home, stubs), stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr!.on('data', chunk => { stderr += chunk })
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  const record = await until(async () => { const r = await readServerFile(home); return r?.pid === child.pid ? r : undefined }, 'the server to start\n' + stderr)
  started.add(child)
  void exited.then(() => started.delete(child))
  return { child, pid: child.pid!, record, exited, stderr: () => stderr }
}
const started = new Set<ChildProcess>()
/** A test that fails half way must not leave its server behind: call from afterAll. */
export function stopStartedServers() { for (const child of started) child.kill('SIGKILL') }

/** Requests and replies matched by id over a child's stdio, one JSON value per line. */
export function lineClient(child: ChildProcess) {
  const waiting = new Map<string, (message: Record<string, unknown>) => void>()
  const others: Record<string, unknown>[] = []
  createInterface({ input: child.stdout! }).on('line', line => {
    const message = JSON.parse(line) as Record<string, unknown>
    const id = message.id === undefined ? undefined : String(message.id)
    const resolve = id === undefined || message.type === 'ready' ? undefined : waiting.get(id)
    if (resolve) { waiting.delete(id!); resolve(message) } else others.push(message)
  })
  let next = 0
  return {
    others,
    request(body: Record<string, unknown>) {
      const id = String(++next)
      return new Promise<Record<string, unknown>>(resolve => { waiting.set(id, resolve); child.stdin!.write(JSON.stringify({ ...body, id }) + '\n') })
    },
    notify(body: Record<string, unknown> | string) { child.stdin!.write((typeof body === 'string' ? body : JSON.stringify(body)) + '\n') },
    async close() { child.stdin!.end(); await new Promise(resolve => child.exitCode !== null ? resolve(0) : child.once('exit', resolve)) },
  }
}

/** `transcriber serve` as an Invoke: the stdio adapter. */
export function stdioInvoke(client: ReturnType<typeof lineClient>): Invoke {
  return async (op, input) => {
    const reply = await client.request({ op, input }) as { ok: boolean; value?: unknown; error?: { kind?: string; code: string; message: string } }
    if (reply.ok) return { ok: true, value: reply.value }
    if (!reply.error?.kind) throw Error(reply.error?.message ?? 'unexpected')
    return { ok: false, failure: { kind: reply.error.kind, code: reply.error.code, message: reply.error.message } } as Result
  }
}

/** `transcriber mcp` as an Invoke: the agent-tool adapter. */
export function mcpInvoke(client: ReturnType<typeof lineClient>): Invoke {
  return async (op, input) => {
    const reply = await client.request({ jsonrpc: '2.0', method: 'tools/call', params: { name: op.replace(/\./g, '_'), arguments: input } }) as
      { result?: { isError: boolean; structuredContent: Result & { unexpected?: { message: string } } }; error?: { code: number; message: string } }
    // An unknown tool is a protocol error in MCP; it is the same "no such operation" outcome.
    if (reply.error) return { ok: false, failure: { kind: 'not-found', code: 'unknown-operation', message: reply.error.message } }
    const body = reply.result!.structuredContent
    if (body.unexpected) throw Error(body.unexpected.message)
    if (body.ok !== !reply.result!.isError) throw Error('isError disagrees with the structured result')
    return body
  }
}

export const itemsOf = async (invoke: Invoke) => {
  const result = await invoke('queue.list', {}) as Result<{ items: QueueItem[] }>
  if (!result.ok) throw Error(result.failure.message)
  return result.value.items
}
export type { ServerFile }
