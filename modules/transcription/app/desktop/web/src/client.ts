/**
 * The browser's side of the server: operations over POST, state over one event stream.
 * Only types are taken from the contract, so nothing from the engine is bundled into the page.
 */
import type { Config, Failure, Input, OpName, Output, QueueItem, Result, StreamEvent } from '../../core/contract'
import { createStore, type Store } from './store'

export type Connection = 'connecting' | 'ready' | 'reconnecting' | 'unauthorized'
export type ClientState = {
  connection: Connection
  revision: number
  items: readonly QueueItem[]
  config: Config | null
  configPath: string
  /** Why the settings on disk could not be read, if they could not. */
  configError?: string
  notices: readonly string[]
}
export type Call = <K extends OpName>(name: K, input: Input<K>) => Promise<Result<Output<K>>>
export type Client = {
  call: Call
  state: Store<ClientState>
  /** Where a listening copy plays from. The ticket is the capability; no token is needed (an <audio> element cannot send one). */
  previewUrl(ticket: string): string
  close(): void
}

const unreachable = (message: string, code = 'server-unreachable'): { ok: false; failure: Failure } => ({ ok: false, failure: { kind: 'unavailable', code, message } })

export function createClient(options: { base?: string; token: string | null }): Client {
  const base = options.base ?? ''
  const state = createStore<ClientState>({ connection: options.token ? 'connecting' : 'unauthorized', revision: -1, items: [], config: null, configPath: '', notices: [] })
  const headers = { authorization: 'Bearer ' + options.token }
  const abort = new AbortController()

  const call: Call = async (name, input) => {
    let response: Response
    try { response = await fetch(`${base}/api/op/${name}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(input ?? {}) }) }
    catch { return unreachable('The Transcriber server is not answering.') }
    if (response.status === 401) { state.update(s => ({ ...s, connection: 'unauthorized' })); return unreachable('This page is no longer connected to the server.', 'unauthorized') }
    const body = await response.json().catch(() => undefined) as { ok?: boolean; value?: unknown; failure?: Failure; transport?: { message: string }; unexpected?: { message: string } } | undefined
    // Only a body that says so is an outcome; a success needs a success status too.
    if (body?.ok === true && response.ok) return { ok: true, value: body.value as never }
    if (body?.ok === false && body.failure) return { ok: false, failure: body.failure }
    return unreachable(body?.unexpected?.message ?? body?.transport?.message ?? `The server answered unexpectedly (${response.status}).`, 'unexpected')
  }

  function apply(event: StreamEvent) {
    state.update(s => {
      switch (event.type) {
        case 'snapshot': return { connection: 'ready', revision: event.revision, items: event.items, config: event.config, configPath: event.configPath, configError: event.configError, notices: event.server.notices }
        case 'item': {
          const at = s.items.findIndex(item => item.id === event.item.id)
          return { ...s, revision: event.revision, items: at < 0 ? [...s.items, event.item] : s.items.map((item, i) => i === at ? event.item : item) }
        }
        case 'removed': return { ...s, revision: event.revision, items: s.items.filter(item => !event.ids.includes(item.id)) }
        case 'config': return { ...s, revision: event.revision, config: event.config, configPath: event.path, configError: undefined }
        case 'notice': return { ...s, notices: [...s.notices, event.message] }
        default: return s
      }
    })
  }

  async function listen() {
    for (let wait = 500; !abort.signal.aborted; wait = Math.min(wait * 2, 5000)) {
      try {
        const response = await fetch(`${base}/api/events`, { headers, signal: abort.signal })
        if (response.status === 401) { state.update(s => ({ ...s, connection: 'unauthorized' })); return }
        if (response.ok && response.body) {
          const reader = response.body.getReader(), decoder = new TextDecoder()
          let buffer = ''
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            for (let end; (end = buffer.indexOf('\n\n')) >= 0;) {
              const block = buffer.slice(0, end); buffer = buffer.slice(end + 2)
              const data = block.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n')
              if (data) { apply(JSON.parse(data) as StreamEvent); wait = 500 }
            }
          }
        }
      } catch { /* the stream broke: try again below */ }
      if (abort.signal.aborted) return
      // What is on screen stays; it is replaced by the next snapshot, not blanked in between.
      state.update(s => s.connection === 'unauthorized' ? s : { ...s, connection: 'reconnecting' })
      await new Promise(resolve => setTimeout(resolve, wait))
    }
  }
  if (options.token) void listen()

  return { call, state, previewUrl: ticket => `${base}/api/preview/${encodeURIComponent(ticket)}`, close: () => abort.abort() }
}
