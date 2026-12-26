/**
 * Tests only (built with `vite build --mode test`, never shipped): every component rendered from SUPPLIED data,
 * with no provider and no server. A request made by this page is a bug; web/tests/components.e2e.ts fails on one.
 */
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Config, QueueItem, Result } from '../../core/contract'
import { PathPicker, type Listing } from './components/PathPicker'
import { Queue, QueueRow, ReviewPanel } from './components/Queue'
import { Settings } from './components/Settings'
import { Toolbar, countsOf } from './components/Toolbar'
import './app.css'

const at = '2026-01-01T00:00:00.000Z'
const track = (index: number, title: string, meanVolumeDb?: number) => ({ index, title, codec: 'aac', channels: 1, durationSeconds: 6, meanVolumeDb, path: '/nowhere/' + index, bytes: 100 })
const reviewed: QueueItem = {
  id: 'reviewed', path: '/recordings/2026-11-30 a very long recording name that has to give way before the buttons do.mkv', name: '2026-11-30 a very long recording name that has to give way before the buttons do.mkv',
  status: 'staged', next: 'transcribe', queuedAt: at,
  review: { split: true, tracks: [track(0, 'mixed', -21), track(1, 'my mic', -24), track(2, 'desktop audio')], names: [{ track: 0, name: '' }, { track: 1, name: 'ana' }, { track: 2, name: 'bruno' }] },
}
const items: QueueItem[] = [
  reviewed,
  { id: 'staged', path: '/recordings/staged.mkv', name: 'staged.mkv', status: 'staged', next: 'split', queuedAt: at },
  { id: 'queued', path: '/recordings/queued.mkv', name: 'queued.mkv', status: 'queued', queuedAt: at },
  { id: 'processing', path: '/recordings/processing.mkv', name: 'processing.mkv', status: 'processing', step: 'transcribing ana (1/2)', queuedAt: at },
  { id: 'saved', path: '/recordings/saved.mkv', name: 'saved.mkv', status: 'saved', output: '/recordings/saved.md', queuedAt: at },
  { id: 'failed', path: '/recordings/failed.mkv', name: 'failed.mkv', status: 'failed', error: 'No audio track 2 for bruno. This file has: 0 mixed', queuedAt: at },
  { id: 'cancelled', path: '/recordings/cancelled.mkv', name: 'cancelled.mkv', status: 'cancelled', queuedAt: at },
]
const config: Config = { version: 1, mode: 'split', onDrop: 'review', speakers: [{ track: 1, name: 'ana' }, { track: 2, name: 'bruno' }], language: 'pt', vocabulary: ['Watts'], model: '/models/model.bin', speechDetector: '/models/vad.bin', toolDirectories: ['/opt/homebrew/bin'] }
const listing: Listing = { directory: '/recordings', roots: ['/recordings', '/Volumes'], truncated: false, entries: [
  { name: 'older', path: '/recordings/older', kind: 'directory', media: false },
  { name: 'session.mkv', path: '/recordings/session.mkv', kind: 'file', size: 123_000_000, media: true },
  { name: 'notes.txt', path: '/recordings/notes.txt', kind: 'file', size: 900, media: false },
] }

const conflict = (message: string): Result<never> => ({ ok: false, failure: { kind: 'conflict', code: 'test', message } })
const ok: Result<unknown> = { ok: true, value: null }
const log = (entry: unknown) => { ((window as unknown as { calls: unknown[] }).calls ??= []).push(entry) }

function Fixtures() {
  // The caller owns the data: here, in plain state. `fail` makes the caller's save resolve to a failure.
  const [fail, setFail] = useState(false)
  const [item, setItem] = useState(reviewed)
  const [saves, setSaves] = useState(0)
  const [added, setAdded] = useState(false)
  const setNames = async (id: string, names: { track: number; name: string }[]) => {
    log(['setNames', id, names])
    if (fail) return conflict('the caller refused this name')
    setItem(current => ({ ...current, review: { ...current.review!, names: current.review!.names.map(n => names.find(x => x.track === n.track) ?? n) } }))
    return ok
  }
  const advance = async (id: string, names?: { track: number; name: string }[]) => { log(['advance', id, names ?? null]); return fail ? conflict('the caller refused to transcribe') : ok }
  return (
    <div className="fixtures">
      <label><input type="checkbox" data-control="fail" checked={fail} onChange={event => setFail(event.target.checked)} /> the caller's saves fail</label>
      <section data-fixture="toolbar" className="box"><h3>Toolbar counts=…</h3>
        <Toolbar counts={countsOf(items)} actions={{ add: () => log(['add']), play: () => log(['play']), clearFinished: () => log(['clearFinished']), cancelAll: () => log(['cancelAll']), settings: () => log(['settings']) }} /></section>
      <section data-fixture="toolbar-idle" className="box"><h3>Toolbar, nothing running</h3>
        <Toolbar counts={countsOf(items.filter(i => i.status !== 'processing'))} actions={{ cancelAll: () => log(['cancelAll-idle']) }} /></section>
      <section data-fixture="queue" className="box"><h3>Queue items=…</h3><Queue items={items} actions={{ cancel: id => log(['cancel', id]), remove: id => log(['remove', id]), retry: id => log(['retry', id]), advance }} /></section>
      <section data-fixture="queue-empty" className="box" style={{ height: 240 }}><h3>Queue items=[]</h3><Queue items={[]} /></section>
      <section data-fixture="row" className="box"><h3>QueueRow item=…</h3><QueueRow item={item} actions={{ setNames, advance }} /></section>
      <section data-fixture="panel" className="box"><h3>ReviewPanel item=…</h3><ReviewPanel item={reviewed} /></section>
      <section data-fixture="narrow" className="box" style={{ width: 300 }}><h3>the same, in a 300 px box</h3>
        <Toolbar counts={countsOf(items)} /><Queue items={items.slice(0, 2)} /></section>
      <section data-fixture="settings" className="box"><h3>Settings config=… <span data-slot="saves">{saves}</span></h3>
        <Settings config={config} checks={[{ name: 'ffmpeg', ok: true, detail: '/opt/homebrew/bin/ffmpeg' }, { name: 'model', ok: false, detail: 'missing: /models/model.bin' }]}
          onSave={async next => { log(['save', next]); if (fail) return conflict('the caller refused these settings'); setSaves(n => n + 1); return ok }} /></section>
      <section data-fixture="picker" className="box"><h3>PathPicker listing=… <span data-slot="added">{String(added)}</span></h3>
        <PathPicker listing={listing} onOpen={directory => log(['open', directory])} onAdded={() => setAdded(true)}
          onPick={async paths => { log(['pick', paths]); return fail ? conflict('the caller refused these files') : ok }} /></section>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Fixtures /></StrictMode>)

// Compile-time proof of the contract: one way to supply the data, never both, never neither.
// @ts-expect-error conflicting data owners
export const _both = <QueueRow itemId="a" item={reviewed} />
// @ts-expect-error missing data owner
export const _neither = <QueueRow />
// @ts-expect-error conflicting data owners
export const _queueBoth = <Queue source="server" items={[]} />
// @ts-expect-error missing data owner
export const _queueNeither = <Queue />
// @ts-expect-error supplied counts cannot also come from the server
export const _toolbarBoth = <Toolbar source="server" counts={countsOf([])} />
// @ts-expect-error supplied config needs its checks stated (null while unknown), never fetched behind the caller's back
export const _settingsMissing = <Settings config={config} />
// @ts-expect-error a supplied listing is not also browsed on the server
export const _pickerBoth = <PathPicker source="server" listing={listing} onAdded={() => {}} onCancel={() => {}} />
