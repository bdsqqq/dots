/**
 * The HTTP adapter: commands as POST /api/op/<name>, state as one event stream, listening copies by ticket.
 * It parses transport syntax, checks who is calling, and maps outcomes to status codes. It implements no operation.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { catalog, type EngineEvent, type FailureKind, type Invoke, type Result, type ServerStatus, type Snapshot } from './contract'
import { loadConfig } from './config'
import type { Engine } from './engine'

/** How each expected failure reads over HTTP. A resolved failure is never a 2xx. */
export const statusOf: Record<FailureKind, number> = { 'invalid-input': 400, denied: 403, 'not-found': 404, conflict: 409, unavailable: 503 }
export const maxBodyBytes = 1024 * 1024
export const maxClients = 32

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
})
/** Refusals of the transport itself (not operation outcomes) share one shape, so a client cannot mistake them for a result. */
const refuse = (status: number, code: string, message: string) => json({ ok: false, transport: { code, message } }, status)
const digest = (value: string) => createHash('sha256').update(value).digest()

const placeholder = `<!doctype html><meta charset="utf-8"><title>Transcriber</title>
<body style="font:15px system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem">
<h1>Transcriber server</h1><p>The server is running. The web interface has not been built into this copy yet.</p>
<p>Operations are listed at <code>GET /api/ops</code> and by <code>transcriber ops</code>.</p>`

export type HttpOptions = {
  engine: Pick<Engine, 'invoke' | 'queue' | 'revision' | 'file' | 'previewPath'>
  /** The capability for this launch. Every /api route except a listening copy (which has its own ticket) requires it. */
  token: string
  /** 0 picks a free port. A taken port falls back to a free one unless `strictPort`. */
  port: number
  strictPort?: boolean
  /** One extra origin allowed to call the API: the Vite dev server. */
  devOrigin?: string
  /** The built web interface. Without it a placeholder page is served. */
  webDirectory?: string
  /** Called for every authorized API request and whenever the number of event streams changes. */
  onActivity?: () => void
}

export function startHttp(options: HttpOptions) {
  const { engine } = options
  const expected = digest(options.token)
  const encoder = new TextEncoder()
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  let heartbeat: ReturnType<typeof setInterval> | undefined
  /** Streams accepted but not yet open. Counted with the open ones, so simultaneous arrivals cannot all slip under the cap. */
  let opening = 0
  const invoke: Invoke = engine.invoke

  const send = (controller: ReadableStreamDefaultController<Uint8Array>, data: unknown) => {
    try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`)) } catch { drop(controller) }
  }
  function drop(controller: ReadableStreamDefaultController<Uint8Array>) {
    if (!clients.delete(controller)) return
    try { controller.close() } catch { /* already closed */ }
    if (!clients.size && heartbeat) { clearInterval(heartbeat); heartbeat = undefined }
    options.onActivity?.()
  }

  const authorized = (request: Request) => {
    const header = request.headers.get('authorization') ?? ''
    return header.startsWith('Bearer ') && timingSafeEqual(digest(header.slice(7)), expected)
  }

  async function events(request: Request, server: Bun.Server<undefined>): Promise<Response> {
    if (clients.size + opening >= maxClients) return refuse(503, 'too-many-clients', `At most ${maxClients} windows can watch at once.`)
    opening++
    // Read before registering: from the last await to the snapshot nothing yields, so no change can fall between them.
    let config: Snapshot['config'] = null, configError: string | undefined
    let status: Result<ServerStatus>
    try {
      status = await invoke('server.status', {}) as Result<ServerStatus>
      // The settings are read from disk, which takes a turn; if anything changed meanwhile, read again so the snapshot is not older than its revision.
      for (let seen = -1; seen !== engine.revision();) {
        seen = engine.revision(); config = null; configError = undefined
        try { config = await loadConfig(engine.file) } catch (error) { configError = error instanceof Error ? error.message : String(error) }
      }
    } finally { opening-- }
    if (!status.ok) throw Error('server.status failed')
    let mine: ReadableStreamDefaultController<Uint8Array> | undefined
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        mine = controller
        clients.add(controller)
        const snapshot: Snapshot = { type: 'snapshot', revision: engine.revision(), items: engine.queue.items(), configPath: engine.file, config, ...(configError ? { configError } : {}), server: { ...(status as { value: ServerStatus }).value, clients: clients.size } }
        send(controller, snapshot)
        heartbeat ??= setInterval(() => { for (const client of clients) { try { client.enqueue(encoder.encode(': keep-alive\n\n')) } catch { drop(client) } } }, 15_000)
        options.onActivity?.()
      },
      cancel() { if (mine) drop(mine) },
    })
    request.signal.addEventListener('abort', () => { if (mine) drop(mine) })
    // An event stream is silent for as long as nothing happens; the default idle timeout would cut it.
    server.timeout(request, 0)
    return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
  }

  async function preview(request: Request, ticket: string): Promise<Response> {
    const path = engine.previewPath(ticket)
    if (!path) return refuse(404, 'no-such-preview', 'This listening copy no longer exists.')
    const file = Bun.file(path)
    if (!(await file.exists())) return refuse(404, 'no-such-preview', 'This listening copy no longer exists.')
    const headers = { 'content-type': 'audio/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
    if (range && (range[1] || range[2])) {
      const size = file.size
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
      return new Response(file.slice(start, end + 1), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } })
    }
    return new Response(file, { headers })
  }

  async function page(pathname: string): Promise<Response> {
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      // Scripts only from this server, none inline; nothing may frame the page or post a form from it.
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }
    if (options.webDirectory) {
      const root = await realpath(options.webDirectory).catch(() => undefined)
      if (root) {
        let relative: string
        try { relative = decodeURIComponent(pathname) } catch { return refuse(400, 'bad-path', 'Malformed path.') }
        const wanted = await realpath(join(root, relative === '/' ? 'index.html' : relative)).catch(() => undefined)
        if (wanted && wanted.startsWith(root + sep)) {
          const file = Bun.file(wanted)
          if (await file.exists()) return new Response(file, { headers })
        }
        if (relative !== '/') return refuse(404, 'not-found', 'No such page.')
      }
    }
    if (pathname !== '/') return refuse(404, 'not-found', 'No such page.')
    return new Response(placeholder, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } })
  }

  async function handle(request: Request, server: Bun.Server<undefined>): Promise<Response> {
    const origin = `http://127.0.0.1:${server.port}`
    // Exact Host: a page on another name that resolves here (DNS rebinding) is not talking to "127.0.0.1:<port>".
    if (request.headers.get('host') !== `127.0.0.1:${server.port}`) return refuse(421, 'wrong-host', 'This server answers only as ' + origin)
    const from = request.headers.get('origin')
    if (from !== null && from !== origin && from !== options.devOrigin) return refuse(403, 'foreign-origin', 'Requests from other sites are refused.')
    const url = new URL(request.url)
    const path = url.pathname
    // No CORS at all: nothing answers a preflight, so no other origin is ever granted anything.
    if (request.method === 'OPTIONS') return refuse(405, 'method-not-allowed', 'OPTIONS is not supported.')

    if (path.startsWith('/api/preview/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, 'method-not-allowed', 'Use GET.')
      return preview(request, path.slice('/api/preview/'.length))
    }
    if (path.startsWith('/api/')) {
      if (!authorized(request)) return refuse(401, 'unauthorized', 'Missing or wrong token. Open the page again from the app or with `transcriber open`.')
      options.onActivity?.()
      if (path === '/api/events' && request.method === 'GET') return events(request, server)
      if (path === '/api/ops' && request.method === 'GET') return json(catalog().filter(op => !op.hide.includes('browser')))
      if (path.startsWith('/api/op/')) {
        if (request.method !== 'POST') return refuse(405, 'method-not-allowed', 'Operations are called with POST.')
        if ((request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') return refuse(415, 'not-json', 'Send application/json.')
        const text = await request.text()
        if (Buffer.byteLength(text) > maxBodyBytes) return refuse(413, 'too-large', 'Request body too large.')
        let input: unknown
        try { input = text.trim() ? JSON.parse(text) : {} } catch { return json({ ok: false, failure: { kind: 'invalid-input', code: 'invalid-json', message: 'The request body is not valid JSON.' } }, 400) }
        const result = await invoke(path.slice('/api/op/'.length), input)
        return json(result, result.ok ? 200 : statusOf[result.failure.kind])
      }
      return refuse(404, 'not-found', 'No such API route.')
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, 'method-not-allowed', 'Use GET.')
    return page(path)
  }

  const listen = (port: number) => Bun.serve({
    hostname: '127.0.0.1', port, maxRequestBodySize: maxBodyBytes,
    fetch: (request, server) => handle(request, server as Bun.Server<undefined>),
    // An unexpected exception is a 500 with its own shape: never a success, never an operation failure.
    error: error => json({ ok: false, unexpected: { message: error instanceof Error ? error.message : String(error) } }, 500),
  })
  let server: ReturnType<typeof listen>
  try { server = listen(options.port) }
  catch (error) {
    if (options.strictPort || options.port === 0 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    server = listen(0)
  }

  return {
    port: server.port as number,
    origin: `http://127.0.0.1:${server.port}`,
    /** Sends one change to every open window, stamped with the revision it produced. */
    broadcast(event: EngineEvent) { const stamped = { ...event, revision: engine.revision() }; for (const client of [...clients]) send(client, stamped) },
    clients: () => clients.size,
    async stop() { for (const client of [...clients]) drop(client); await server.stop(true) },
  }
}
export type Http = ReturnType<typeof startHttp>
