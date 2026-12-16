/** The remote side of `Invoke`: the same call shape as the engine's own, carried over HTTP to the server. */
import type { Invoke, Result, StreamEvent } from './contract.ts'

export type Connection = { port: number; token: string }
/** The server could not be reached, or no longer accepts this token. Not an operation outcome. */
export class ServerGone extends Error {}

export function httpInvoke(connection: Connection): Invoke {
  return async (name, input) => {
    let response: Response
    try {
      response = await fetch(`http://127.0.0.1:${connection.port}/api/op/${encodeURIComponent(name)}`, {
        method: 'POST', headers: { authorization: 'Bearer ' + connection.token, 'content-type': 'application/json' }, body: JSON.stringify(input ?? {}),
      })
    } catch (error) { throw new ServerGone('The server is not answering: ' + (error instanceof Error ? error.message : String(error))) }
    const body = await response.json().catch(() => undefined) as (Result & { transport?: { code: string; message: string }; unexpected?: { message: string } }) | undefined
    if (response.status === 401) throw new ServerGone('The server no longer accepts this token.')
    // Only a body that says so is an outcome. Anything else is a broken call, and is thrown.
    if (body?.ok === true && response.ok) return { ok: true, value: body.value }
    if (body?.ok === false && body.failure && !response.ok) return { ok: false, failure: body.failure }
    throw Error(body?.unexpected?.message ?? body?.transport?.message ?? `Unexpected response (${response.status}) from the server.`)
  }
}

/** Finds (or starts) the server when first needed, and once more if it went away in between, e.g. after an idle exit. */
export function resilientInvoke(connect: () => Promise<Connection>): Invoke {
  let current: Invoke | undefined
  return async (name, input) => {
    current ??= httpInvoke(await connect())
    try { return await current(name, input) }
    catch (error) {
      // Not delivered (nothing listening) or not accepted (another launch): safe to send again to the new server.
      if (!(error instanceof ServerGone)) throw error
      current = httpInvoke(await connect())
      return current(name, input)
    }
  }
}

/** Reads the event stream: a snapshot first, then changes. Ends when the server closes it or `signal` aborts. */
export async function* streamEvents(connection: Connection, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const response = await fetch(`http://127.0.0.1:${connection.port}/api/events`, { headers: { authorization: 'Bearer ' + connection.token }, signal })
  if (!response.ok || !response.body) throw new ServerGone(`The event stream was refused (${response.status}).`)
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      for (let end; (end = buffer.indexOf('\n\n')) >= 0;) {
        const block = buffer.slice(0, end); buffer = buffer.slice(end + 2)
        const data = block.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n')
        if (data) yield JSON.parse(data) as StreamEvent
      }
    }
  } catch (error) { if (!signal?.aborted) throw error }
}
