import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { type } from 'arktype'
import { QueueItemSchema, SpeakerSchema, TrackNameSchema } from './contract.ts'
import type { PersistedItem } from './queue.ts'

const StateSchema = type({
  version: '1',
  revision: 'number.integer >= 0',
  items: QueueItemSchema.and({ 'speakers?': SpeakerSchema.array(), 'rememberedNames?': TrackNameSchema.array() }).array(),
})
export type State = { revision: number; items: PersistedItem[] }

export const interruptedMessage = 'The server stopped while this file was being transcribed. No transcript was recorded for it; check beside the recording, then retry to run it again.'

/**
 * What a restart may assume about state written by a server that is gone. Nothing is reported as done unless it was.
 *  - processing: it did not finish as far as we know, so it is failed ("interrupted") and waits for an explicit retry.
 *    It is never rerun by itself: a file that takes the server down would loop, and a transcript published in the
 *    last instant before the crash would be written twice.
 *  - queued: still queued; the caller resumes them.
 *  - staged, being split: back to "split" as its next step.
 *  - staged and split: kept only if every listening copy still exists; otherwise it must be split again,
 *    and the names typed for it are remembered and applied to the new split.
 */
export async function recover(items: readonly PersistedItem[], now = () => new Date()): Promise<{ items: PersistedItem[]; interrupted: PersistedItem[] }> {
  const interrupted: PersistedItem[] = []
  const recovered = await Promise.all(items.map(async (original): Promise<PersistedItem> => {
    const { step: _step, ...item } = original
    if (item.status === 'processing') {
      const failed: PersistedItem = { ...item, status: 'failed', error: interruptedMessage, errorCode: 'interrupted', finishedAt: now().toISOString() }
      interrupted.push(failed)
      return failed
    }
    if (item.status === 'staged' && item.review) {
      const present = await Promise.all(item.review.tracks.map(track => access(track.path).then(() => true, () => false)))
      if (present.every(Boolean)) return item
      const { review, ...rest } = item
      return { ...rest, next: 'split', rememberedNames: review.names }
    }
    return item
  }))
  return { items: recovered, interrupted }
}

/** Removes the hidden partial transcript an interrupted job may have left beside its recording. Published transcripts are never touched. */
export async function sweepPartials(input: string) {
  const directory = dirname(input), prefix = '.' + basename(input, extname(input)) + '.'
  const partial = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.partial$/
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (name.startsWith(prefix) && partial.test(name.slice(prefix.length))) await rm(join(directory, name), { force: true })
  }
}

/**
 * The queue on disk: one JSON file, replaced atomically. Only the server process opens it.
 * A file that cannot be read is moved aside and reported, never silently replaced.
 */
export async function openStore(file: string) {
  let state: State = { revision: 0, items: [] }
  let notice: string | undefined
  let text: string | undefined
  try { text = await readFile(file, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  if (text !== undefined) {
    let parsed: unknown
    try { parsed = StateSchema(JSON.parse(text)) } catch (error) { parsed = error }
    if (parsed instanceof type.errors || parsed instanceof Error) {
      const aside = join(dirname(file), `state.corrupt-${Date.now()}.json`)
      await rename(file, aside)
      notice = `The saved queue could not be read and was moved to ${aside}. The queue starts empty. (${parsed instanceof Error ? parsed.message : parsed.summary})`
    } else state = { revision: (parsed as State).revision, items: (parsed as State).items }
  }

  let pending: State | undefined
  let frozen = false
  let writing: Promise<void> = Promise.resolve()
  let failure: unknown
  async function write(next: State) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const staged = join(dirname(file), '.state-' + randomUUID() + '.tmp')
    // `step` is progress text of a process that will not exist after a restart.
    const items = next.items.map(({ step: _step, ...item }) => item)
    await writeFile(staged, JSON.stringify({ version: 1, revision: next.revision, items }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    await rename(staged, file)
  }
  function pump() {
    writing = writing.then(async () => {
      const next = pending; pending = undefined
      if (next) await write(next)
    }).catch(error => { failure = error })
  }
  return {
    initial: state,
    /** Set when the previous file was unreadable and moved aside. */
    notice,
    /** Records the latest state. Writes are serialized; intermediate states may be skipped, the last one never is. */
    set(next: State) { if (frozen) return; pending = next; pump() },
    /** Resolves once everything recorded so far is on disk; rejects if a write failed. */
    async flush() { await writing; if (pending) { pump(); await writing }; if (failure) { const error = failure; failure = undefined; throw error } },
    /** Shutting down: what is on disk now is what the next start sees, whatever the dying queue does next. */
    async freeze() { await this.flush().catch(() => {}); frozen = true },
  }
}
export type Store = Awaited<ReturnType<typeof openStore>>
