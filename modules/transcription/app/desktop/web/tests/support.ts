// Each test gets a real `transcriber server` process with its own data folder, synthetic recordings and stand-in
// recognition tools (no model is ever loaded), serving the built page. Nothing is mocked except where a test says so.
import { test as base, expect, type Page } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, '..', '..')
const cli = join(desktop, 'core', 'cli.ts')
export const webDirectory = join(desktop, 'web', 'dist-test')

type World = { root: string; home: string; recordings: string; control: string; path: string; config: Record<string, unknown> }
type Running = { child: ChildProcess; port: number; token: string; url: string }
export type QueueItem = { id: string; name: string; path: string; status: string; next?: string; error?: string; output?: string; review?: { names: { track: number; name: string }[]; tracks: { index: number; ticket?: string }[] } }

export class TestApp {
  running!: Running
  readonly world: World
  constructor(world: World) { this.world = world }
  get recordings() { return this.world.recordings }
  recording(name: string) { return join(this.world.recordings, name) }
  transcript(name: string) { return join(this.world.recordings, name.replace(/\.mkv$/, '.md')) }

  async start() {
    const child = spawn(process.execPath, [cli, 'server', '--port', '0', '--idle-exit', '0', '--web', webDirectory], {
      env: { ...process.env, TRANSCRIBER_HOME: this.world.home, TRANSCRIBER_CONFIG: join(this.world.home, 'config.json'), TRANSCRIBER_BASE_PATH: this.world.path }, stdio: 'ignore',
    })
    const file = join(this.world.home, 'server.json')
    for (let i = 0; i < 400; i++) {
      await new Promise(resolve => setTimeout(resolve, 25))
      if (!existsSync(file)) continue
      try { const record = JSON.parse(readFileSync(file, 'utf8')); if (record.pid === child.pid) { this.running = { child, port: record.port, token: record.token, url: `http://127.0.0.1:${record.port}` }; return } } catch { /* being written */ }
    }
    child.kill('SIGKILL'); throw Error('the server did not start')
  }
  async stop(signal: NodeJS.Signals = 'SIGTERM') {
    const { child } = this.running
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise(resolve => child.once('exit', resolve))
    child.kill(signal); await exited
  }
  /** The address the app or `transcriber open` would open: the key rides in the fragment. */
  get link() { return `${this.running.url}/#token=${this.running.token}` }
  async open(page: Page, hash = '') {
    await page.goto(this.link + (hash ? '&' + hash : ''))
    await expect(page.locator('[data-action="add"]')).toBeVisible()
  }

  /** The same operations the page calls, for arranging state and checking what the server really holds. */
  async call<T = unknown>(op: string, input: unknown = {}): Promise<T> {
    const response = await fetch(`${this.running.url}/api/op/${op}`, { method: 'POST', headers: { authorization: 'Bearer ' + this.running.token, 'content-type': 'application/json' }, body: JSON.stringify(input) })
    const body = await response.json() as { ok: boolean; value?: T; failure?: { message: string } }
    if (!body.ok) throw Error(`${op}: ${body.failure?.message ?? response.status}`)
    return body.value as T
  }
  async items() { return (await this.call<{ items: QueueItem[] }>('queue.list')).items }
  async add(names: string[], mode?: 'review' | 'run') { return this.call<QueueItem[]>('queue.add', { paths: names.map(name => this.recording(name)), ...(mode ? { mode } : {}) }) }
  /** Adds a file and splits it, so it is waiting in review with its three tracks. */
  async reviewed(name: string) {
    const [item] = await this.add([name])
    await this.call('queue.advance', { itemId: item!.id })
    await expect.poll(async () => (await this.items()).find(i => i.id === item!.id)?.review?.tracks.length).toBe(3)
    return item!.id
  }
  /** Keeps recognition "running" until released, so a file can be observed mid-transcription. */
  hold(tool: 'whisper' | 'vad' = 'whisper') { writeFileSync(join(this.world.control, 'hold-' + tool), '') }
  release(tool: 'whisper' | 'vad' = 'whisper') { try { unlinkSync(join(this.world.control, 'hold-' + tool)) } catch { /* not held */ } }
  config() { return this.call<{ config: Record<string, any> }>('config.get').then(result => result.config) }
}

export const test = base.extend<{ app: TestApp }>({
  app: async ({}, use) => {
    const directory = mkdtempSync(join(tmpdir(), 'transcriber-web-'))
    const world = JSON.parse(execFileSync(process.execPath, [join(here, 'prepare.ts'), directory, 'alpha.mkv', 'beta.mkv', 'gamma.mkv'], { encoding: 'utf8' })) as World
    const app = new TestApp(world)
    await app.start()
    try { await use(app) }
    finally {
      app.release('whisper'); app.release('vad')
      await app.stop('SIGKILL')
      rmSync(directory, { recursive: true, force: true })
    }
  },
})
export { expect }

export const row = (page: Page, name: string) => page.locator('.row', { has: page.locator('.row-name', { hasText: name }) })
/** No request to the API may leave a page that was given its data. */
export function watchApi(page: Page) {
  const seen: string[] = []
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) seen.push(request.method() + ' ' + new URL(request.url()).pathname) })
  return seen
}
