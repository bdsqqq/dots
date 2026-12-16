/**
 * The model files transcription needs, pinned by upstream revision and sha256.
 * Downloads are explicit (`transcriber models fetch`): a multi-gigabyte transfer never happens as a side effect
 * of installing, activating, or starting the server.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

export type ModelSpec = { name: string; file: string; url: string; sha256: string }

export const modelDirectory = () => process.env.TRANSCRIBER_MODEL_DIR ?? join(homedir(), '.cache/whisper.cpp')

export const models: readonly ModelSpec[] = [
  {
    name: 'model',
    file: 'ggml-large-v3-turbo.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo.bin',
    sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69',
  },
  {
    name: 'speech detector',
    file: 'ggml-silero-v6.2.0.bin',
    url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v6.2.0.bin',
    sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987',
  },
]

export type ModelState = { name: string; path: string; state: 'ok' | 'missing' | 'mismatch'; sha256?: string }

async function sha256(path: string) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

export async function verify(directory = modelDirectory(), specs = models): Promise<ModelState[]> {
  return Promise.all(specs.map(async spec => {
    const path = join(directory, spec.file)
    if (!(await stat(path).then(info => info.isFile(), () => false))) return { name: spec.name, path, state: 'missing' as const }
    const actual = await sha256(path)
    return { name: spec.name, path, state: actual === spec.sha256 ? 'ok' as const : 'mismatch' as const, sha256: actual }
  }))
}

/**
 * Downloads what is missing into `<file>.partial`, checks its hash, and only then moves it into place.
 * A file that is present with the wrong hash is reported, never overwritten: it may be someone's own build.
 */
export async function fetchModels(options: { directory?: string; specs?: readonly ModelSpec[]; log?: (line: string) => void; download?: (url: string) => Promise<Response> } = {}) {
  const directory = options.directory ?? modelDirectory(), specs = options.specs ?? models
  const log = options.log ?? (() => {}), download = options.download ?? (url => fetch(url, { redirect: 'follow' }))
  await mkdir(directory, { recursive: true })
  for (const state of await verify(directory, specs)) {
    const spec = specs.find(s => s.name === state.name)!
    if (state.state === 'ok') { log(`ok       ${state.name}  ${state.path}`); continue }
    if (state.state === 'mismatch') throw new Error(`${state.path} exists with sha256 ${state.sha256}, expected ${spec.sha256}; move it aside to download the pinned file`)
    const partial = state.path + '.partial'
    log(`fetching ${state.name}  ${spec.url}`)
    const response = await download(spec.url)
    if (!response.ok || !response.body) throw new Error(`download failed (${response.status}): ${spec.url}`)
    try {
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), createWriteStream(partial, { flags: 'w', mode: 0o644 }))
      const actual = await sha256(partial)
      if (actual !== spec.sha256) throw new Error(`downloaded ${spec.file} has sha256 ${actual}, expected ${spec.sha256}`)
      await rename(partial, state.path)
      log(`ok       ${state.name}  ${state.path}`)
    } finally { await rm(partial, { force: true }) }
  }
  return verify(directory, specs)
}
