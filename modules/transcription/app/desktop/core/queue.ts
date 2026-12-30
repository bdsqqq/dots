import { basename, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Config, SpeakerTrack } from './config.ts'
import type { TranscribeDeps } from './transcribe.ts'
import type { ItemNames, QueueItem, TrackName, TrackPreview } from './protocol.ts'

/** A queue item as it is written to disk: plus the speakers chosen in review, and names typed before listening copies were lost. */
export type PersistedItem = QueueItem & { speakers?: SpeakerTrack[]; rememberedNames?: TrackName[] }

export class QueueError extends Error {
  readonly code: 'not-found' | 'not-cancellable' | 'not-removable' | 'not-advanceable' | 'not-retryable' | 'busy' | 'no-names' | 'invalid-names'
  constructor(code: 'not-found' | 'not-cancellable' | 'not-removable' | 'not-advanceable' | 'not-retryable' | 'busy' | 'no-names' | 'invalid-names', message: string) { super(message); this.code = code }
}

export type QueueDeps = {
  /** Read on every job, so configuration saved mid-queue applies to the next file. */
  loadConfig: () => Promise<Config>
  /** `speakers` replaces the configured speakers for this one file (names chosen during review). */
  transcribe: (deps: Pick<TranscribeDeps, 'onStep'>, config: Config, input: string, speakers?: readonly SpeakerTrack[]) => Promise<{ output: string }>
  /** Stops the processes of the running job. Called repeatedly until the job settles. */
  stopWork?: () => void
  /** Extracts the listening copies for the review step. */
  split?: (id: string, input: string, onStep: (step: string) => void, signal: AbortSignal) => Promise<TrackPreview[]>
  /** Deletes a file's listening copies. Safe to call at any time, any number of times. */
  dropPreviews?: (id: string) => void
  onChange: (item: QueueItem) => void
  onRemove?: (ids: string[]) => void
  onIdle?: () => void
  now?: () => Date
  /** State restored from disk. Recovery (store.ts) has already settled anything that was running. */
  initial?: readonly PersistedItem[]
  /** Called after every change with the state worth keeping. */
  persist?: (items: PersistedItem[]) => void
}

/**
 * Files enter `staged` and wait for the user, or enter `queued` to be processed without asking.
 * Transcription is sequential: one recording at a time, because recognition competes for one GPU.
 * A failed file is reported and the queue continues with the next one.
 */
export function createQueue(deps: QueueDeps) {
  const items: QueueItem[] = []
  const cancelling = new Set<string>()
  const splitting = new Map<string, AbortController>()
  /** Speakers chosen during review, applied to that one file. Absent means "use the configured speakers". */
  const chosen = new Map<string, SpeakerTrack[]>()
  const now = deps.now ?? (() => new Date())
  let running = false
  /** Starts the retry loop for the running job; set while a job is active. */
  let hunt: (() => void) | undefined
  /** One extraction at a time: it is disk and CPU heavy, and previews are for a person reading one file at a time. */
  let splitLane: Promise<unknown> = Promise.resolve()
  /** Names typed for a file whose listening copies were lost; used if it runs as it is, or applied again once it is split. */
  const remembered = new Map<string, TrackName[]>()
  for (const { speakers, rememberedNames, ...item } of deps.initial ?? []) {
    items.push(item)
    if (speakers) chosen.set(item.id, speakers)
    if (rememberedNames) remembered.set(item.id, rememberedNames)
  }
  const snapshot = (): PersistedItem[] => items.map(i => ({ ...i, ...(chosen.has(i.id) ? { speakers: chosen.get(i.id)! } : {}), ...(remembered.has(i.id) ? { rememberedNames: remembered.get(i.id)! } : {}) }))
  const changed = () => deps.persist?.(snapshot())
  const update = (item: QueueItem, patch: Partial<QueueItem>) => { Object.assign(item, patch); deps.onChange({ ...item }); changed() }
  const finished = (i: QueueItem) => i.status === 'saved' || i.status === 'failed' || i.status === 'cancelled'
  const find = (id: string) => { const item = items.find(i => i.id === id); if (!item) throw new QueueError('not-found', 'No such queue item'); return item }

  /** Only finished rows can be dropped; waiting and running ones are cancelled instead. */
  function drop(ids: ReadonlySet<string>): string[] {
    const gone = items.filter(i => ids.has(i.id) && finished(i)).map(i => i.id)
    if (!gone.length) return []
    for (const id of gone) { items.splice(items.findIndex(i => i.id === id), 1); chosen.delete(id); remembered.delete(id) }
    deps.onRemove?.(gone); changed()
    return gone
  }

  function startSplit(item: QueueItem) {
    if (!deps.split) throw new QueueError('not-advanceable', 'Splitting is not available.')
    const controller = new AbortController()
    splitting.set(item.id, controller)
    update(item, { error: undefined, step: 'waiting to split' })
    const job = splitLane.then(async () => {
      if (controller.signal.aborted) return
      update(item, { step: 'splitting tracks' })
      const config = await deps.loadConfig()
      const tracks = await deps.split!(item.id, item.path, step => { if (!controller.signal.aborted) update(item, { step }) }, controller.signal)
      if (controller.signal.aborted) { deps.dropPreviews?.(item.id); return }
      // Start from the configured names where their track exists, so a familiar recording needs no typing.
      const kept = new Map((remembered.get(item.id) ?? []).map(n => [n.track, n.name]))
      remembered.delete(item.id)
      const names: TrackName[] = tracks.map(t => ({ track: t.index, name: kept.get(t.index) ?? (config.mode === 'split' ? config.speakers.find(s => s.track === t.index)?.name ?? '' : '') }))
      update(item, { review: { split: true, tracks, names }, next: 'transcribe', step: undefined })
    }).catch(error => {
      deps.dropPreviews?.(item.id)
      // The file stays staged with the reason shown; its button tries again.
      if (!controller.signal.aborted) update(item, { error: error instanceof Error ? error.message : String(error), step: undefined })
    }).finally(() => { if (splitting.get(item.id) === controller) splitting.delete(item.id) })
    splitLane = job
  }

  /** The speakers for one file: what the user named (also when its listening copies were lost since), or undefined to use the configuration. */
  function speakersFor(item: QueueItem): SpeakerTrack[] | undefined {
    const names = item.review?.names ?? remembered.get(item.id)
    if (!names) return undefined
    const named = names.map(n => ({ track: n.track, name: n.name.trim() })).filter(n => n.name)
    if (!named.length) throw new QueueError('no-names', `Name at least one track of ${item.name}. A track with no name is left out.`)
    return named
  }

  /** The review these names can be applied to, or the reason they cannot. Changes nothing. */
  function reviewFor(item: QueueItem, names: readonly TrackName[]) {
    if (item.status !== 'staged' || !item.review) throw new QueueError('not-advanceable', 'Split this file before naming its tracks.')
    const known = new Set(item.review.tracks.map(t => t.index))
    const bad = names.find(n => !known.has(n.track))
    if (bad) throw new QueueError('invalid-names', `This file has no track ${bad.track}.`)
    return item.review
  }

  function applyNames(item: QueueItem, names: readonly TrackName[]) {
    const review = reviewFor(item, names)
    const merged = new Map(review.names.map(n => [n.track, n.name]))
    for (const n of names) merged.set(n.track, n.name)
    update(item, { review: { ...review, names: review.tracks.map(t => ({ track: t.index, name: merged.get(t.index) ?? '' })) } })
  }

  function approve(item: QueueItem, speakers: SpeakerTrack[] | undefined) {
    // A split still in flight is no longer wanted: its previews would only be thrown away.
    splitting.get(item.id)?.abort()
    if (speakers) chosen.set(item.id, speakers)
    remembered.delete(item.id)
    deps.dropPreviews?.(item.id)
    update(item, { status: 'queued', review: undefined, next: undefined, step: undefined, error: undefined })
  }

  async function drain() {
    if (running) return
    running = true
    try {
      for (let item; (item = items.find(i => i.status === 'queued'));) {
        const current = item
        update(current, { status: 'processing', startedAt: now().toISOString(), step: 'starting' })
        // A killed job fails with whatever the dead process reported. Cancellation is decided here, not by that message.
        let stopper: ReturnType<typeof setInterval> | undefined
        // One kill can land between two child processes (ffmpeg exited, whisper not yet spawned),
        // so keep stopping until the job actually settles.
        const watch = () => { if (cancelling.has(current.id) && !stopper) { deps.stopWork?.(); stopper = setInterval(() => deps.stopWork?.(), 150) } }
        hunt = watch
        try {
          const config = await deps.loadConfig()
          if (cancelling.has(current.id)) throw new Error('cancelled before it started')
          watch()
          const job = deps.transcribe({ onStep: step => { if (!cancelling.has(current.id)) update(current, { step }); watch() } }, config, current.path, chosen.get(current.id))
          const { output } = await job
          // Finished before the stop took effect: the file exists, so say so.
          chosen.delete(current.id)
          update(current, { status: 'saved', output, step: undefined, finishedAt: now().toISOString() })
        } catch (error) {
          if (cancelling.has(current.id)) { chosen.delete(current.id); update(current, { status: 'cancelled', step: undefined, finishedAt: now().toISOString() }) }
          else update(current, { status: 'failed', error: error instanceof Error ? error.message : String(error), errorCode: typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : undefined, step: undefined, finishedAt: now().toISOString() })
        } finally { if (stopper) clearInterval(stopper); hunt = undefined; cancelling.delete(current.id) }
      }
    } finally { running = false }
    deps.onIdle?.()
  }

  return {
    /**
     * Paths already waiting or processing are not added twice.
     * `stage` holds the files for review ('split' = the next step splits tracks); without it they run at once,
     * including a file already staged, with the names it has. One reviewed but left unnamed refuses the whole call.
     */
    add(paths: readonly string[], stage?: 'split' | 'transcribe'): QueueItem[] {
      const resolved = paths.map(path => resolve(path))
      const active = (path: string) => items.find(i => i.path === path && (i.status === 'staged' || i.status === 'queued' || i.status === 'processing'))
      // Judged before anything is added or started.
      if (!stage) for (const path of resolved) { const item = active(path); if (item?.status === 'staged') speakersFor(item) }
      const added = resolved.map(path => {
        const existing = active(path)
        if (existing) {
          if (!stage && existing.status === 'staged') approve(existing, speakersFor(existing))
          return existing
        }
        const item: QueueItem = { id: randomUUID(), path, name: basename(path), status: stage ? 'staged' : 'queued', ...(stage ? { next: stage } : {}), queuedAt: now().toISOString() }
        items.push(item); deps.onChange({ ...item }); changed()
        return item
      })
      if (added.some(i => i.status === 'queued')) void drain()
      return added.map(i => ({ ...i }))
    },
    /** Performs a staged file's next step: split its tracks, or send it to the queue to be transcribed. */
    advance(id: string): QueueItem {
      const item = find(id)
      if (item.status !== 'staged') throw new QueueError('not-advanceable', 'This file is not waiting for a step.')
      if (splitting.has(id)) throw new QueueError('busy', 'This file is still being split.')
      if (item.next === 'split') startSplit(item)
      else { approve(item, speakersFor(item)); void drain() }
      return { ...item }
    },
    /** Names tracks of a staged file. An empty name leaves that track out of the transcript. */
    setNames(id: string, names: readonly TrackName[]): QueueItem {
      const item = find(id)
      applyNames(item, names)
      return { ...item }
    },
    /**
     * Sends every staged file on with what is known: the names given in review, otherwise the configured speakers.
     * A file that was reviewed but has no names stays staged and is reported, so nothing is transcribed as nobody.
     * `names` are applied first. They are all judged before anything changes: one that is refused starts nothing.
     */
    play(names: ItemNames = []): { queued: number; skipped: string[] } {
      const naming = names.map(n => ({ item: find(n.itemId), names: n.names }))
      for (const n of naming) reviewFor(n.item, n.names)
      for (const n of naming) applyNames(n.item, n.names)
      let queued = 0
      const skipped: string[] = []
      for (const item of items.filter(i => i.status === 'staged')) {
        let speakers: SpeakerTrack[] | undefined
        try { speakers = speakersFor(item) } catch { skipped.push(item.name); continue }
        approve(item, speakers); queued++
      }
      if (queued) void drain()
      return { queued, skipped }
    },
    /** Removes a file that has not started. A file already being transcribed is stopped only by cancelAll. */
    cancel(id: string): QueueItem {
      const item = find(id)
      if (item.status !== 'queued' && item.status !== 'staged') throw new QueueError('not-cancellable', item.status === 'processing' ? 'This file is already being transcribed. Use Cancel All to stop it.' : 'This file is already finished.')
      splitting.get(id)?.abort(); deps.dropPreviews?.(id); chosen.delete(id); remembered.delete(id)
      update(item, { status: 'cancelled', review: undefined, next: undefined, step: undefined, finishedAt: now().toISOString() })
      return { ...item }
    },
    /** Cancels every file that has not started and stops the running one. Finished transcripts are untouched. */
    cancelAll(): { cancelled: number } {
      let cancelled = 0
      for (const item of items) if (item.status === 'queued' || item.status === 'staged') {
        splitting.get(item.id)?.abort(); deps.dropPreviews?.(item.id); chosen.delete(item.id); remembered.delete(item.id)
        update(item, { status: 'cancelled', review: undefined, next: undefined, step: undefined, finishedAt: now().toISOString() }); cancelled++
      }
      const active = items.find(i => i.status === 'processing')
      if (active && !cancelling.has(active.id)) {
        cancelling.add(active.id); cancelled++
        update(active, { step: 'cancelling…' })
        hunt?.()
      }
      return { cancelled }
    },
    /** Sends a failed file through again, with the names it had. A transcript it already wrote is never overwritten. */
    retry(id: string): QueueItem {
      const item = find(id)
      if (item.status !== 'failed') throw new QueueError('not-retryable', 'Only a failed file can be retried.')
      update(item, { status: 'queued', error: undefined, errorCode: undefined, step: undefined, startedAt: undefined, finishedAt: undefined })
      void drain()
      return { ...item }
    },
    /** Continues with files that were approved before a restart. */
    resume() { if (items.some(i => i.status === 'queued')) void drain() },
    snapshot,
    /** True while a file is being split for review. */
    get splitting() { return splitting.size > 0 },
    /** Removes one finished row from the list. The transcript file, if any, is untouched. */
    remove(id: string): string[] {
      const item = find(id)
      if (!finished(item)) throw new QueueError('not-removable', 'This file is still in the queue. Cancel it first.')
      return drop(new Set([id]))
    },
    clearFinished: () => drop(new Set(items.filter(finished).map(i => i.id))),
    /** Drops finished rows whose id is in the set (used when their transcript has been deleted). */
    dropFinished: (ids: Iterable<string>) => drop(new Set(ids)),
    items: () => items.map(i => ({ ...i })),
    get busy() { return running },
  }
}
