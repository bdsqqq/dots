import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import type { Client } from './client'
import { createNameDrafts, createSettings, type NameDrafts, type Settings } from './drafts'
import { createPlayer, type Player } from './player'
import { findShell, type Shell } from './shell'
import { createStore, type Store } from './store'

export type Banner = { id: number; message: string }
export type Session = {
  client: Client
  /** The native app, when the page is shown inside it. */
  shell?: Shell
  names: NameDrafts
  settings: Settings
  player: Player
  banners: Store<readonly Banner[]>
  /** Shows a failure to the user. It stays until dismissed or replaced by the same message. */
  report(message: string): void
}

const Context = createContext<Session | null>(null)

/**
 * The one app-wide dependency of components used by id (`<Queue />`, `<QueueRow itemId />`, …): the connection to the server
 * and the drafts that belong to it. Components given data (`<Queue items />`) need no provider and make no request.
 */
export function createSession(client: Client): Session {
  const banners = createStore<readonly Banner[]>([])
  let next = 0
  return {
    client, banners, shell: findShell(),
    names: createNameDrafts((itemId, names) => client.call('queue.setNames', { itemId, names })),
    settings: createSettings(config => client.call('config.save', { config })),
    player: createPlayer(),
    report(message) { banners.update(all => [...all.filter(b => b.message !== message), { id: ++next, message }]) },
  }
}

export function TranscriberProvider({ session, children }: { session: Session; children: ReactNode }) {
  return <Context.Provider value={session}>{children}</Context.Provider>
}

export function useSession(): Session {
  const session = useContext(Context)
  if (!session) throw Error('This component was given an id, so it needs <TranscriberProvider>. Give it data instead to render without one.')
  return session
}

/** A value that lives as long as the component, for components that own their state because they were given data. */
export function useOwned<T>(create: () => T): T { return useMemo(create, []) }  // eslint-disable-line react-hooks/exhaustive-deps

export function useEffectOnce(effect: () => void | (() => void)) { useEffect(effect, []) }  // eslint-disable-line react-hooks/exhaustive-deps
