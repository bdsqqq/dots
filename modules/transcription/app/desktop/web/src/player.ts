import { createStore } from './store'

export type PlayerState = { key?: string; playing: boolean; position: number; duration: number; error?: string }

/** Plays listening copies. One track at a time: starting another stops the first. The audio element exists only once something is played. */
export function createPlayer() {
  const store = createStore<PlayerState>({ playing: false, position: 0, duration: 0 })
  let audio: HTMLAudioElement | undefined
  function element() {
    if (audio) return audio
    audio = new Audio()
    audio.preload = 'auto'
    const sync = () => store.update(s => ({ ...s, playing: !audio!.paused && !audio!.ended, position: audio!.currentTime, duration: Number.isFinite(audio!.duration) ? audio!.duration : s.duration }))
    for (const event of ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'seeked'] as const) audio.addEventListener(event, sync)
    audio.addEventListener('error', () => store.update(s => ({ ...s, playing: false, error: 'Could not play this track.' })))
    return audio
  }
  return {
    store,
    /** Play, pause or resume. Pressing another track switches to it. A finished track starts over. */
    toggle(key: string, src: string) {
      const el = element()
      if (store.get().key === key) {
        if (el.paused) { if (el.ended) el.currentTime = 0; void el.play().catch(() => {}) } else el.pause()
        return
      }
      el.src = src
      store.set({ key, playing: false, position: 0, duration: 0 })
      void el.play().catch(() => store.update(s => s.key === key ? { ...s, playing: false, error: 'Could not play this track.' } : s))
    },
    seek(seconds: number) { if (audio && store.get().key) { audio.currentTime = seconds; store.update(s => ({ ...s, position: seconds })) } },
    /** Stops and forgets the current track, so nothing plays for a file that has left review. */
    stop() { if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load() } store.set({ playing: false, position: 0, duration: 0 }) },
  }
}
export type Player = ReturnType<typeof createPlayer>
export const trackKey = (itemId: string, track: number) => `${itemId}:${track}`
