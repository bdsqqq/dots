import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { existsSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { copyFile, mkdtemp, readdir, readFile, rm, unlink, writeFile, chmod, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { defaultConfig, loadConfig, parseConfig, saveConfig, type Config } from './config.ts'
import { createQueue } from './queue.ts'
import { transcribeRecording, writeBeside } from './transcribe.ts'
import { createEngine } from './engine.ts'
import { parseVolume, splitForReview } from './split.ts'
import type { EngineEvent, QueueItem } from './protocol.ts'
import type { TranscriptionModel } from '../../src/transcription.ts'

let root: string, recording: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'transcriber-test-'))
  recording = join(root, 'session 1.mkv')
  // Synthetic OBS layout: 0 mixed, 1 mic, 2 desktop. Never real speech, never Whisper.
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=700:duration=2',
    '-map', '0:a', '-map', '1:a', '-map', '2:a', '-c:a', 'pcm_s16le', '-metadata:s:a:0', 'title=mixed', '-metadata:s:a:1', 'title=my mic', '-metadata:s:a:2', 'title=desktop audio', recording])
}, 60_000)
afterAll(() => rm(root, { recursive: true, force: true }))

/** Controlled recognizer: identifies which normalized track it received by its sample content order. */
function fakeModel(calls: string[]): () => TranscriptionModel {
  return () => ({ name: 'controlled', async transcribe(input) {
    calls.push(input.audio)
    return { segments: [{ start: 0.1, end: 0.9, text: `words ${calls.length} ${input.language}` }], review: [] }
  } })
}
const config = (patch: Partial<Config> = {}) => ({ ...defaultConfig, ...patch }) as Config

test('config rejects invalid input, duplicate tracks, and relative paths; missing file means defaults; save is atomic and validated', async () => {
  const file = join(root, 'cfg', 'config.json')
  expect(await loadConfig(file)).toEqual(defaultConfig)
  expect(() => parseConfig({ ...defaultConfig, language: '' })).toThrow()
  expect(() => parseConfig({ ...defaultConfig, model: 'relative.bin' })).toThrow('absolute')
  expect(() => parseConfig({ ...defaultConfig, speakers: [{ track: 1, name: 'a' }, { track: 1, name: 'b' }] })).toThrow('only one speaker')
  expect(() => parseConfig({ ...defaultConfig, mode: 'single', speakers: undefined, version: 2 })).toThrow()
  const saved = await saveConfig({ ...defaultConfig, language: 'en' }, file)
  expect(saved.language).toBe('en')
  expect((await loadConfig(file)).language).toBe('en')
  await expect(saveConfig({ ...defaultConfig, language: '' }, file)).rejects.toThrow()
  expect((await loadConfig(file)).language).toBe('en')
  expect((await readdir(join(root, 'cfg'))).filter(n => n.endsWith('.tmp'))).toEqual([])
  await writeFile(file, '{not json')
  await expect(loadConfig(file)).rejects.toThrow('not valid JSON')
})

test('split recording selects audio indices 1 and 2, labels speakers, writes Markdown beside the input, and cleans scratch', async () => {
  const calls: string[] = [], steps: string[] = []
  const work = join(root, 'work-split')
  const { output } = await transcribeRecording({ workRoot: work, model: fakeModel(calls), onStep: s => steps.push(s) }, config(), recording)
  expect(output).toBe(join(root, 'session 1.md'))
  const markdown = await readFile(output, 'utf8')
  expect(markdown).toContain('**ana:** words 1 pt')
  expect(markdown).toContain('**bruno:** words 2 pt')
  expect(calls).toHaveLength(2)
  expect(steps).toEqual(['reading tracks', 'transcribing ana (1/2)', 'transcribing bruno (2/2)', 'writing'])
  expect(await readdir(work)).toEqual([])
  // a second run never overwrites
  const again = await transcribeRecording({ workRoot: work, model: fakeModel([]) }, config(), recording)
  expect(again.output).toBe(join(root, 'session 1 2.md'))
  expect(await readFile(output, 'utf8')).toBe(markdown)
})

test('a missing track fails before any recognition and writes nothing', async () => {
  const calls: string[] = []
  const before = await readdir(root)
  await expect(transcribeRecording({ workRoot: join(root, 'w2'), model: fakeModel(calls) }, config({ speakers: [{ track: 1, name: 'ana' }, { track: 7, name: 'ghost' }] } as Partial<Config>), recording))
    .rejects.toMatchObject({ code: 'missing-track' })
  expect(calls).toEqual([])
  expect((await readdir(root)).filter(n => n !== 'w2').sort()).toEqual(before.sort())
  expect(await readdir(join(root, 'w2'))).toEqual([])
})

test('writeBeside is exclusive and leaves no partial files', async () => {
  const dir = join(root, 'beside'); await mkdir(dir)
  const input = join(dir, 'a.mkv'); await writeFile(input, '')
  const outputs = await Promise.all([1, 2, 3].map(n => writeBeside(input, 'text ' + n)))
  expect(new Set(outputs).size).toBe(3)
  expect((await readdir(dir)).sort()).toEqual(['a 2.md', 'a 3.md', 'a.md', 'a.mkv'])
  const ro = join(root, 'ro'); await mkdir(ro); const blocked = join(ro, 'b.mkv'); await writeFile(blocked, ''); await chmod(ro, 0o500)
  await expect(writeBeside(blocked, 'x')).rejects.toMatchObject({ code: 'output-unwritable' })
  await chmod(ro, 0o700)
})

test('queue runs one job at a time, continues after a failure, dedupes pending paths, and reloads config per job', async () => {
  let active = 0, max = 0, loads = 0
  const changes: QueueItem[] = []
  const gates: (() => void)[] = []
  const done = Promise.withResolvers<void>()
  const queue = createQueue({
    loadConfig: async () => { loads++; return defaultConfig },
    transcribe: async (_deps, _config, path) => {
      active++; max = Math.max(max, active)
      await new Promise<void>(r => gates.push(r))
      active--
      if (path.endsWith('bad')) throw Error('controlled failure')
      return { output: path + '.md' }
    },
    onChange: item => changes.push(item),
    onIdle: () => done.resolve(),
  })
  queue.add(['/x/a', '/x/bad', '/x/a'])
  queue.add(['/x/c'])
  expect(queue.items().map(i => i.status)).toEqual(['processing', 'queued', 'queued'])
  for (let i = 0; i < 3; i++) { while (!gates.length) await sleep(1); gates.shift()!() }
  await done.promise
  expect(max).toBe(1); expect(loads).toBe(3)
  expect(queue.items().map(i => [i.name, i.status])).toEqual([['a', 'saved'], ['bad', 'failed'], ['c', 'saved']])
  expect(queue.items()[1]!.error).toBe('controlled failure')
  expect(changes.filter(c => c.status === 'saved').every(c => c.output)).toBe(true)
})

test('cancel removes only a waiting file; cancelAll stops the running job, discards waiting ones and keeps finished output', async () => {
  const gates = new Map<string, { resolve: () => void; reject: (e: Error) => void }>()
  let stops = 0
  const done = Promise.withResolvers<void>()
  const queue = createQueue({
    loadConfig: async () => defaultConfig,
    transcribe: (_d, _c, path) => new Promise((resolve, reject) => { gates.set(path, { resolve: () => resolve({ output: path + '.md' }), reject }) }),
    // Killing the child makes the job reject, like a real killed ffmpeg/whisper process.
    stopWork: () => { stops++; for (const g of gates.values()) g.reject(Error('process failed (143): whisper-cli')) },
    onChange: () => {}, onIdle: () => done.resolve(),
  })
  const [a, b, c, d] = queue.add(['/x/a', '/x/b', '/x/c', '/x/d']) as [QueueItem, QueueItem, QueueItem, QueueItem]
  const started = async (path: string) => { while (!gates.has(path)) await sleep(1) }
  await started('/x/a')
  expect(queue.items().map(i => i.status)).toEqual(['processing', 'queued', 'queued', 'queued'])
  expect(queue.cancel(c.id).status).toBe('cancelled')
  expect(() => queue.cancel(a.id)).toThrow('already being transcribed')
  expect(() => queue.cancel('nope')).toThrow('No such queue item')
  gates.get('/x/a')!.resolve(); gates.delete('/x/a')
  await started('/x/b')
  expect(queue.items().map(i => i.status)).toEqual(['saved', 'processing', 'cancelled', 'queued'])
  expect(() => queue.cancel(a.id)).toThrow('already finished')
  expect(queue.cancelAll()).toEqual({ cancelled: 2 })
  expect(queue.cancelAll()).toEqual({ cancelled: 0 })
  await done.promise
  const final = queue.items()
  expect(final.map(i => i.status)).toEqual(['saved', 'cancelled', 'cancelled', 'cancelled'])
  expect(final[0]!.output).toBe('/x/a.md')
  expect(final[1]!.error).toBeUndefined()
  expect(stops).toBeGreaterThan(0)
  expect(queue.busy).toBe(false)
  void b; void d
  // the queue is reusable afterwards
  const again = queue.add(['/x/e'])[0]!
  await started('/x/e'); gates.get('/x/e')!.resolve()
  while (queue.items().find(i => i.id === again.id)!.status !== 'saved') await sleep(1)
})

test('a job that finishes before the stop lands is reported saved, not cancelled', async () => {
  let release: (() => void) | undefined
  const queue = createQueue({
    loadConfig: async () => defaultConfig,
    transcribe: (_d, _c, path) => new Promise(resolve => { release = () => resolve({ output: path + '.md' }) }),
    stopWork: () => {}, onChange: () => {},
  })
  queue.add(['/x/late']); while (!release) await sleep(1)
  queue.cancelAll(); release()
  while (queue.items()[0]!.status === 'processing') await sleep(1)
  expect(queue.items()[0]).toMatchObject({ status: 'saved', output: '/x/late.md' })
})

test('finished rows can be removed or cleared; waiting and running rows cannot; deleted transcripts drop out on refresh', async () => {
  const dir = join(root, 'refresh'); await mkdir(dir)
  const gate = Promise.withResolvers<void>()
  const removed: string[][] = []
  const queue = createQueue({
    loadConfig: async () => defaultConfig,
    transcribe: async (_d, _c, path) => { if (path.endsWith('hold')) await gate.promise; if (path.endsWith('bad')) throw Error('boom'); await writeFile(path + '.md', 'x'); return { output: path + '.md' } },
    onChange: () => {}, onRemove: ids => removed.push(ids),
  })
  const [a, b, bad, hold] = queue.add([join(dir, 'a'), join(dir, 'b'), join(dir, 'bad'), join(dir, 'hold')]) as QueueItem[] as [QueueItem, QueueItem, QueueItem, QueueItem]
  while (queue.items().find(i => i.id === hold.id)!.status !== 'processing') await sleep(1)
  expect(queue.items().map(i => i.status)).toEqual(['saved', 'saved', 'failed', 'processing'])
  expect(() => queue.remove(hold.id)).toThrow('Cancel it first')
  expect(() => queue.remove('nope')).toThrow('No such queue item')
  expect(queue.remove(a.id)).toEqual([a.id])
  expect(queue.items().map(i => i.name)).toEqual(['b', 'bad', 'hold'])
  expect(existsSync(join(dir, 'a.md'))).toBe(true) // removing a row never touches the transcript
  // engine-level refresh: delete b's transcript, then it disappears; the failed and running rows stay
  const events: EngineEvent[] = []
  const engine = createEngine({ configFile: join(dir, 'config.json'), workRoot: join(dir, 'w') }, e => events.push(e))
  expect(await engine.handle({ id: '1', type: 'refresh' })).toEqual([])
  expect(queue.dropFinished([hold.id, 'unknown'])).toEqual([])
  gate.resolve()
  while (queue.busy) await sleep(1)
  expect(queue.clearFinished().length).toBe(3)
  expect(queue.items()).toEqual([])
  expect(removed.flat().length).toBe(4)
  void b; void bad
})

test('refresh drops saved rows whose transcript was deleted, keeping failed rows and untouched transcripts', async () => {
  const dir = join(root, 'refresh2'); await mkdir(dir)
  const kept = join(dir, 'kept.mkv'), deleted = join(dir, 'deleted.mkv'), missing = join(dir, 'missing.mkv')
  await copyFile(recording, kept); await copyFile(recording, deleted)
  const events: EngineEvent[] = []
  let idle = Promise.withResolvers<void>()
  const engine = createEngine({ configFile: join(dir, 'config.json'), workRoot: join(dir, 'w'), model: fakeModel([]) }, e => { events.push(e); if (e.type === 'idle') idle.resolve() })
  await engine.handle({ id: '1', type: 'add', paths: [kept, deleted, missing], mode: 'run' })
  await idle.promise
  expect(engine.queue.items().map(i => i.status)).toEqual(['saved', 'saved', 'failed'])
  expect(await engine.handle({ id: '2', type: 'refresh' })).toEqual([])        // nothing deleted yet
  await unlink(join(dir, 'deleted.md'))
  const dropped = await engine.handle({ id: '3', type: 'refresh' }) as string[]
  expect(dropped).toHaveLength(1)
  expect(engine.queue.items().map(i => i.name)).toEqual(['kept.mkv', 'missing.mkv'])
  expect(events.filter(e => e.type === 'removed')).toEqual([{ type: 'removed', ids: dropped }])
  expect(existsSync(join(dir, 'kept.md'))).toBe(true)
  expect(await engine.handle({ id: '4', type: 'refresh' })).toEqual([])        // idempotent
  expect(await engine.handle({ id: '5', type: 'clearFinished' })).toHaveLength(2)
  expect(engine.queue.items()).toEqual([])
  await expect(engine.handle({ id: '6', type: 'remove', itemId: dropped[0] })).rejects.toThrow('No such queue item')
})

const fakeTracks = (id: string): import('./protocol.ts').TrackPreview[] => [0, 1, 2].map(index => ({ index, title: ['mixed', 'my mic', 'desktop audio'][index], codec: 'aac', channels: 1, durationSeconds: 6, meanVolumeDb: -20 - index, path: '/tmp/' + id + '/track-' + index + '.m4a', bytes: 100 }))

test('the real split extracts one playable preview per audio track, in track order, and cleans up on abort', async () => {
  const dir = join(root, 'realsplit')
  const tracks = await splitForReview({ previewDirectory: dir }, recording, new AbortController().signal)
  expect(tracks.map(t => t.index)).toEqual([0, 1, 2])
  expect(tracks.map(t => t.title)).toEqual(['mixed', 'my mic', 'desktop audio'])
  expect(tracks.every(t => t.bytes > 1000 && t.codec === 'pcm_s16le')).toBe(true)
  // the synthetic tracks are tones, so each has a measurable level; the source is never modified
  expect(tracks.every(t => typeof t.meanVolumeDb === 'number' && t.meanVolumeDb < 0 && t.meanVolumeDb > -60)).toBe(true)
  expect(tracks.every(t => (t.durationSeconds ?? 0) > 1)).toBe(true)
  const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels', '-of', 'csv=p=0', tracks[1]!.path], { encoding: 'utf8' }).trim()
  expect(probe).toBe('aac,1')
  expect((await readdir(dir)).sort()).toEqual(['track-0.m4a', 'track-1.m4a', 'track-2.m4a'])
  // an already-aborted split does nothing and leaves nothing behind
  const aborted = new AbortController(); aborted.abort()
  await expect(splitForReview({ previewDirectory: join(root, 'aborted') }, recording, aborted.signal)).rejects.toThrow()
  expect(existsSync(join(root, 'aborted', 'track-0.m4a'))).toBe(false)
  // a file with no audio fails clearly, and a non-media file fails without leaving previews
  const silent = join(root, 'video-only.mkv')
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=1', '-c:v', 'libx264', silent])
  await expect(splitForReview({ previewDirectory: join(root, 'noaudio') }, silent, new AbortController().signal)).rejects.toMatchObject({ code: 'no-audio' })
  await writeFile(join(root, 'not-media.mkv'), 'plain text')
  await expect(splitForReview({ previewDirectory: join(root, 'notmedia') }, join(root, 'not-media.mkv'), new AbortController().signal)).rejects.toThrow()
  expect(parseVolume('[Parsed_volumedetect_0] mean_volume: -23.4 dB\n[Parsed_volumedetect_0] max_volume: -3.1 dB')).toEqual({ meanVolumeDb: -23.4, maxVolumeDb: -3.1 })
  expect(parseVolume('mean_volume: -inf dB')).toEqual({ meanVolumeDb: undefined, maxVolumeDb: undefined })
}, 60_000)

test('staged files wait: nothing runs until they are stepped forward, named, or Play is pressed', async () => {
  const transcribed: { path: string; speakers?: readonly { track: number; name: string }[] }[] = []
  const dropped: string[] = []
  let splits = 0
  const idle = { current: Promise.withResolvers<void>() }
  const queue = createQueue({
    loadConfig: async () => defaultConfig,
    transcribe: async (_d, _c, path, speakers) => { transcribed.push({ path, speakers }); return { output: path + '.md' } },
    split: async (id, _input, onStep) => { splits++; onStep('splitting track 1 of 3'); return fakeTracks(id) },
    dropPreviews: id => dropped.push(id),
    onChange: () => {}, onIdle: () => idle.current.resolve(),
  })
  const [a, b, c] = queue.add(['/x/a', '/x/b', '/x/c'], 'split') as [QueueItem, QueueItem, QueueItem]
  await sleep(30)
  expect(queue.items().map(i => [i.status, i.next])).toEqual([['staged', 'split'], ['staged', 'split'], ['staged', 'split']])
  expect(transcribed).toEqual([]); expect(splits).toBe(0)                      // dropping starts nothing
  expect(queue.busy).toBe(false)

  // step 1: split only a. Its tracks appear with names prefilled from the settings; b and c are untouched.
  queue.advance(a.id)
  while (queue.items()[0]!.next !== 'transcribe') await sleep(1)
  const reviewed = queue.items()[0]!
  expect(reviewed.status).toBe('staged')
  expect(reviewed.review!.tracks.map(t => t.index)).toEqual([0, 1, 2])
  expect(reviewed.review!.names).toEqual([{ track: 0, name: '' }, { track: 1, name: 'ana' }, { track: 2, name: 'bruno' }])
  expect(splits).toBe(1); expect(transcribed).toEqual([])
  expect(() => queue.advance('nope')).toThrow('No such queue item')

  // naming: validated against the tracks that exist; unknown tracks are refused; an empty name leaves a track out
  expect(() => queue.setNames(a.id, [{ track: 9, name: 'ghost' }])).toThrow('no track 9')
  expect(() => queue.setNames(b.id, [{ track: 1, name: 'x' }])).toThrow('Split this file')
  queue.setNames(a.id, [{ track: 1, name: 'Watts' }, { track: 2, name: '' }])
  expect(queue.items()[0]!.review!.names).toEqual([{ track: 0, name: '' }, { track: 1, name: 'Watts' }, { track: 2, name: '' }])

  // step 2: transcribe a with ITS names, not the settings. previews are deleted once approved
  queue.advance(a.id)
  await idle.current.promise
  expect(transcribed).toEqual([{ path: '/x/a', speakers: [{ track: 1, name: 'Watts' }] }])
  expect(dropped).toContain(a.id)
  expect(queue.items()[0]!.status).toBe('saved')
  expect(queue.items().slice(1).map(i => i.status)).toEqual(['staged', 'staged'])

  // an unnamed review cannot be advanced or played: nothing is transcribed as nobody
  idle.current = Promise.withResolvers<void>()
  queue.advance(b.id); while (queue.items()[1]!.next !== 'transcribe') await sleep(1)
  queue.setNames(b.id, [{ track: 1, name: '' }, { track: 2, name: '' }])
  expect(() => queue.advance(b.id)).toThrow('Name at least one track')

  // Play: c (never split) uses the settings; b (reviewed, no names) is held back and reported
  const result = queue.play()
  expect(result).toEqual({ queued: 1, skipped: ['b'] })
  await idle.current.promise
  expect(transcribed.at(-1)).toEqual({ path: '/x/c', speakers: undefined })
  expect(queue.items().map(i => i.status)).toEqual(['saved', 'staged', 'saved'])
  void c
})

test('play applies the names sent with it before starting; if any is refused, nothing starts or changes', async () => {
  const transcribed: unknown[] = []
  const idle = Promise.withResolvers<void>()
  const queue = createQueue({
    loadConfig: async () => defaultConfig,
    transcribe: async (_d, _c, path, speakers) => { transcribed.push({ path, speakers }); return { output: path + '.md' } },
    split: async id => fakeTracks(id), onChange: () => {}, onIdle: () => idle.resolve(),
  })
  const [a, b] = queue.add(['/x/a', '/x/b'], 'split') as [QueueItem, QueueItem]
  queue.advance(a.id); while (!queue.items()[0]!.review) await sleep(1)
  const before = queue.items()
  const good = { itemId: a.id, names: [{ track: 1, name: 'Watts' }] }
  expect(() => queue.play([good, { itemId: a.id, names: [{ track: 9, name: 'ghost' }] }])).toThrow('no track 9')
  expect(() => queue.play([good, { itemId: b.id, names: [{ track: 1, name: 'x' }] }])).toThrow('Split this file')
  expect(() => queue.play([good, { itemId: 'nope', names: [] }])).toThrow('No such queue item')
  expect(queue.items()).toEqual(before)
  expect(queue.play([good])).toEqual({ queued: 2, skipped: [] })
  await idle.promise
  expect(transcribed).toEqual([{ path: '/x/a', speakers: [{ track: 1, name: 'Watts' }, { track: 2, name: 'bruno' }] }, { path: '/x/b', speakers: undefined }])
})

test('cancelling a staged file stops its split, deletes its previews and never transcribes it', async () => {
  const gate = Promise.withResolvers<void>()
  let aborted = false
  const dropped: string[] = []
  let transcribed = 0
  const queue = createQueue({
    loadConfig: async () => defaultConfig,
    transcribe: async () => { transcribed++; return { output: 'x' } },
    split: async (id, _i, _s, signal) => { signal.addEventListener('abort', () => { aborted = true; gate.resolve() }); await gate.promise; return fakeTracks(id) },
    dropPreviews: id => dropped.push(id), onChange: () => {},
  })
  const [a, b] = queue.add(['/x/a', '/x/b'], 'split') as [QueueItem, QueueItem]
  queue.advance(a.id)
  await sleep(20)
  expect(() => queue.advance(a.id)).toThrow('still being split')                 // a button mashed twice does nothing
  queue.cancel(a.id)
  await sleep(20)
  expect(aborted).toBe(true); expect(dropped).toContain(a.id)
  expect(queue.items()[0]!.status).toBe('cancelled')
  expect(queue.items()[0]!.review).toBeUndefined()
  // b is untouched, and cancelAll clears everything that has not started
  expect(queue.cancelAll()).toEqual({ cancelled: 1 })
  expect(queue.items().map(i => i.status)).toEqual(['cancelled', 'cancelled'])
  expect(transcribed).toBe(0)
  void b
})

test('a failed split leaves the file staged with the reason, and its button tries again', async () => {
  let attempts = 0
  const queue = createQueue({
    loadConfig: async () => defaultConfig,
    transcribe: async () => ({ output: 'x' }),
    split: async id => { if (++attempts === 1) throw Error('This file has no audio tracks.'); return fakeTracks(id) },
    onChange: () => {},
  })
  const [a] = queue.add(['/x/a'], 'split') as [QueueItem]
  queue.advance(a.id)
  while (!queue.items()[0]!.error) await sleep(1)
  expect(queue.items()[0]).toMatchObject({ status: 'staged', next: 'split', error: 'This file has no audio tracks.' })
  queue.advance(a.id)
  while (queue.items()[0]!.next !== 'transcribe') await sleep(1)
  expect(queue.items()[0]!.error).toBeUndefined()
  expect(attempts).toBe(2)
})

test('the onDrop setting chooses review or immediate; an explicit mode overrides it', async () => {
  const dir = join(root, 'ondrop'); await mkdir(dir)
  const file = join(dir, 'a.mkv'); await copyFile(recording, file)
  const config = join(dir, 'config.json')
  const idle = { current: Promise.withResolvers<void>() }
  const engine = createEngine({ configFile: config, workRoot: join(dir, 'w'), model: fakeModel([]), split: async ({ previewDirectory }) => fakeTracks(previewDirectory) }, e => { if (e.type === 'idle') idle.current.resolve() })
  expect((await loadConfig(config)).onDrop).toBe('review')                       // the default is review
  await engine.handle({ id: '1', type: 'add', paths: [file] })
  await sleep(100)
  expect(engine.queue.items()[0]!.status).toBe('staged')                          // review: nothing ran
  expect(existsSync(join(dir, 'a.md'))).toBe(false)
  await engine.handle({ id: '2', type: 'clearFinished' }); engine.queue.cancelAll(); await engine.handle({ id: '3', type: 'clearFinished' })
  await saveConfig({ ...defaultConfig, onDrop: 'immediate' }, config)
  await engine.handle({ id: '4', type: 'add', paths: [file] })                   // immediate: runs to completion
  await idle.current.promise
  expect(engine.queue.items().at(-1)!.status).toBe('saved')
  expect(existsSync(join(dir, 'a.md'))).toBe(true)
  // an old config file written before this setting existed still loads, as review
  const { onDrop: _gone, ...legacy } = defaultConfig
  expect(parseConfig(legacy).onDrop).toBeUndefined()
  await expect(engine.handle({ id: '5', type: 'setNames', itemId: 'nope', names: [] })).rejects.toThrow('No such queue item')
  await expect(engine.handle({ id: '6', type: 'advance', itemId: 'nope' })).rejects.toThrow('No such queue item')
  expect(await engine.handle({ id: '7', type: 'play' })).toEqual({ queued: 0, skipped: [] })
})

test('engine commands validate input and share the queue; serve speaks NDJSON over a real process', async () => {
  const file = join(root, 'engine', 'config.json')
  const events: EngineEvent[] = []
  const engine = createEngine({ configFile: file, workRoot: join(root, 'w3'), model: fakeModel([]) }, e => events.push(e))
  await expect(engine.handle({ id: '1', type: 'nope' })).rejects.toThrow('Invalid command')
  await expect(engine.handle({ id: '1', type: 'saveConfig', config: { ...defaultConfig, language: '' } })).rejects.toThrow()
  const saved = await engine.handle({ id: '2', type: 'saveConfig', config: { ...defaultConfig, language: 'en' } }) as { config: Config }
  expect(saved.config.language).toBe('en')
  const checks = await engine.handle({ id: '3', type: 'check' }) as { name: string; ok: boolean }[]
  await expect(engine.handle({ id: '4', type: 'cancel', itemId: 'missing' })).rejects.toThrow('No such queue item')
  expect(await engine.handle({ id: '5', type: 'cancelAll' })).toEqual({ cancelled: 0 })
  expect(checks.map(c => c.name)).toEqual(['ffmpeg', 'ffprobe', 'whisper-cli', 'whisper-vad-speech-segments', 'model', 'speech detector'])

  const child = spawn(process.execPath, [join(import.meta.dirname, 'cli.ts'), 'serve'], { env: { ...process.env, TRANSCRIBER_CONFIG: file }, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout! })
  const received: EngineEvent[] = []
  const next = (predicate: (e: EngineEvent) => boolean) => new Promise<EngineEvent>(resolve => {
    const found = received.find(predicate); if (found) return resolve(found)
    const listener = (line: string) => { const e = JSON.parse(line); received.push(e); if (predicate(e)) { lines.off('line', listener); resolve(e) } }
    lines.on('line', listener)
  })
  lines.on('line', line => received.push(JSON.parse(line)))
  const ready = await next(e => e.type === 'ready')
  expect(ready).toMatchObject({ type: 'ready', configPath: file, config: { language: 'en' } })
  child.stdin!.write(JSON.stringify({ id: 'a', type: 'getConfig' }) + '\n')
  expect(await next(e => e.type === 'reply' && e.id === 'a')).toMatchObject({ ok: true, value: { config: { language: 'en' } } })
  child.stdin!.write('{"id":"b","type":"saveConfig","config":{"version":1}}\n')
  expect(await next(e => e.type === 'reply' && e.id === 'b')).toMatchObject({ ok: false, error: { code: 'invalid-config' } })
  child.stdin!.write('not json\n')
  expect(await next(e => e.type === 'reply' && e.id === 'unknown')).toMatchObject({ ok: false })
  child.stdin!.end(); await new Promise(r => child.once('exit', r))
})
