import { useEffect, useState, type KeyboardEvent } from 'react'
import type { QueueItem, Result, TrackName, TrackPreview } from '../../../core/contract'
import type { PlayerState } from '../player'
import { trackKey } from '../player'
import { useSession } from '../provider'
import { useStore } from '../store'
import { Icon, Spinner, type IconName } from './icons'

const finished = (item: QueueItem) => item.status === 'saved' || item.status === 'failed' || item.status === 'cancelled'
const waiting = (item: QueueItem) => item.status === 'staged' || item.status === 'queued'
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

// ---- review panel

export type ReviewView = {
  /** What each name field shows: the text being typed where there is some, otherwise the saved name. */
  names: Readonly<Record<number, string>>
  /** Why the last change to the names was not saved. The typed text is still in the fields. */
  error?: string
  player?: PlayerState
  /** Absent: tracks cannot be played here (no listening copies were supplied). */
  onTogglePlay?: (track: TrackPreview) => void
  onSeek?: (seconds: number) => void
  onName?: (track: number, value: string) => void
  onTranscribe?: () => void
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
/** "0:06 · −21 dB", or "silent" so an empty track is obvious before anyone plays it. */
function trackSummary(track: TrackPreview) {
  const time = track.durationSeconds === undefined ? '—' : clock(track.durationSeconds)
  return track.meanVolumeDb === undefined || track.meanVolumeDb <= -60 ? `${time} · silent` : `${time} · ${Math.round(track.meanVolumeDb)} dB`
}

/** The review step: every track of the recording, with a way to hear it and a place to name it. Renders its inputs; fetches nothing. */
export function ReviewPanelView({ item, view }: { item: QueueItem; view: ReviewView }) {
  const review = item.review
  if (!review) return null
  const anyNamed = review.tracks.some(track => (view.names[track.index] ?? '').trim())
  return (
    <div className="review" data-review={item.id}>
      <ul className="tracks">
        {review.tracks.map(track => {
          const active = view.player?.key === trackKey(item.id, track.index)
          const playing = active && view.player!.playing
          return (
            <li key={track.index} className="track" data-track={track.index}>
              <button type="button" className="icon-button play-track" disabled={!view.onTogglePlay} onClick={() => view.onTogglePlay?.(track)}
                aria-label={`${playing ? 'Pause' : 'Play'} track ${track.index}`} title={playing ? 'Pause' : 'Listen to this track'}>
                <Icon name={playing ? 'pause' : 'play'} size={16} />
              </button>
              <div className="track-info">
                <span className="track-title">Track {track.index}{track.title ? ` · ${track.title}` : ''}</span>
                {active
                  ? <input type="range" className="seek" min={0} max={Math.max(view.player!.duration, 0.1)} step={0.05} value={view.player!.position}
                      onChange={event => view.onSeek?.(Number(event.target.value))} aria-label={`Position in track ${track.index}`} />
                  : <span className="track-summary">{trackSummary(track)}</span>}
                {active && view.player!.error && <span className="error-text">{view.player!.error}</span>}
              </div>
              <input type="text" className="name-field" placeholder="Skip" autoComplete="off" spellCheck={false} maxLength={200}
                value={view.names[track.index] ?? ''} onChange={event => view.onName?.(track.index, event.target.value)} aria-label={`Name for track ${track.index}`} />
            </li>
          )
        })}
      </ul>
      {view.error && <p className="error-text" role="alert" data-slot="names-error">Not saved: {view.error}</p>}
      <div className="review-footer">
        <p className="hint">{anyNamed ? 'Leave a name empty to skip that track.' : 'Name at least one track to transcribe this file.'}</p>
        <button type="button" className="button prominent" data-action="transcribe" disabled={!anyNamed} onClick={view.onTranscribe}
          title="Add this file to the queue with these names. Other files are not affected.">Transcribe This File</button>
      </div>
    </div>
  )
}

// ---- one row

export type RowView = ReviewView & {
  onSplit?: () => void
  onCancel?: () => void
  onRemove?: () => void
  onRetry?: () => void
  /** Present only where the file can be shown (the native app). */
  onReveal?: () => void
}

function statusIcon(item: QueueItem): { icon?: IconName; busy?: boolean; tone: string; label: string } {
  switch (item.status) {
    case 'staged': return item.step ? { busy: true, tone: 'accent', label: 'Splitting' } : { icon: item.review ? 'wave' : 'waiting', tone: 'accent', label: 'Waiting for you' }
    case 'queued': return { icon: 'clock', tone: 'muted', label: 'Waiting its turn' }
    case 'processing': return { busy: true, tone: 'accent', label: 'Transcribing' }
    case 'saved': return { icon: 'done', tone: 'good', label: 'Saved' }
    case 'failed': return { icon: 'warning', tone: 'warn', label: 'Failed' }
    case 'cancelled': return { icon: 'close', tone: 'muted', label: 'Cancelled' }
  }
}
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

function Detail({ item, view }: { item: QueueItem; view: RowView }) {
  switch (item.status) {
    case 'staged':
      if (item.error) return <span className="detail error-text">{item.error}</span>
      if (item.step) return <span className="detail">{sentence(item.step)}…</span>
      if (item.review) return <span className="detail">{item.review.tracks.length} tracks · listen, then name who is speaking</span>
      return <span className="detail">Ready · split tracks to hear them, or press Play</span>
    case 'queued': return <span className="detail">Waiting</span>
    case 'processing': return <span className="detail">{sentence(item.step ?? 'transcribing')}</span>
    case 'saved': return view.onReveal
      ? <button type="button" className="detail link" onClick={view.onReveal} title={'Show in Finder: ' + item.output}>{baseName(item.output ?? '')}</button>
      : <span className="detail" title={item.output}>{baseName(item.output ?? '')}</span>
    case 'failed': return <span className="detail error-text">{item.error ?? 'Failed'}</span>
    case 'cancelled': return <span className="detail">Cancelled</span>
  }
}

/** One file in the queue. Renders its inputs; fetches nothing, knows no route and no window. */
export function QueueRowView({ item, view }: { item: QueueItem; view: RowView }) {
  const status = statusIcon(item)
  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    // Delete on a focused row: a waiting file is cancelled, a finished one removed, a running one is left alone.
    if (event.target !== event.currentTarget || (event.key !== 'Delete' && event.key !== 'Backspace')) return
    event.preventDefault()
    if (waiting(item)) view.onCancel?.(); else if (finished(item)) view.onRemove?.()
  }
  return (
    <li className="row" data-item={item.id} data-status={item.status} tabIndex={0} onKeyDown={onKeyDown} aria-label={`${item.name}, ${status.label}`}>
      <div className="row-main">
        <span className={'status ' + status.tone} role="img" aria-label={status.label}>{status.busy ? <Spinner /> : <Icon name={status.icon!} size={20} />}</span>
        <div className="row-text">
          <span className="row-name" title={item.path}>{item.name}</span>
          <Detail item={item} view={view} />
        </div>
        <div className="row-actions">
          {item.status === 'staged' && !item.review && (
            <button type="button" className="button" data-action="split" disabled={!!item.step} onClick={view.onSplit} aria-label={`${item.error ? 'Try again: split' : 'Split'} tracks of ${item.name}`}>
              {item.error ? 'Try Again' : 'Split Tracks'}
            </button>
          )}
          {item.status === 'failed' && (
            <button type="button" className="icon-button" data-action="retry" onClick={view.onRetry} aria-label={`Retry ${item.name}`} title="Run this file again with the names it had"><Icon name="retry" /></button>
          )}
          {waiting(item) && (
            <button type="button" className="icon-button quiet" data-action="cancel" onClick={view.onCancel} aria-label={`Cancel ${item.name}`} title="Cancel this file"><Icon name="close" /></button>
          )}
          {finished(item) && (
            <button type="button" className="icon-button quiet" data-action="remove" onClick={view.onRemove} aria-label={`Remove ${item.name} from the list`} title="Remove from this list. The transcript is not touched."><Icon name="close" /></button>
          )}
        </div>
      </div>
      {item.status === 'staged' && item.review && <ReviewPanelView item={item} view={view} />}
    </li>
  )
}

// ---- who supplies the data

export type RowActions = {
  /** `names` are applied first when given. A resolved failure is a failure: the row keeps what was typed. */
  advance?: (itemId: string, names?: TrackName[]) => Promise<Result<unknown>> | void
  setNames?: (itemId: string, names: TrackName[]) => Promise<Result<unknown>> | void
  cancel?: (itemId: string) => void
  remove?: (itemId: string) => void
  retry?: (itemId: string) => void
}
export type QueueRowProps =
  | { itemId: string; item?: never; actions?: never }
  | { item: QueueItem; actions?: RowActions; itemId?: never }

/** `itemId`: the row follows that file on the server. `item`: it renders exactly that, and asks nobody. */
export function QueueRow(props: QueueRowProps) {
  return props.item !== undefined ? <SuppliedRow item={props.item} actions={props.actions ?? {}} /> : <ServerRow itemId={props.itemId} />
}
export type ReviewPanelProps = QueueRowProps
/** The review step on its own, for a shell that shows it elsewhere (a drawer, a page section). Same two ways to supply the file. */
export function ReviewPanel(props: ReviewPanelProps) {
  return props.item !== undefined ? <SuppliedRow item={props.item} actions={props.actions ?? {}} panelOnly /> : <ServerRow itemId={props.itemId} panelOnly />
}

const namesOf = (item: QueueItem, typed: Readonly<Record<number, string>>) =>
  Object.fromEntries((item.review?.names ?? []).map(n => [n.track, typed[n.track] ?? n.name]))

/** The caller owns the file. The row keeps what is typed until the caller's own save accepts it. */
function SuppliedRow({ item, actions, panelOnly }: { item: QueueItem; actions: RowActions; panelOnly?: boolean }) {
  const [typed, setTyped] = useState<Readonly<Record<number, string>>>({})
  const [error, setError] = useState<string>()
  const settle = async (outcome: Promise<Result<unknown>> | void, typedThen: Readonly<Record<number, string>>) => {
    const result = await outcome
    if (!result) return
    if (!result.ok) return setError(result.failure.message)
    setError(undefined)
    // Saved: the supplied item is the truth again, unless something newer was typed meanwhile.
    setTyped(current => Object.fromEntries(Object.entries(current).filter(([track, value]) => typedThen[Number(track)] !== value)))
  }
  const view: RowView = {
    names: namesOf(item, typed), error,
    onName: (track, value) => { const next = { ...typed, [track]: value }; setTyped(next); void settle(actions.setNames?.(item.id, [{ track, name: value }]), next) },
    onTranscribe: () => void settle(actions.advance?.(item.id, Object.entries(typed).map(([track, name]) => ({ track: Number(track), name }))), typed),
    onSplit: () => void settle(actions.advance?.(item.id), typed),
    onCancel: () => actions.cancel?.(item.id), onRemove: () => actions.remove?.(item.id), onRetry: () => actions.retry?.(item.id),
  }
  return panelOnly ? <ReviewPanelView item={item} view={view} /> : <QueueRowView item={item} view={view} />
}

function ServerRow({ itemId, panelOnly }: { itemId: string; panelOnly?: boolean }) {
  const session = useSession()
  const { client, names, player } = session
  const item = useStore(client.state).items.find(candidate => candidate.id === itemId)
  const drafts = useStore(names.store)[itemId]
  const playing = useStore(player.store)
  const savedNames = JSON.stringify(item?.review?.names ?? null)
  // The server's names changed (this window's own save, or another window): unsaved text stays, the rest follows.
  useEffect(() => { names.reconcile(itemId) }, [names, itemId, savedNames])
  const reviewing = item?.status === 'staged' && !!item.review
  useEffect(() => {
    if (reviewing) return
    // Left review (approved, cancelled, removed): its drafts and its sound go with it.
    names.forget(itemId)
    if (player.store.get().key?.startsWith(itemId + ':')) player.stop()
  }, [reviewing, names, player, itemId])
  if (!item) return null

  const act = async (run: () => Promise<Result<unknown>>) => { const result = await run(); if (!result.ok) session.report(result.failure.message) }
  const view: RowView = {
    names: namesOf(item, Object.fromEntries(Object.entries(drafts?.tracks ?? {}).map(([track, draft]) => [track, draft.value]))),
    error: drafts?.error,
    player: playing,
    onTogglePlay: track => { if (track.ticket) player.toggle(trackKey(item.id, track.index), client.previewUrl(track.ticket)) },
    onSeek: seconds => player.seek(seconds),
    onName: (track, value) => names.edit(item.id, track, value),
    async onTranscribe() {
      // A button pressed right after typing must see that text: wait for it, and send along anything still unsaved.
      const unsaved = await names.flush(item.id)
      const result = await client.call('queue.advance', { itemId: item.id, ...(unsaved.length ? { names: unsaved } : {}) })
      // Not approved: the file stays in review with every name as typed, and says why.
      if (!result.ok) names.setError(item.id, result.failure.message)
    },
    onSplit: () => void act(() => client.call('queue.advance', { itemId: item.id })),
    onCancel: () => void act(() => client.call('queue.cancel', { itemId: item.id })),
    onRemove: () => void act(() => client.call('queue.remove', { itemId: item.id })),
    onRetry: () => void act(() => client.call('queue.retry', { itemId: item.id })),
    // Only the app can show a file in Finder. It is told which row, not which path: it looks the path up itself.
    onReveal: session.shell && item.status === 'saved' ? () => session.shell!.post({ type: 'reveal', itemId: item.id }) : undefined,
  }
  return panelOnly ? <ReviewPanelView item={item} view={view} /> : <QueueRowView item={item} view={view} />
}

// ---- the list

export type QueueState = { status: 'loading' } | { status: 'ready'; ids: readonly string[] }

/** The list frame: loading, empty, or rows in the order given (oldest first, so the next file to run is at the top). */
export function QueueView({ state, renderRow, onAdd }: { state: QueueState; renderRow: (id: string) => React.ReactNode; onAdd?: () => void }) {
  if (state.status === 'loading') return <div className="empty" aria-busy="true"><Spinner /><p>Connecting…</p></div>
  if (!state.ids.length) {
    return (
      <div className="empty" data-slot="empty">
        <Icon name="wave" size={40} />
        <h2>Drop Recordings Here</h2>
        <p>Dropped files wait for you. Split their tracks, name each speaker, then press Play.</p>
        <button type="button" className="button large" data-action="add-empty" onClick={onAdd}>Add Recordings…</button>
      </div>
    )
  }
  return <ul className="rows" aria-label="Recordings">{state.ids.map(renderRow)}</ul>
}

export type QueueProps =
  | { source: 'server'; items?: never; actions?: never; onAdd?: () => void }
  | { items: readonly QueueItem[]; actions?: RowActions; onAdd?: () => void; source?: never }

/** `source="server"`: the list follows the server. `items`: it renders those (an empty list is a list), and asks nobody. */
export function Queue(props: QueueProps) {
  if (props.items !== undefined) {
    const { items, actions } = props
    return <QueueView state={{ status: 'ready', ids: items.map(i => i.id) }} onAdd={props.onAdd}
      renderRow={id => <QueueRow key={id} item={items.find(i => i.id === id)!} actions={actions} />} />
  }
  return <ServerQueue onAdd={props.onAdd} />
}
function ServerQueue({ onAdd }: { onAdd?: () => void }) {
  const state = useStore(useSession().client.state)
  // A reconnect keeps showing what was there; only a first connection has nothing to show.
  const loading = state.connection === 'connecting'
  return <QueueView state={loading ? { status: 'loading' } : { status: 'ready', ids: state.items.map(i => i.id) }} onAdd={onAdd} renderRow={id => <QueueRow key={id} itemId={id} />} />
}
