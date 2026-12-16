import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { createClient } from './client'
import { createSession, TranscriberProvider } from './provider'
import { findShell } from './shell'
import './app.css'

/**
 * The key arrives once, in the address's fragment (never sent to any server, never logged), and is kept for this tab only.
 * It is removed from the address at once, so it is not left in history or copied along with the link.
 */
function takeToken(): string | null {
  const key = 'transcriber-token'
  const match = /^#token=([^&]+)(?:&(.*))?$/.exec(location.hash)
  if (match) {
    sessionStorage.setItem(key, match[1]!)
    history.replaceState(null, '', location.pathname + location.search + (match[2] ? '#' + match[2] : ''))
  }
  return sessionStorage.getItem(key)
}

// A new key handed to a page that is already open (the server was restarted, the link opened again in the same tab):
// start over with it, rather than go on with a key the server no longer accepts.
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#token=')) { takeToken(); location.reload() } })

if (findShell()) document.documentElement.classList.add('in-app')
const session = createSession(createClient({ token: takeToken() }))
createRoot(document.getElementById('root')!).render(<StrictMode><TranscriberProvider session={session}><App /></TranscriberProvider></StrictMode>)
