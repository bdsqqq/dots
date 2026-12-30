import { useEffect, useRef, useState } from 'react'
import type { QueueItem } from '../../../core/contract'
import { useSession } from '../provider'
import { useStore } from '../store'
import { Dialog } from './Dialog'
import { Icon } from './icons'

export type Counts = { staged: number; waiting: number; running: number; finished: number; total: number }
export const countsOf = (items: readonly QueueItem[]): Counts => ({
  staged: items.filter(i => i.status === 'staged').length,
  waiting: items.filter(i => i.status === 'queued').length,
  running: items.filter(i => i.status === 'processing').length,
  finished: items.filter(i => i.status === 'saved' || i.status === 'failed' || i.status === 'cancelled').length,
  total: items.length,
})
/** "2 ready, 1 running, 3 waiting", "Queue finished", or nothing for an empty list. */
export function summaryOf(counts: Counts): string {
  const parts = [counts.staged ? `${counts.staged} ready` : '', counts.running ? '1 running' : '', counts.waiting ? `${counts.waiting} waiting` : ''].filter(Boolean)
  return parts.length ? parts.join(', ') : counts.total ? 'Queue finished' : ''
}

export type ToolbarActions = { add?: () => void; play?: () => void; clearFinished?: () => void; cancelAll?: () => void; settings?: () => void }
export type ToolbarProps =
  | { source: 'server'; counts?: never; actions?: Pick<ToolbarActions, 'add' | 'settings'> }
  | { counts: Counts; actions?: ToolbarActions; source?: never }

/** Used by id of its source (`source="server"`): counts come from the server. Given `counts`: it renders them and asks nobody. */
export function Toolbar(props: ToolbarProps) {
  return props.counts !== undefined ? <ToolbarView counts={props.counts} actions={props.actions ?? {}} /> : <ServerToolbar actions={props.actions ?? {}} />
}

function ServerToolbar({ actions }: { actions: Pick<ToolbarActions, 'add' | 'settings'> }) {
  const session = useSession()
  const items = useStore(session.client.state).items
  const report = (result: { ok: true } | { ok: false; failure: { message: string } }) => { if (!result.ok) session.report(result.failure.message) }
  return <ToolbarView counts={countsOf(items)} actions={{
    ...actions,
    async play() {
      // What was typed a moment ago (names, settings) applies to these files.
      const [drafts] = await Promise.all([
        Promise.all(session.names.ids().map(async itemId => ({ itemId, names: await session.names.flush(itemId) }))),
        session.settings.flush(),
      ])
      // Names whose own save failed go along with Play, so no file runs without them.
      // A file that left review meanwhile (another window ran or cancelled it) has nothing left to name.
      const reviewing = new Set(session.client.state.get().items.filter(i => i.status === 'staged' && i.review).map(i => i.id))
      const unsaved = drafts.filter(draft => draft.names.length && reviewing.has(draft.itemId))
      const result = await session.client.call('queue.play', unsaved.length ? { names: unsaved } : {})
      if (!result.ok) return session.report(result.failure.message)
      if (result.value.skipped.length) session.report(`Not started: ${result.value.skipped.join(', ')}. Name at least one track in each, or cancel them.`)
    },
    async clearFinished() { report(await session.client.call('queue.clearFinished', {})) },
    async cancelAll() { report(await session.client.call('queue.cancelAll', {})) },
  }} />
}

/**
 * One structure at every width. What gives way as the container narrows is decided in CSS (container queries in app.css):
 * labels go first, then the summary moves to the bottom, then the secondary buttons move into "More". Add and Play never leave.
 */
export function ToolbarView({ counts, actions }: { counts: Counts; actions: ToolbarActions }) {
  const [confirming, setConfirming] = useState(false)
  const [menu, setMenu] = useState(false)
  const more = useRef<HTMLDivElement>(null)
  const summary = summaryOf(counts)
  const hasWork = counts.staged + counts.waiting + counts.running > 0
  // Only a running file loses work, so only then ask first; waiting files are removed immediately.
  const cancelAll = () => { setMenu(false); if (counts.running > 0) setConfirming(true); else actions.cancelAll?.() }
  useEffect(() => {
    if (!menu) return
    const close = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === 'Escape' : !more.current?.contains(event.target as Node)) setMenu(false) }
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close) }
  }, [menu])
  const secondary = [
    { key: 'clear', label: 'Clear Finished', icon: 'sweep' as const, disabled: counts.finished === 0, run: () => { setMenu(false); actions.clearFinished?.() }, title: 'Remove finished rows from this list. Transcripts on disk are not touched.' },
    { key: 'cancel-all', label: 'Cancel All', icon: 'stop' as const, disabled: !hasWork, run: cancelAll, danger: true, title: 'Stop the current file and remove everything that has not finished. Finished transcripts are kept.' },
    { key: 'settings', label: 'Settings', icon: 'gear' as const, disabled: false, run: () => { setMenu(false); actions.settings?.() }, title: 'Settings (⌘,)' },
  ]
  return (
    <>
      <div className="toolbar" role="toolbar" aria-label="Queue">
        <button type="button" className="button" data-action="add" onClick={actions.add} title="Add recordings (⌘O)" aria-label="Add Recordings">
          <Icon name="plus" /><span className="label">Add Recordings</span>
        </button>
        <p className="summary" data-slot="summary" aria-live="polite">{summary}</p>
        <div className="cluster">
          {secondary.map(item => (
            <button key={item.key} type="button" className={'button inline-secondary' + (item.danger ? ' danger' : '')} data-action={item.key} disabled={item.disabled} onClick={item.run} title={item.title} aria-label={item.label}>
              <Icon name={item.icon} /><span className="label">{item.label}</span>
            </button>
          ))}
          <div className="more" ref={more}>
            <button type="button" className="button" data-action="more" aria-haspopup="menu" aria-expanded={menu} aria-label="More" title="More" onClick={() => setMenu(open => !open)}><Icon name="more" /></button>
            {menu && (
              <div className="menu" role="menu" aria-label="More">
                {secondary.map(item => (
                  <button key={item.key} type="button" role="menuitem" className={item.danger ? 'danger' : ''} data-menu-action={item.key} disabled={item.disabled} onClick={item.run}><Icon name={item.icon} />{item.label}</button>
                ))}
              </div>
            )}
          </div>
          <button type="button" className="button prominent" data-action="play" disabled={counts.staged === 0} onClick={actions.play} aria-label="Play"
            title={counts.staged === 0 ? 'Nothing is waiting' : 'Send every waiting file through the remaining steps (⌘↩). Files you named use those names; the rest use Settings.'}>
            <Icon name="play" /><span className="label">Play</span>
          </button>
        </div>
      </div>
      {confirming && (
        <Dialog label="Stop the current file and cancel everything?" onDismiss={() => setConfirming(false)} className="confirm">
          <h2>Stop the current file and cancel everything?</h2>
          <p>The file being transcribed stops and its progress is lost. Finished transcripts are kept.</p>
          <div className="dialog-actions">
            <button type="button" className="button" autoFocus onClick={() => setConfirming(false)}>Keep Running</button>
            <button type="button" className="button danger" data-action="confirm-cancel-all" onClick={() => { setConfirming(false); actions.cancelAll?.() }}>Stop and Cancel All</button>
          </div>
        </Dialog>
      )}
    </>
  )
}
