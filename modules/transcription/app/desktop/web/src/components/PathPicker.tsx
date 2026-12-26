import { useEffect, useState } from 'react'
import type { Output, Result } from '../../../core/contract'
import { useSession } from '../provider'
import { Icon, Spinner } from './icons'

export type Listing = Output<'paths.list'>
export type PickerState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; listing: Listing }

const size = (bytes?: number) => bytes === undefined ? '' : bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes > 1e6 ? `${(bytes / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`

/** One folder on the server's disk, to choose recordings by path. Renders its inputs; lists nothing itself. */
export function PathPickerView({ state, selected, error, busy, onOpen, onToggle, onAdd, onCancel }: {
  state: PickerState; selected: ReadonlySet<string>; error?: string; busy?: boolean
  onOpen?: (directory: string) => void; onToggle?: (path: string) => void; onAdd?: () => void; onCancel?: () => void
}) {
  const listing = state.status === 'ready' ? state.listing : undefined
  return (
    <div className="picker">
      <h2>Add Recordings</h2>
      <p className="hint">Recordings are read where they are, on the computer running Transcriber. Nothing is uploaded.</p>
      {listing && (
        <div className="picker-path">
          <button type="button" className="icon-button" disabled={!listing.parent} onClick={() => listing.parent && onOpen?.(listing.parent)} aria-label="Enclosing folder" title="Enclosing folder"><Icon name="up" /></button>
          <span className="path" title={listing.directory}>{listing.directory}</span>
          {listing.roots.length > 1 && (
            <select aria-label="Allowed folders" value={listing.roots.find(root => listing.directory === root || listing.directory.startsWith(root + '/')) ?? ''} onChange={event => onOpen?.(event.target.value)}>
              {listing.roots.map(root => <option key={root} value={root}>{root}</option>)}
            </select>
          )}
        </div>
      )}
      <div className="picker-list" aria-busy={state.status === 'loading'}>
        {state.status === 'loading' && <p className="hint"><Spinner /> Reading folder…</p>}
        {state.status === 'error' && <p className="error-text" role="alert">{state.message}</p>}
        {listing && !listing.entries.length && <p className="hint">This folder is empty.</p>}
        {listing && (
          <ul>
            {listing.entries.map(entry => entry.kind === 'directory' ? (
              <li key={entry.path}><button type="button" className="entry" data-entry={entry.name} onClick={() => onOpen?.(entry.path)}><Icon name="folder" /><span className="entry-name">{entry.name}</span></button></li>
            ) : (
              <li key={entry.path}>
                <label className={'entry' + (entry.media ? '' : ' dim')} data-entry={entry.name}>
                  <input type="checkbox" checked={selected.has(entry.path)} onChange={() => onToggle?.(entry.path)} />
                  <Icon name={entry.media ? 'wave' : 'file'} /><span className="entry-name">{entry.name}</span><span className="detail">{size(entry.size)}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {listing?.truncated && <p className="hint">This folder has more entries than are shown.</p>}
      </div>
      {error && <p className="error-text" role="alert" data-slot="picker-error">Not added: {error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="button prominent" data-action="add-selected" disabled={!selected.size || busy} onClick={onAdd}>{selected.size > 1 ? `Add ${selected.size} Recordings` : 'Add Recording'}</button>
      </div>
    </div>
  )
}

export type PathPickerProps =
  | { source: 'server'; directory?: string; onAdded: () => void; onCancel: () => void; listing?: never }
  | { listing: Listing; onOpen?: (directory: string) => void; onPick?: (paths: string[]) => Promise<Result<unknown>> | void; onAdded?: () => void; onCancel?: () => void; source?: never }

/**
 * `source="server"`: it browses the server's allowed folders and adds what is chosen. `listing`: it shows that folder and asks nobody.
 * Either way it reports `onAdded` only after a successful add: a refused add keeps the selection and says why.
 */
export function PathPicker(props: PathPickerProps) {
  return props.listing !== undefined ? <SuppliedPicker {...props} /> : <ServerPicker {...props} />
}

function useSelection() {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const toggle = (path: string) => setSelected(current => { const next = new Set(current); if (!next.delete(path)) next.add(path); return next })
  return { selected, toggle }
}

function SuppliedPicker({ listing, onOpen, onPick, onAdded, onCancel }: Extract<PathPickerProps, { listing: Listing }>) {
  const { selected, toggle } = useSelection()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    const result = await onPick?.([...selected])
    setBusy(false)
    if (result && !result.ok) return setError(result.failure.message)
    onAdded?.()
  }
  return <PathPickerView state={{ status: 'ready', listing }} selected={selected} error={error} busy={busy} onOpen={onOpen} onToggle={toggle} onAdd={() => void add()} onCancel={onCancel} />
}

function ServerPicker({ directory, onAdded, onCancel }: Extract<PathPickerProps, { source: 'server' }>) {
  const { client, settings } = useSession()
  const [wanted, setWanted] = useState(directory)
  const [state, setState] = useState<PickerState>({ status: 'loading' })
  const { selected, toggle } = useSelection()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    // The folder asked for is part of the request; a slower answer for a folder already left is ignored.
    let current = true
    setState({ status: 'loading' })
    void client.call('paths.list', wanted === undefined ? {} : { directory: wanted }).then(result => {
      if (current) setState(result.ok ? { status: 'ready', listing: result.value } : { status: 'error', message: result.failure.message })
    })
    return () => { current = false }
  }, [client, wanted])
  const add = async () => {
    setBusy(true)
    await settings.flush()   // a setting changed a moment ago applies to these files
    const result = await client.call('queue.add', { paths: [...selected] })
    setBusy(false)
    if (!result.ok) return setError(result.failure.message)
    onAdded()
  }
  return <PathPickerView state={state} selected={selected} error={error} busy={busy} onOpen={setWanted} onToggle={toggle} onAdd={() => void add()} onCancel={onCancel} />
}
