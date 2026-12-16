import { useEffect, useState } from 'react'
import { Dialog } from './components/Dialog'
import { Icon } from './components/icons'
import { PathPicker } from './components/PathPicker'
import { Queue } from './components/Queue'
import { Settings } from './components/Settings'
import { Toolbar } from './components/Toolbar'
import { useEffectOnce, useSession } from './provider'
import { useStore } from './store'

const settingsHash = '#settings'

/** The window: toolbar, queue, and the two things that open over it. The only place that knows about the URL and the window. */
export function App() {
  const session = useSession()
  const { client, settings } = session
  const state = useStore(client.state)
  const banners = useStore(session.banners)
  const shell = session.shell
  const [picking, setPicking] = useState(false)
  const [showSettings, setShowSettings] = useState(() => location.hash === settingsHash)
  const [dragging, setDragging] = useState(false)

  const openSettings = () => { if (location.hash !== settingsHash) location.hash = settingsHash; setShowSettings(true) }
  const closeSettings = () => {
    // An edit still waiting to apply is applied, not dropped.
    void settings.flush()
    setShowSettings(false)
    if (location.hash === settingsHash) history.replaceState(null, '', location.pathname + location.search)
  }
  // In the app, the system file panel gives real paths. In a browser, the server lists its own folders.
  const add = () => { if (shell) shell.post({ type: 'add' }); else setPicking(true) }

  // The settings in effect (first load, or saved from another window) reach the form unless it is being edited.
  useEffect(() => { settings.adopt(state.config) }, [settings, state.config])

  useEffectOnce(() => {
    const onHash = () => setShowSettings(location.hash === settingsHash)
    // Transcripts deleted in Finder disappear from the list when the user comes back.
    const refresh = () => { if (document.visibilityState === 'visible') void client.call('queue.refresh', {}) }
    const onKey = (event: KeyboardEvent) => {
      // In the app these shortcuts belong to the menu bar, which calls the same actions; handling them here too would run them twice.
      if (shell || !(event.metaKey || event.ctrlKey) || event.altKey) return
      if (event.key === ',') { event.preventDefault(); openSettings() }
      else if (event.key === 'o') { event.preventDefault(); add() }
      else if (event.key === 'Enter') { event.preventDefault(); document.querySelector<HTMLButtonElement>('[data-action="play"]:not(:disabled)')?.click() }
    }
    window.addEventListener('hashchange', onHash); window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh); document.addEventListener('keydown', onKey)
    // What the native app may ask of the page.
    ;(window as unknown as { transcriber?: unknown }).transcriber = {
      /** Applies pending edits, so files the app is about to add see them. */
      flush: () => Promise.all([settings.flush(), ...session.names.ids().map(id => session.names.flush(id))]).then(() => true),
      openSettings, add,
      /** Files are being dragged over the app's window (the app sees the drag; the page only shows it). */
      dragging: (over: boolean) => setDragging(over),
      report: (message: string) => session.report(message),
    }
    return () => {
      window.removeEventListener('hashchange', onHash); window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh); document.removeEventListener('keydown', onKey)
    }
  })

  // A browser gives a page the dropped file's contents and name, never where it is stored, and transcripts are written beside the recording.
  const hasFiles = (event: React.DragEvent) => [...event.dataTransfer.types].includes('Files')
  const browserDrop = shell ? {} : {
    onDragOver: (event: React.DragEvent) => { if (hasFiles(event)) { event.preventDefault(); setDragging(true) } },
    onDragLeave: (event: React.DragEvent) => { if (event.currentTarget === event.target) setDragging(false) },
    onDrop: (event: React.DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault(); setDragging(false)
      session.report('A browser does not reveal where a dropped file is stored, so it cannot be added by dropping. Choose it from its folder instead.')
      setPicking(true)
    },
  }

  if (state.connection === 'unauthorized') {
    return (
      <main className="app"><div className="empty" data-slot="unauthorized">
        <Icon name="warning" size={36} />
        <h2>This page is not connected</h2>
        <p>The Transcriber server was restarted, or this page was opened without its key. Open it again from the Transcriber app, or run <code>transcriber open</code>.</p>
      </div></main>
    )
  }
  return (
    <main className={'app' + (shell ? ' in-app' : '')} {...browserDrop}>
      <Toolbar source="server" actions={{ add, settings: openSettings }} />
      {state.connection === 'reconnecting' && <p className="notice" role="status" data-slot="reconnecting">Reconnecting to the Transcriber server…</p>}
      {state.notices.map((notice, index) => <p key={index} className="notice" role="status">{notice}</p>)}
      <div className="content"><Queue source="server" onAdd={add} /></div>
      <div className="banners" aria-live="assertive">
        {banners.map(banner => (
          <div key={banner.id} className="banner" role="alert" data-slot="banner">
            <Icon name="warning" /><span>{banner.message}</span>
            <button type="button" className="icon-button quiet" aria-label="Dismiss" onClick={() => session.banners.update(all => all.filter(b => b.id !== banner.id))}><Icon name="close" size={14} /></button>
          </div>
        ))}
      </div>
      {dragging && <div className="drop-hint" data-slot="drop-hint" aria-hidden="true"><div><Icon name="plus" size={30} /><strong>Drop to Add</strong><span>Nothing starts until you say so.</span></div></div>}
      {picking && <Dialog label="Add Recordings" className="sheet" onDismiss={() => setPicking(false)}><PathPicker source="server" onAdded={() => setPicking(false)} onCancel={() => setPicking(false)} /></Dialog>}
      {showSettings && (
        <Dialog label="Settings" className="sheet" onDismiss={closeSettings}>
          <header className="sheet-header"><h2>Settings</h2><button type="button" className="button" data-action="close-settings" onClick={closeSettings}>Done</button></header>
          <Settings source="server" />
        </Dialog>
      )}
    </main>
  )
}
