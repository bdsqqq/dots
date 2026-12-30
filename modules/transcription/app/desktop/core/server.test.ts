// The server as a real process: durability across a kill, cancellation, idleness, security, many clients, lifecycle.
// Synthetic recordings and stand-in recognition tools only; no model is ever loaded.
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import type { Invoke, QueueItem, StreamEvent } from './contract.ts'
import { httpInvoke, streamEvents } from './client.ts'
import { ensureServer, probe, stopServer } from './lifecycle.ts'
import { listDirectory, realRoots, resolveInside } from './roots.ts'
import { readServerFile } from './server.ts'
import { openStore, recover } from './store.ts'
import { createSupervisor } from './supervisor.ts'
import { alive, cli, descendants, env, groupOf, itemsOf, makeRecording, makeStubTools, startServer, stopStartedServers, testConfig, until } from './testing.ts'

let root: string
beforeAll(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'transcriber-server-'))) })
afterAll(async () => { stopStartedServers(); await rm(root, { recursive: true, force: true }) })

async function place(name: string) {
  const dir = join(root, name), home = join(dir, 'home')
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'config.json'), JSON.stringify(testConfig({ allowedRoots: [dir] })))
  return { dir, home, stubs: await makeStubTools(join(dir, 'stubs')) }
}
const ok = async <T,>(invoke: Invoke, op: string, input: unknown = {}) => {
  const result = await invoke(op, input)
  if (!result.ok) throw Error(`${op}: ${result.failure.kind}/${result.failure.code}: ${result.failure.message}`)
  return result.value as T
}
const stop = async (server: Awaited<ReturnType<typeof startServer>>) => { server.child.kill('SIGTERM'); await server.exited }
/**
 * CPU seconds used so far by `pid`, or undefined where nothing may read it: macOS's setuid /bin/ps is the only
 * reader there (nixpkgs' ps lacks the entitlement), and nix builds on darwin may not run it. Linux reads /proc.
 */
const cpuSeconds = (pid: number): number | undefined => {
  if (process.platform !== 'darwin') {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')
    return (Number(stat[11]) + Number(stat[12])) / 100
  }
  const out = spawnSync('/bin/ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' })
  if (out.status !== 0 || !out.stdout) return undefined
  return out.stdout.trim().split(':').map(Number).reduce((total, part) => total * 60 + part, 0)
}

test('killing the server mid-queue loses nothing: names and tracks survive, queued files resume, the running file is interrupted (never saved) and can be retried', async () => {
  const { dir, home, stubs } = await place('durable')
  const paths = ['reviewed', 'running', 'waiting', 'untouched'].map(name => join(dir, name + '.mkv'))
  for (const path of paths) makeRecording(path, 1)
  const [reviewedPath, runningPath, waitingPath, untouchedPath] = paths as [string, string, string, string]

  let server = await startServer(home, stubs)
  let invoke = httpInvoke(server.record)
  const added = await ok<QueueItem[]>(invoke, 'queue.add', { paths: [reviewedPath, untouchedPath] })
  const reviewedId = added[0]!.id
  await ok(invoke, 'queue.advance', { itemId: reviewedId })
  const split = await until(async () => (await itemsOf(invoke)).find(i => i.id === reviewedId && i.review), 'the split')
  await ok(invoke, 'queue.setNames', { itemId: reviewedId, names: [{ track: 1, name: 'Watts' }, { track: 2, name: 'Alan' }] })
  // two files approved to run: the first is held inside recognition, the second waits its turn
  await stubs.hold('whisper')
  await ok(invoke, 'queue.add', { paths: [runningPath, waitingPath], mode: 'run' })
  const whisper = await until(async () => (await stubs.pids('whisper'))[0], 'recognition to start')
  const workers = descendants(server.pid)
  expect(workers.length).toBeGreaterThan(0)
  expect((await itemsOf(invoke)).map(i => [i.name, i.status])).toEqual([['reviewed.mkv', 'staged'], ['untouched.mkv', 'staged'], ['running.mkv', 'processing'], ['waiting.mkv', 'queued']])
  // every accepted change is already on disk: the reply waited for the write
  const onDisk = JSON.parse(await readFile(join(home, 'state.json'), 'utf8')) as { items: QueueItem[] }
  expect(onDisk.items.map(i => i.status)).toEqual(['staged', 'staged', 'processing', 'queued'])

  // the server dies without a chance to clean up
  server.child.kill('SIGKILL'); await server.exited
  // its worker notices the closed pipe and takes ffmpeg/whisper down with it: no orphaned GPU work
  await until(() => [...workers, whisper].every(pid => !alive(pid)), 'the orphaned worker to stop')
  expect(existsSync(join(dir, 'running.md'))).toBe(false)

  // a new server, with recognition still held so the resumed file can be observed waiting
  server = await startServer(home, stubs)
  invoke = httpInvoke(server.record)
  const after = await itemsOf(invoke)
  const byName = (name: string) => after.find(i => i.name === name)!
  // the file that was running is NOT reported saved; it says what happened and waits for a decision
  expect(byName('running.mkv')).toMatchObject({ status: 'failed', errorCode: 'interrupted' })
  expect(byName('running.mkv').error).toContain('server stopped')
  expect(byName('running.mkv').output).toBeUndefined()
  // typed names and split tracks are intact, and the listening copies are still playable
  expect(byName('reviewed.mkv').review!.names).toEqual([{ track: 0, name: '' }, { track: 1, name: 'Watts' }, { track: 2, name: 'Alan' }])
  expect(byName('reviewed.mkv').review!.tracks.map(t => t.path)).toEqual(split.review!.tracks.map(t => t.path))
  expect(await Promise.all(byName('reviewed.mkv').review!.tracks.map(t => existsSync(t.path)))).toEqual([true, true, true])
  expect(byName('untouched.mkv')).toMatchObject({ status: 'staged', next: 'split' })
  // the approved file resumes by itself
  await until(async () => (await itemsOf(invoke)).find(i => i.name === 'waiting.mkv')!.status === 'processing', 'the queued file to resume')
  const status = await ok<{ notices: string[] }>(invoke, 'server.status')
  expect(status.notices.join(' ')).toContain('running.mkv')
  await stubs.release('whisper')
  await until(async () => (await itemsOf(invoke)).find(i => i.name === 'waiting.mkv')!.status === 'saved', 'the resumed file')
  expect(await readFile(join(dir, 'waiting.md'), 'utf8')).toContain('stub words')

  // retry runs the interrupted file again; the reviewed one still transcribes with ITS names
  await ok(invoke, 'queue.retry', { itemId: byName('running.mkv').id })
  await ok(invoke, 'queue.advance', { itemId: reviewedId })
  await until(async () => (await itemsOf(invoke)).filter(i => i.status === 'saved').length === 3, 'retry and review to finish')
  expect(existsSync(join(dir, 'running.md'))).toBe(true)
  const text = await readFile(join(dir, 'reviewed.md'), 'utf8')
  expect(text).toContain('**Watts:**'); expect(text).toContain('**Alan:**'); expect(text).not.toContain('ana')
  expect((await readdir(dir)).filter(name => name.endsWith('.partial'))).toEqual([])
  await stop(server)

  // a clean stop keeps the queue too
  server = await startServer(home, stubs)
  expect((await itemsOf(httpInvoke(server.record))).map(i => [i.name, i.status])).toEqual([['reviewed.mkv', 'saved'], ['untouched.mkv', 'staged'], ['running.mkv', 'saved'], ['waiting.mkv', 'saved']])
  await stop(server)
}, 90_000)

test('recovery rules: lost listening copies send a file back to split and keep its names; an unreadable queue file is moved aside, not reset silently', async () => {
  const dir = join(root, 'recover'); await mkdir(dir, { recursive: true })
  const copy = join(dir, 'track-1.m4a'); await writeFile(copy, 'x')
  const base = { path: '/x/a.mkv', name: 'a.mkv', queuedAt: '2026-01-01T00:00:00.000Z' }
  const track = (path: string) => ({ index: 1, codec: 'aac', channels: 1, path, bytes: 1 })
  const { items, interrupted } = await recover([
    { ...base, id: 'kept', status: 'staged', next: 'transcribe', review: { split: true, tracks: [track(copy)], names: [{ track: 1, name: 'Watts' }] } },
    { ...base, id: 'lost', status: 'staged', next: 'transcribe', review: { split: true, tracks: [track(join(dir, 'gone.m4a'))], names: [{ track: 1, name: 'Alan' }] } },
    { ...base, id: 'splitting', status: 'staged', next: 'split', step: 'splitting track 1 of 3' },
    { ...base, id: 'running', status: 'processing', step: 'transcribing ana (1/2)', speakers: [{ track: 1, name: 'Watts' }] },
    { ...base, id: 'queued', status: 'queued' },
    { ...base, id: 'done', status: 'saved', output: '/x/a.md' },
  ])
  const by = (id: string) => items.find(i => i.id === id)!
  expect(by('kept').review!.names).toEqual([{ track: 1, name: 'Watts' }])
  expect(by('lost')).toMatchObject({ status: 'staged', next: 'split', rememberedNames: [{ track: 1, name: 'Alan' }] })
  expect(by('lost').review).toBeUndefined()
  expect(by('splitting')).toMatchObject({ status: 'staged', next: 'split' }); expect(by('splitting').step).toBeUndefined()
  expect(by('running')).toMatchObject({ status: 'failed', errorCode: 'interrupted', speakers: [{ track: 1, name: 'Watts' }] })
  expect(by('queued').status).toBe('queued'); expect(by('done')).toMatchObject({ status: 'saved', output: '/x/a.md' })
  expect(interrupted.map(i => i.id)).toEqual(['running'])

  // remembered names are applied when the file is split again
  const { createQueue } = await import('./queue.ts')
  const queue = createQueue({
    loadConfig: async () => testConfig(), transcribe: async () => ({ output: 'x' }), onChange: () => {}, initial: [by('lost')],
    split: async () => [0, 1, 2].map(index => ({ index, codec: 'aac', channels: 1, path: '/p/' + index, bytes: 1 })),
  })
  queue.advance('lost')
  await until(() => queue.items()[0]!.review, 'the second split')
  expect(queue.items()[0]!.review!.names).toEqual([{ track: 0, name: '' }, { track: 1, name: 'Alan' }, { track: 2, name: 'bruno' }])
  expect(queue.snapshot()[0]!.rememberedNames).toBeUndefined()

  // Play without splitting again uses them too, never the settings; a file whose names were all cleared is held back
  const ran: unknown[] = []
  const nameless = { ...by('lost'), id: 'nameless', name: 'nameless.mkv', rememberedNames: [{ track: 1, name: '' }] }
  const replay = createQueue({
    loadConfig: async () => testConfig(), onChange: () => {}, initial: [by('lost'), nameless],
    transcribe: async (_deps, _config, _input, speakers) => { ran.push(speakers); return { output: 'x' } },
  })
  expect(replay.play()).toEqual({ queued: 1, skipped: ['nameless.mkv'] })
  await until(() => replay.items()[0]!.status === 'saved', 'the played file')
  expect(ran).toEqual([[{ track: 1, name: 'Alan' }]])
  expect(replay.snapshot()[1]!.rememberedNames).toEqual([{ track: 1, name: '' }])

  // an unreadable queue file
  const file = join(dir, 'state.json')
  await writeFile(file, '{"version":1,"revision":3,"items":[{"id":7}]}')
  const store = await openStore(file)
  expect(store.initial.items).toEqual([])
  expect(store.notice).toContain('moved to')
  expect((await readdir(dir)).some(name => name.startsWith('state.corrupt-'))).toBe(true)
  expect(existsSync(file)).toBe(false)
  // writes are atomic and the last state always lands
  for (let revision = 1; revision <= 20; revision++) store.set({ revision, items: [] })
  await store.flush()
  expect(JSON.parse(await readFile(file, 'utf8')).revision).toBe(20)
  expect((await readdir(dir)).filter(name => name.endsWith('.tmp'))).toEqual([])
})

test('cancel all stops the running file whichever process it is in, including the gap between two tools, and leaves nothing running', async () => {
  const { dir, home, stubs } = await place('cancel')
  const first = join(dir, 'first.mkv'), second = join(dir, 'second.mkv')
  makeRecording(first, 1); makeRecording(second, 1)
  const server = await startServer(home, stubs)
  const invoke = httpInvoke(server.record)
  try {
    // held in the speech detector: the kill lands before whisper-cli exists; the retry must catch whatever comes next
    await stubs.hold('vad')
    await ok(invoke, 'queue.add', { paths: [first, second], mode: 'run' })
    const vad = await until(async () => (await stubs.pids('vad'))[0], 'speech detection to start')
    const worker = descendants(server.pid)[0]!
    expect(groupOf(worker)).toContain(vad)
    expect(await ok<{ cancelled: number }>(invoke, 'queue.cancelAll')).toEqual({ cancelled: 2 })
    await until(async () => (await itemsOf(invoke)).every(i => i.status === 'cancelled'), 'both files to be cancelled')
    expect((await itemsOf(invoke)).map(i => i.error)).toEqual([undefined, undefined])
    await until(() => groupOf(worker).length === 0 && !alive(vad), 'the worker group to be empty')
    expect(await stubs.pids('whisper')).toEqual([])
    expect((await readdir(dir)).filter(name => name.endsWith('.md') || name.endsWith('.partial'))).toEqual([])
    expect(await ok<{ children: number; activeJob: string | null }>(invoke, 'server.status')).toMatchObject({ children: 0, activeJob: null })
    await stubs.release('vad')

    // held in whisper this time; and a split in flight is stopped by cancelling its file
    await stubs.hold('whisper')
    await ok(invoke, 'queue.clearFinished')
    await ok(invoke, 'queue.add', { paths: [first], mode: 'run' })
    const whisper = await until(async () => (await stubs.pids('whisper'))[0], 'recognition to start')
    expect(await ok<{ cancelled: number }>(invoke, 'queue.cancelAll')).toEqual({ cancelled: 1 })
    await until(async () => (await itemsOf(invoke))[0]!.status === 'cancelled' && !alive(whisper), 'recognition to stop')
    await stubs.release('whisper')
    // the queue still works afterwards
    await ok(invoke, 'queue.add', { paths: [second], mode: 'run' })
    await until(async () => (await itemsOf(invoke)).some(i => i.status === 'saved'), 'the next file')
    expect(descendants(server.pid)).toEqual([])
  } finally { await stop(server) }
}, 60_000)

test('idle means idle: after work there is no worker, no ffmpeg, no whisper and no CPU use; then the server exits by itself and can be started again', async () => {
  const { dir, home, stubs } = await place('idle')
  const recording = join(dir, 'a.mkv'); makeRecording(recording, 1)
  const server = await startServer(home, stubs, { idleExit: 3 })
  const invoke = httpInvoke(server.record)
  await stubs.hold('whisper')
  await ok(invoke, 'queue.add', { paths: [recording], mode: 'run' })
  const whisper = await until(async () => (await stubs.pids('whisper'))[0], 'recognition to start')
  // while a file runs: exactly one worker, in its own group, and the server is not counting down
  const during = await ok<{ children: number; activeJob: string | null; idleExitAt: string | null }>(invoke, 'server.status')
  expect(during).toMatchObject({ children: 1, activeJob: recording, idleExitAt: null })
  const worker = descendants(server.pid)[0]!
  expect(groupOf(worker)).toContain(whisper)
  await sleep(3500)
  expect(alive(server.pid)).toBe(true)                      // busy for longer than the idle grace: still here
  await stubs.release('whisper')
  await until(async () => (await itemsOf(invoke))[0]!.status === 'saved', 'the transcript')

  // idle: nothing left below the server, nothing left in the worker's group
  await until(() => descendants(server.pid).length === 0, 'the worker to exit')
  expect(groupOf(worker)).toEqual([])
  expect([...(await stubs.pids('whisper')), ...(await stubs.pids('vad'))].filter(alive)).toEqual([])
  const idle = await ok<{ children: number; activeJob: string | null; idleExitAt: string | null; clients: number }>(invoke, 'server.status')
  expect(idle).toMatchObject({ children: 0, activeJob: null, clients: 0 })
  const commands = spawnSync('ps', ['-axo', 'ppid=,comm='], { encoding: 'utf8' }).stdout.split('\n').filter(line => Number(line.trim().split(/\s+/)[0]) === server.pid)
  expect(commands).toEqual([])
  // and the server itself is asleep: no measurable CPU over a second
  const before = cpuSeconds(server.pid)
  await sleep(1200)
  const after = cpuSeconds(server.pid)
  if (before !== undefined && after !== undefined) expect(after - before).toBeLessThan(0.1)

  // nobody watching, nothing to do: it leaves, and gives up its address
  expect(await server.exited).toBe(0)
  expect(await readServerFile(home)).toBeUndefined()
  expect(existsSync(join(home, 'server.lock'))).toBe(false)

  // an open window keeps it alive past the grace period; closing it lets it go
  const second = await startServer(home, stubs, { idleExit: 2 })
  const abort = new AbortController()
  const events = streamEvents(second.record, abort.signal)
  const first = await events.next()
  expect(first.value).toMatchObject({ type: 'snapshot', items: [{ status: 'saved' }], server: { clients: 1 } })
  await sleep(3000)
  expect(alive(second.pid)).toBe(true)
  // files waiting for review do not keep it alive either: they are on disk
  const other = join(dir, 'b.mkv'); makeRecording(other, 1)
  await ok(httpInvoke(second.record), 'queue.add', { paths: [other] })
  abort.abort()
  expect(await second.exited).toBe(0)
  const third = await startServer(home, stubs)
  expect((await itemsOf(httpInvoke(third.record))).map(i => i.status)).toEqual(['saved', 'staged'])
  await stop(third)
}, 60_000)

test('paths outside the allowed folders are refused: traversal, symlinks out, sibling prefixes, relative and malformed paths', async () => {
  const { dir, home, stubs } = await place('paths')
  const allowed = join(dir, 'allowed'), outside = join(dir, 'outside'), sibling = join(dir, 'allowed-evil')
  for (const d of [allowed, outside, sibling, join(allowed, 'sub')]) await mkdir(d, { recursive: true })
  makeRecording(join(allowed, 'in.mkv'), 1); makeRecording(join(outside, 'secret.mkv'), 1); makeRecording(join(sibling, 'near.mkv'), 1)
  await symlink(join(outside, 'secret.mkv'), join(allowed, 'link.mkv'))
  await symlink(outside, join(allowed, 'linkdir'))
  await symlink(join(allowed, 'in.mkv'), join(allowed, 'inner-link.mkv'))
  await writeFile(join(allowed, '.hidden'), 'x'); await writeFile(join(allowed, 'notes.txt'), 'x')
  await writeFile(join(home, 'config.json'), JSON.stringify(testConfig({ allowedRoots: [allowed] })))

  // the rule itself
  const roots = await realRoots([allowed, join(dir, 'does-not-exist'), 'relative/root'])
  expect(roots).toEqual([allowed])
  for (const escape of [join(allowed, '..', 'outside', 'secret.mkv'), join(allowed, 'link.mkv'), join(allowed, 'linkdir', 'secret.mkv'), join(sibling, 'near.mkv'), '/etc/hosts', dir, join(allowed, 'sub', '..', '..', 'outside')]) {
    await expect(resolveInside(roots, escape)).rejects.toMatchObject({ kind: 'denied', code: 'outside-allowed-roots' })
  }
  for (const bad of ['relative.mkv', '', 'a\0b', 7, null, undefined]) await expect(resolveInside(roots, bad)).rejects.toMatchObject({ kind: 'invalid-input' })
  expect(await resolveInside(roots, join(allowed, 'sub', '..', 'in.mkv'))).toBe(join(allowed, 'in.mkv'))
  expect(await resolveInside(roots, join(allowed, 'inner-link.mkv'))).toBe(join(allowed, 'in.mkv'))
  expect(await resolveInside(roots, join(allowed, 'not-yet.mkv'))).toBe(join(allowed, 'not-yet.mkv'))
  expect(await realRoots([])).toEqual([])
  await expect(listDirectory([], undefined)).rejects.toMatchObject({ kind: 'denied' })

  // the same rule through the server, for both path operations
  const server = await startServer(home, stubs)
  const invoke = httpInvoke(server.record)
  try {
    for (const escape of [join(allowed, '..', 'outside', 'secret.mkv'), join(allowed, 'link.mkv'), join(allowed, 'linkdir', 'secret.mkv'), join(sibling, 'near.mkv'), '/etc/hosts']) {
      expect(await invoke('queue.add', { paths: [escape] })).toMatchObject({ ok: false, failure: { kind: 'denied', code: 'outside-allowed-roots' } })
    }
    // one refused path refuses the whole call: nothing was added
    expect(await invoke('queue.add', { paths: [join(allowed, 'in.mkv'), join(outside, 'secret.mkv')] })).toMatchObject({ ok: false, failure: { kind: 'denied' } })
    expect(await invoke('queue.add', { paths: ['relative.mkv'] })).toMatchObject({ ok: false, failure: { kind: 'invalid-input' } })
    expect(await itemsOf(invoke)).toEqual([])
    // an allowed link is added under its real path
    expect((await ok<QueueItem[]>(invoke, 'queue.add', { paths: [join(allowed, 'inner-link.mkv')] }))[0]!.path).toBe(join(allowed, 'in.mkv'))

    for (const escape of [outside, join(allowed, '..'), join(allowed, 'linkdir'), sibling, '/', '/etc']) {
      expect(await invoke('paths.list', { directory: escape })).toMatchObject({ ok: false, failure: { kind: 'denied' } })
    }
    expect(await invoke('paths.list', { directory: 'allowed' })).toMatchObject({ ok: false, failure: { kind: 'invalid-input' } })
    expect(await invoke('paths.list', { directory: join(allowed, 'nope') })).toMatchObject({ ok: false, failure: { kind: 'not-found' } })
    expect(await invoke('paths.list', { directory: join(allowed, 'in.mkv') })).toMatchObject({ ok: false, failure: { kind: 'invalid-input', code: 'not-a-directory' } })
    const listing = await ok<{ directory: string; parent?: string; roots: string[]; entries: { name: string; kind: string; media: boolean; path: string }[] }>(invoke, 'paths.list')
    expect(listing.directory).toBe(allowed); expect(listing.parent).toBeUndefined(); expect(listing.roots).toEqual([allowed])
    // links that leave the folder and hidden files are not offered; folders come first
    expect(listing.entries.map(e => [e.name, e.kind, e.media])).toEqual([['sub', 'directory', false], ['in.mkv', 'file', true], ['inner-link.mkv', 'file', true], ['notes.txt', 'file', false]])
    expect((await ok<{ parent?: string }>(invoke, 'paths.list', { directory: join(allowed, 'sub') })).parent).toBe(allowed)

    // widening the roots is a settings change, and it takes effect for the next call
    await ok(invoke, 'config.save', { config: testConfig({ allowedRoots: [allowed, outside] }) })
    expect((await ok<QueueItem[]>(invoke, 'queue.add', { paths: [join(allowed, 'link.mkv')] }))[0]!.path).toBe(join(outside, 'secret.mkv'))
    expect(await invoke('config.save', { config: testConfig({ allowedRoots: ['relative'] }) })).toMatchObject({ ok: false, failure: { kind: 'invalid-input', code: 'invalid-config' } })
  } finally { await stop(server) }
}, 60_000)

test('the server answers only its own page: token, exact Host, own Origin, JSON only, bounded bodies, no CORS, loopback only', async () => {
  const { home, stubs } = await place('security')
  const server = await startServer(home, stubs, { args: ['--dev-origin', 'http://127.0.0.1:5173'] })
  const { port, token } = server.record
  const base = `http://127.0.0.1:${port}`
  const request = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => fetch(base + path, init)
  const auth = { authorization: 'Bearer ' + token }
  const jsonPost = { method: 'POST', body: '{}' }
  try {
    // the baseline works
    expect((await request('/api/op/queue.list', { ...jsonPost, headers: { ...auth, 'content-type': 'application/json' } })).status).toBe(200)
    // token: missing, wrong, wrong scheme, in the query string
    for (const headers of [{}, { authorization: 'Bearer nope' }, { authorization: token }, { authorization: 'Basic ' + token }] as Record<string, string>[]) {
      expect((await request('/api/op/queue.list', { ...jsonPost, headers: { ...headers, 'content-type': 'application/json' } })).status).toBe(401)
    }
    expect((await request('/api/op/queue.list?token=' + token, { ...jsonPost, headers: { 'content-type': 'application/json' } })).status).toBe(401)
    expect((await request('/api/events')).status).toBe(401)
    expect((await request('/api/ops')).status).toBe(401)
    // Host must be exactly 127.0.0.1:<port> (a rebinding page arrives with its own name)
    // (node's fetch replaces a Host header with the URL's, so these go out as raw HTTP)
    const raw = (path: string, method: string, headers: Record<string, string>, body?: string) => new Promise<number>((resolve, reject) => {
      const outgoing = httpRequest({ host: '127.0.0.1', port, path, method, headers }, response => { response.resume(); resolve(response.statusCode!) })
      outgoing.once('error', reject); outgoing.end(body)
    })
    expect(await raw('/', 'GET', { host: `127.0.0.1:${port}` })).toBe(200)   // the raw client can pass
    for (const host of ['localhost:' + port, 'evil.example:' + port, '127.0.0.1', '127.0.0.1:1', `127.0.0.1:${port}.evil.example`]) {
      expect([host, await raw('/api/op/queue.list', 'POST', { ...auth, 'content-type': 'application/json', host }, '{}')]).toEqual([host, 421])
      expect([host, await raw('/', 'GET', { host })]).toEqual([host, 421])
    }
    // Origin: absent (a non-browser client), the server's own, or the one dev origin
    for (const [origin, status] of [[base, 200], ['http://127.0.0.1:5173', 200], ['http://localhost:' + port, 403], ['https://evil.example', 403], ['null', 403], [`http://127.0.0.1:${port}.evil.example`, 403]] as const) {
      expect([origin, (await request('/api/op/queue.list', { ...jsonPost, headers: { ...auth, 'content-type': 'application/json', origin } })).status]).toEqual([origin, status])
    }
    // no CORS headers on anything, and no preflight is answered
    const preflight = await request('/api/op/queue.list', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } })
    expect(preflight.status).toBe(403)
    expect((await request('/api/op/queue.list', { method: 'OPTIONS', headers: { origin: base } })).status).toBe(405)
    for (const response of [preflight, await request('/api/op/queue.list', { ...jsonPost, headers: { ...auth, 'content-type': 'application/json', origin: base } }), await request('/')]) {
      expect([...response.headers.keys()].filter(name => name.startsWith('access-control'))).toEqual([])
    }
    // only JSON, only POST for operations: a cross-site form post cannot be one
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', '']) {
      expect([type, (await request('/api/op/queue.cancelAll', { ...jsonPost, headers: { ...auth, ...(type ? { 'content-type': type } : {}) } })).status]).toEqual([type, 415])
    }
    expect((await request('/api/op/queue.cancelAll', { headers: auth })).status).toBe(405)
    expect((await request('/api/op/queue.list', { method: 'POST', body: '{nope', headers: { ...auth, 'content-type': 'application/json' } })).status).toBe(400)
    // bounded bodies
    const big = await request('/api/op/queue.add', { method: 'POST', body: JSON.stringify({ paths: ['/' + 'x'.repeat(2 * 1024 * 1024)] }), headers: { ...auth, 'content-type': 'application/json' } }).then(r => r.status, () => 'closed')
    expect([413, 'closed']).toContain(big)
    expect(await itemsOf(httpInvoke(server.record))).toEqual([])
    // the page carries a restrictive policy; unknown routes and other methods are refused
    const page = await request('/')
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(page.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await request('/api/nope', { headers: auth })).status).toBe(404)
    expect((await request('/../../etc/passwd')).status).toBe(404)
    expect((await request('/', { method: 'POST' })).status).toBe(405)
    // a listening copy is reached only by its ticket
    expect((await request('/api/preview/nope')).status).toBe(404)
    expect((await request('/api/preview/..%2F..%2Fconfig.json')).status).toBe(404)
    // bound to loopback only: the machine's other addresses do not answer
    const listening = spawnSync('lsof', ['-nP', '-a', '-p', String(server.pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout
    expect(listening).toContain(`127.0.0.1:${port}`)
    expect(listening).not.toContain('*:' + port)
    // the address file is private, and each launch has its own token
    expect(((await stat(join(home, 'server.json'))).mode & 0o777).toString(8)).toBe('600')
    expect(token.length).toBeGreaterThanOrEqual(43)
  } finally { await stop(server) }
  const again = await startServer(home, stubs)
  expect(again.record.token).not.toBe(token)
  expect((await fetch(`http://127.0.0.1:${again.record.port}/api/op/queue.list`, { ...jsonPost, headers: { ...auth, 'content-type': 'application/json' } })).status).toBe(401)
  await stop(again)
}, 60_000)

test('listening copies play by ticket with ranges, and stop being served once the file leaves review', async () => {
  const { dir, home, stubs } = await place('preview')
  const recording = join(dir, 'a.mkv'); makeRecording(recording, 2)
  const server = await startServer(home, stubs)
  const invoke = httpInvoke(server.record)
  try {
    const [item] = await ok<QueueItem[]>(invoke, 'queue.add', { paths: [recording] })
    await ok(invoke, 'queue.advance', { itemId: item!.id })
    const reviewed = await until(async () => (await itemsOf(invoke))[0]!.review, 'the split')
    const tickets = reviewed.tracks.map(t => t.ticket!)
    expect(new Set(tickets).size).toBe(3); expect(tickets.every(t => t.length >= 24)).toBe(true)
    const url = `http://127.0.0.1:${server.record.port}/api/preview/${tickets[1]}`
    const whole = await fetch(url)                                // no token: <audio> cannot send one; the ticket is the capability
    expect(whole.status).toBe(200); expect(whole.headers.get('content-type')).toBe('audio/mp4')
    const bytes = new Uint8Array(await whole.arrayBuffer())
    expect(bytes.length).toBe(reviewed.tracks[1]!.bytes)
    const part = await fetch(url, { headers: { range: 'bytes=4-11' } })
    expect(part.status).toBe(206); expect(part.headers.get('content-range')).toBe(`bytes 4-11/${bytes.length}`)
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(4, 12))
    expect(new TextDecoder().decode(bytes.slice(4, 8))).toBe('ftyp')
    expect((await fetch(url, { headers: { range: 'bytes=-8' } })).headers.get('content-range')).toBe(`bytes ${bytes.length - 8}-${bytes.length - 1}/${bytes.length}`)
    expect((await fetch(url, { headers: { range: `bytes=${bytes.length}-` } })).status).toBe(416)
    expect((await fetch(url, { headers: { origin: 'https://evil.example' } })).status).toBe(403)
    await ok(invoke, 'queue.cancel', { itemId: item!.id })
    expect((await fetch(url)).status).toBe(404)
  } finally { await stop(server) }
}, 60_000)

test('many windows see the same state: each gets a snapshot first, then the same changes in the same order', async () => {
  const { dir, home, stubs } = await place('clients')
  const first = join(dir, 'a.mkv'), second = join(dir, 'b.mkv'); makeRecording(first, 1); makeRecording(second, 1)
  const server = await startServer(home, stubs)
  const invoke = httpInvoke(server.record)
  const abort = new AbortController()
  /** What a window would hold: the snapshot, with every later change applied. */
  const watch = async (log: StreamEvent[], state: { items: QueueItem[]; revision: number }) => {
    for await (const event of streamEvents(server.record, abort.signal)) {
      log.push(event)
      if (event.type === 'snapshot') state.items = event.items
      else if (event.type === 'item') { const at = state.items.findIndex(i => i.id === event.item.id); if (at < 0) state.items.push(event.item); else state.items[at] = event.item }
      else if (event.type === 'removed') state.items = state.items.filter(i => !event.ids.includes(i.id))
      state.revision = event.revision
    }
  }
  const windows = Array.from({ length: 8 }, () => ({ log: [] as StreamEvent[], state: { items: [] as QueueItem[], revision: -1 } }))
  try {
    await ok(invoke, 'queue.add', { paths: [first] })              // state that exists before anyone connects
    const early = windows.slice(0, 5), late = windows.slice(5)
    const running = early.map(w => watch(w.log, w.state))
    await until(() => early.every(w => w.log.length > 0), 'the first snapshots')
    expect(early.every(w => w.log[0]!.type === 'snapshot' && (w.log[0] as { items: QueueItem[] }).items.length === 1)).toBe(true)
    expect((await ok<{ clients: number }>(invoke, 'server.status')).clients).toBe(5)

    await ok(invoke, 'queue.add', { paths: [second], mode: 'run' })
    await ok(invoke, 'config.save', { config: testConfig({ allowedRoots: [dir], language: 'en' }) })
    // three more open in the middle of the work: their snapshot is whatever is true at that moment
    running.push(...late.map(w => watch(w.log, w.state)))
    await until(async () => (await itemsOf(invoke)).some(i => i.status === 'saved'), 'the transcript')
    await ok(invoke, 'queue.clearFinished')
    const final = await ok<{ revision: number; items: QueueItem[] }>(invoke, 'queue.list')
    await until(() => windows.every(w => w.state.revision === final.revision), 'every window to catch up')

    for (const w of windows) expect(w.state.items).toEqual(final.items)
    expect(final.items.map(i => [i.name, i.status])).toEqual([['a.mkv', 'staged']])
    // the early windows saw exactly the same events; revisions never go backwards for anyone
    // (after the snapshot, which also says how many windows were open when it was taken)
    for (const w of early.slice(1)) expect(w.log.slice(1)).toEqual(early[0]!.log.slice(1))
    expect(early.map(w => (w.log[0] as { revision: number }).revision)).toEqual([1, 1, 1, 1, 1])
    for (const w of windows) { const revisions = w.log.map(e => e.revision); expect(revisions).toEqual([...revisions].sort((a, b) => a - b)) }
    expect(early[0]!.log.map(e => e.type)).toContain('config')
    expect(late.every(w => w.log[0]!.type === 'snapshot')).toBe(true)
    // the cap on windows is enforced
    const extra = await Promise.all(Array.from({ length: 30 }, () => fetch(`http://127.0.0.1:${server.record.port}/api/events`, { headers: { authorization: 'Bearer ' + server.record.token }, signal: abort.signal })))
    expect(extra.filter(r => r.status === 200).length).toBe(24)
    expect(extra.filter(r => r.status === 503).length).toBe(6)
    abort.abort()
    await Promise.allSettled(running)
    await until(async () => (await ok<{ clients: number }>(invoke, 'server.status')).clients === 0, 'the windows to be forgotten')
  } finally { abort.abort(); await stop(server) }
}, 60_000)

test('whoever needs the server starts it, nobody owns it: concurrent starts yield one server, it outlives its starter, and stop refuses to lose a running file', async () => {
  const { dir, home, stubs } = await place('lifecycle')
  const recording = join(dir, 'a.mkv'); makeRecording(recording, 1)
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env: env(home, stubs, { TRANSCRIBER_PORT: '0', TRANSCRIBER_IDLE_EXIT_SECONDS: '0' }), encoding: 'utf8' })
  const start = () => new Promise<{ pid: number; port: number; token: string; started: boolean }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'start', '--json'], { env: env(home, stubs, { TRANSCRIBER_PORT: '0', TRANSCRIBER_IDLE_EXIT_SECONDS: '0' }), stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''; child.stdout.on('data', chunk => { out += chunk })
    child.once('exit', code => code === 0 ? resolve(JSON.parse(out)) : reject(Error('start failed: ' + out)))
  })
  expect(run('status').status).toBe(1)                            // asking does not start it
  expect(await readServerFile(home)).toBeUndefined()
  try {
    // three clients need it at the same moment
    const started = await Promise.all([start(), start(), start()])
    expect(new Set(started.map(s => s.pid)).size).toBe(1)
    expect(started.filter(s => s.started).length).toBe(1)
    const record = (await readServerFile(home))!
    expect(record.pid).toBe(started[0]!.pid)
    // the starters have exited; the server has not, and it is not anyone's child
    expect(alive(record.pid)).toBe(true)
    expect(spawnSync('ps', ['-o', 'ppid=', '-p', String(record.pid)], { encoding: 'utf8' }).stdout.trim()).toBe('1')
    expect((await start()).started).toBe(false)
    // a second server for the same data refuses to run
    const duplicate = run('server')
    expect(duplicate.status).toBe(3); expect(duplicate.stderr).toContain('already running')
    expect(run('status').stdout).toContain('running: pid ' + record.pid)
    expect(run('open', '--print').stdout.trim()).toBe(`http://127.0.0.1:${record.port}/#token=${record.token}`)

    // work started from a terminal belongs to the server: `run` prints the transcript and exits 0
    const ran = run('run', recording)
    expect([ran.status, ran.stdout.trim()]).toEqual([0, join(dir, 'a.md')])
    expect(ran.stderr).toContain('a.mkv: transcribing')
    const missing = run('run', join(dir, 'missing.mkv'))
    expect(missing.status).toBe(1); expect(missing.stderr).toContain('failed')
    const outside = run('run', '/etc/hosts')
    expect(outside.status).toBe(1); expect(outside.stderr).toContain('denied')
    // generated commands: positional arguments fill the key the operation declares
    expect(run('queue.clearFinished').status).toBe(0)
    const added = JSON.parse(run('queue.add', recording).stdout) as QueueItem[]
    expect(added.map(i => i.status)).toEqual(['staged'])
    expect(run('queue.cancel', added[0]!.id).status).toBe(0)
    expect(run('queue.play', 'extra').status).toBe(2)

    // stop refuses while a file runs, unless forced; forced, the file is interrupted, not lost and not saved
    await stubs.hold('whisper')
    const invoke = httpInvoke(record)
    await ok(invoke, 'queue.add', { paths: [recording], mode: 'run' })
    const whisper = await until(async () => (await stubs.pids('whisper')).at(-1), 'recognition to start')
    const refused = run('stop')
    expect(refused.status).toBe(1); expect(refused.stderr).toContain('being processed')
    expect(alive(record.pid)).toBe(true)
    expect(run('stop', '--force').status).toBe(0)
    expect(alive(record.pid)).toBe(false); expect(alive(whisper)).toBe(false)
    expect(await readServerFile(home)).toBeUndefined()
    await stubs.release('whisper')
    // the next client simply starts it again, with a new token and the queue as it was
    const next = await ensureServer({ home, env: env(home, stubs, { TRANSCRIBER_PORT: '0', TRANSCRIBER_IDLE_EXIT_SECONDS: '0' }) })
    expect(next.started).toBe(true); expect(next.token).not.toBe(record.token)
    const items = await itemsOf(httpInvoke(next))
    expect(items.at(-1)).toMatchObject({ name: 'a.mkv', status: 'failed', errorCode: 'interrupted' })
    expect(await probe(record)).toBeUndefined()
    // version skew: a client from another build replaces an idle server, and keeps a busy one rather than lose its work
    const testEnv = env(home, stubs, { TRANSCRIBER_PORT: '0', TRANSCRIBER_IDLE_EXIT_SECONDS: '0' })
    expect((await ensureServer({ home, env: testEnv })).pid).toBe(next.pid)                       // same build: reused
    await stubs.hold('whisper')
    await ok(httpInvoke(next), 'queue.retry', { itemId: items.at(-1)!.id })
    await until(async () => (await stubs.pids('whisper')).length > 1, 'recognition to start again')
    const kept = await ensureServer({ home, env: testEnv, version: '9.9.9' })
    expect([kept.pid, kept.started]).toEqual([next.pid, false])
    expect(kept.notice).toContain('still working')
    expect(alive(next.pid)).toBe(true)
    await stubs.release('whisper')
    await until(async () => (await itemsOf(httpInvoke(next))).at(-1)!.status === 'saved', 'the retried file')
    await until(async () => (await probe(next))?.children === 0, 'the worker to exit')
    const replaced = await ensureServer({ home, env: testEnv, version: '9.9.9' })
    expect(replaced.started).toBe(true); expect(replaced.pid).not.toBe(next.pid); expect(replaced.notice).toBeUndefined()
    expect(alive(next.pid)).toBe(false)
    expect((await itemsOf(httpInvoke(replaced))).at(-1)).toMatchObject({ name: 'a.mkv', status: 'saved' })   // the queue came along
    Object.assign(next, replaced)
    // a stale address file (the server was killed) is noticed and replaced
    process.kill(next.pid, 'SIGKILL')
    await until(() => !alive(next.pid), 'the kill')
    expect((await readServerFile(home))?.pid).toBe(next.pid)
    const revived = await ensureServer({ home, env: env(home, stubs, { TRANSCRIBER_PORT: '0', TRANSCRIBER_IDLE_EXIT_SECONDS: '0' }) })
    expect(revived.started).toBe(true); expect(revived.pid).not.toBe(next.pid)
  } finally { expect((await stopServer({ home, force: true })).stopped).toBe(true) }
  expect(run('status').status).toBe(1)
}, 90_000)

test('the supervisor reports a worker\'s own failure, a worker that dies, and kills a group that ignores a polite stop', async () => {
  const dir = join(root, 'supervisor'); await mkdir(dir, { recursive: true })
  const script = async (name: string, body: string) => { const path = join(dir, name); await writeFile(path, body); return ['bash', path] }
  const job = { kind: 'split' as const, input: '/x', previewDirectory: '/y' }
  const steps: string[] = []
  const fine = createSupervisor(await script('fine.sh', `read line; echo '{"type":"step","step":"one"}'; echo '{"type":"done","value":{"n":1}}'`))
  expect(await fine.run<{ n: number }>(job, s => steps.push(s))).toEqual({ n: 1 })
  expect(steps).toEqual(['one']); expect(fine.count).toBe(0)
  const failing = createSupervisor(await script('failing.sh', `read line; echo '{"type":"failed","error":{"code":"no-audio","message":"This file has no audio tracks."}}'`))
  await expect(failing.run(job, () => {})).rejects.toMatchObject({ message: 'This file has no audio tracks.', code: 'no-audio' })
  const dying = createSupervisor(await script('dying.sh', `read line; echo boom >&2; exit 7`))
  await expect(dying.run(job, () => {})).rejects.toThrow(/process failed \(7\): worker\nboom/)
  await expect(createSupervisor([join(dir, 'no-such-program')]).run(job, () => {})).rejects.toThrow()
  // a worker (and its child) that ignore SIGTERM are killed after the grace period; nothing of the group remains
  const stubborn = createSupervisor(await script('stubborn.sh', `trap '' TERM; read line; (trap '' TERM; sleep 60) & echo '{"type":"step","step":"'$!'"}'; wait`), { killAfterMs: 300 })
  let grandchild = 0
  const running = stubborn.run(job, s => { grandchild = Number(s) })
  await until(() => grandchild > 0, 'the stubborn worker')
  const [worker] = stubborn.pids() as [number]
  expect(groupOf(worker).sort()).toEqual([worker, grandchild].sort())
  stubborn.stop('transcribe')                                       // a different kind of job: untouched
  await sleep(100); expect(alive(worker)).toBe(true)
  stubborn.stop(); stubborn.stop()
  await expect(running).rejects.toThrow('process failed')
  await until(() => !alive(grandchild) && groupOf(worker).length === 0, 'the group to be empty')
  // aborting a job stops it and reports an abort, not a failure
  const abort = new AbortController()
  const sleeper = createSupervisor(await script('sleeper.sh', `read line; sleep 60`))
  const sleeping = sleeper.run(job, () => {}, abort.signal)
  await until(() => sleeper.count === 1, 'the sleeper')
  abort.abort()
  await expect(sleeping).rejects.toMatchObject({ name: 'AbortError' })
  await sleeper.shutdown(); expect(sleeper.count).toBe(0)
}, 30_000)
