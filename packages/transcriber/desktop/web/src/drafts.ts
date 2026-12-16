/**
 * What the user has typed and the server has not yet confirmed. A draft is not a query result:
 * a refetch, another window's edit, or a failed save never replaces text the user is still responsible for.
 */
import type { Check, Config, Result, TrackName } from '../../core/contract'
import { createStore } from './store'

type Draft = { value: string; dirty: boolean }
export type ItemDrafts = { tracks: Readonly<Record<number, Draft>>; error?: string }
export type SendNames = (itemId: string, names: TrackName[]) => Promise<Result<unknown>>

/** Track names typed during review, per file. Sends are serialized per file and always carry the latest text. */
export function createNameDrafts(send: SendNames) {
  const store = createStore<Readonly<Record<string, ItemDrafts>>>({})
  const chains = new Map<string, Promise<void>>()
  const patch = (itemId: string, change: (current: ItemDrafts) => ItemDrafts) => store.update(all => ({ ...all, [itemId]: change(all[itemId] ?? { tracks: {} }) }))
  const dirty = (itemId: string): TrackName[] => Object.entries(store.get()[itemId]?.tracks ?? {}).filter(([, draft]) => draft.dirty).map(([track, draft]) => ({ track: Number(track), name: draft.value }))

  function schedule(itemId: string) {
    const next = (chains.get(itemId) ?? Promise.resolve()).then(async () => {
      const sent = dirty(itemId)
      if (!sent.length) return
      let failure: string | undefined
      try { const result = await send(itemId, sent); if (!result.ok) failure = result.failure.message }
      catch (error) { failure = error instanceof Error ? error.message : String(error) }
      // A failed save keeps every draft as typed; only text that is still what was sent stops being "unsaved".
      patch(itemId, current => failure !== undefined ? { ...current, error: failure } : {
        tracks: Object.fromEntries(Object.entries(current.tracks).map(([track, draft]) => [track, sent.some(n => n.track === Number(track) && n.name === draft.value) ? { ...draft, dirty: false } : draft])),
      })
    })
    chains.set(itemId, next)
    return next
  }

  return {
    store,
    edit(itemId: string, track: number, value: string) {
      patch(itemId, current => ({ ...current, tracks: { ...current.tracks, [track]: { value, dirty: true } } }))
      void schedule(itemId)
    },
    /** The server's names changed: text the user is not in the middle of gives way; unsaved text stays. */
    reconcile(itemId: string) {
      const current = store.get()[itemId]
      if (!current || Object.values(current.tracks).every(draft => draft.dirty)) return
      patch(itemId, c => ({ ...c, tracks: Object.fromEntries(Object.entries(c.tracks).filter(([, draft]) => draft.dirty)) }))
    },
    /** Waits for sends in flight, trying once more for anything still unsaved. Returns what is still unsaved after that. */
    async flush(itemId: string): Promise<TrackName[]> {
      await chains.get(itemId)
      if (dirty(itemId).length) await schedule(itemId)
      return dirty(itemId)
    },
    ids: () => Object.keys(store.get()),
    setError(itemId: string, error: string | undefined) { patch(itemId, current => ({ ...current, error })) },
    forget(itemId: string) { if (itemId in store.get()) store.update(({ [itemId]: _gone, ...rest }) => rest); chains.delete(itemId) },
  }
}
export type NameDrafts = ReturnType<typeof createNameDrafts>

export type SettingsStatus = { kind: 'idle' | 'pending' | 'saved' } | { kind: 'rejected'; message: string }
export type SettingsState = {
  draft: Config | null
  /** One term per line, as typed. */
  vocabulary: string
  /** One folder per line, as typed. */
  roots: string
  status: SettingsStatus
}
export type SaveConfig = (config: Config) => Promise<Result<unknown>>

const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean)
/** The settings the form describes. */
export function configOf(state: SettingsState): Config | null {
  if (!state.draft) return null
  const { allowedRoots: _roots, ...rest } = state.draft
  const roots = lines(state.roots)
  return { ...rest, vocabulary: lines(state.vocabulary), ...(roots.length ? { allowedRoots: roots } : {}) } as Config
}

/**
 * Settings apply by themselves a moment after the last edit: there is no Save button.
 * The server validates every edit. A rejected one leaves the last good settings in effect, keeps the form as typed, and says why.
 */
export function createSettings(save: SaveConfig, delayMs = 400) {
  const store = createStore<SettingsState>({ draft: null, vocabulary: '', roots: '', status: { kind: 'idle' } })
  let dirty = false, generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain: Promise<void> = Promise.resolve()

  async function apply() {
    const config = configOf(store.get())
    if (!config) return
    dirty = false
    const mine = ++generation
    let failure: string | undefined
    try { const result = await save(config); if (!result.ok) failure = result.failure.message }
    catch (error) { failure = error instanceof Error ? error.message : String(error) }
    // A newer edit owns the status line.
    if (mine === generation) store.update(s => ({ ...s, status: failure === undefined ? { kind: 'saved' } : { kind: 'rejected', message: failure } }))
  }
  function changed(next: SettingsState) {
    dirty = true
    store.set({ ...next, status: { kind: 'pending' } })
    clearTimeout(timer)
    timer = setTimeout(() => { timer = undefined; chain = chain.then(apply) }, delayMs)
  }

  return {
    store,
    /**
     * The settings in effect changed (first load, or another window saved). The form follows unless the user is ahead of it:
     * mid-edit, or holding an edit the server rejected.
     */
    adopt(config: Config | null) {
      const current = store.get()
      if (!config || dirty || current.status.kind === 'rejected') return
      // The echo of our own save says nothing new; replacing the text would undo a half-typed line.
      if (JSON.stringify(configOf(current)) === JSON.stringify(config)) return
      store.set({ ...current, draft: config, vocabulary: config.vocabulary.join('\n'), roots: (config.allowedRoots ?? []).join('\n') })
    },
    edit(change: (draft: Config) => Config) { const s = store.get(); if (s.draft) changed({ ...s, draft: change(s.draft) }) },
    setVocabulary(vocabulary: string) { changed({ ...store.get(), vocabulary }) },
    setRoots(roots: string) { changed({ ...store.get(), roots }) },
    /** Applies a pending edit now. Called before files are added or played, so a setting changed a moment ago applies to them. */
    async flush() {
      if (timer) { clearTimeout(timer); timer = undefined; chain = chain.then(apply) }
      await chain
    },
  }
}
export type Settings = ReturnType<typeof createSettings>
export type { Check }
