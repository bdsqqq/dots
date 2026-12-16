import { useEffect, useRef, useState } from 'react'
import type { Check, Config, Result } from '../../../core/contract'
import { createSettings, type SettingsState, type SettingsStatus } from '../drafts'
import { useOwned, useSession } from '../provider'
import { useStore } from '../store'
import { Icon, Spinner } from './icons'

export type SettingsHandlers = {
  edit?: (change: (draft: Config) => Config) => void
  setVocabulary?: (text: string) => void
  setRoots?: (text: string) => void
  recheck?: () => void
}

export function StatusLine({ status }: { status: SettingsStatus }) {
  return (
    <p className={'status-line' + (status.kind === 'rejected' ? ' error-text' : '')} data-slot="settings-status" data-kind={status.kind} role="status" aria-live="polite">
      {status.kind === 'idle' && 'Changes apply automatically.'}
      {status.kind === 'pending' && 'Applying…'}
      {status.kind === 'saved' && <><Icon name="done" size={14} /> Applied</>}
      {status.kind === 'rejected' && <><Icon name="warning" size={14} /> Not applied: {status.message}</>}
    </p>
  )
}

const tabs = [['recording', 'Recording'], ['recognition', 'Recognition'], ['folders', 'Folders'], ['setup', 'Setup']] as const
type Tab = (typeof tabs)[number][0]

/** The settings form. Renders its inputs; saves nothing itself. Edits apply on their own, so there is no Save button. */
export function SettingsView({ state, checks, configPath, configError, handlers }: {
  state: SettingsState; checks: readonly Check[] | null; configPath?: string; configError?: string; handlers: SettingsHandlers
}) {
  const [tab, setTab] = useState<Tab>('recording')
  const draft = state.draft
  const edit = handlers.edit ?? (() => {})
  if (!draft) {
    return <div className="settings">{configError
      ? <p className="error-text" role="alert">The settings file could not be read, and it has not been changed: {configError}{configPath ? ` (${configPath})` : ''}</p>
      : <p className="hint"><Spinner /> Loading settings…</p>}</div>
  }
  const speakers = draft.mode === 'split' ? draft.speakers : []
  const setSpeakers = (next: typeof speakers) => edit(d => d.mode === 'split' ? { ...d, speakers: next } : d)
  const setMode = (mode: Config['mode']) => edit(d => {
    if (d.mode === mode) return d
    const { version, language, vocabulary, model, speechDetector, toolDirectories, onDrop, allowedRoots } = d
    const shared = { version, language, vocabulary, model, speechDetector, toolDirectories, ...(onDrop ? { onDrop } : {}), ...(allowedRoots ? { allowedRoots } : {}) }
    return mode === 'split' ? { ...shared, mode, speakers: [{ track: 1, name: 'speaker' }] } : { ...shared, mode }
  })
  return (
    <div className="settings">
      <div className="tabs" role="tablist" aria-label="Settings sections">
        {tabs.map(([id, label]) => <button key={id} type="button" role="tab" id={'tab-' + id} aria-selected={tab === id} aria-controls={'panel-' + id} className="tab" onClick={() => setTab(id)}>{label}</button>)}
      </div>
      <div className="tab-panel" role="tabpanel" id={'panel-' + tab} aria-labelledby={'tab-' + tab}>
        {tab === 'recording' && <>
          <label className="field">
            <span>When files are dropped</span>
            <select value={draft.onDrop ?? 'review'} onChange={event => edit(d => ({ ...d, onDrop: event.target.value as 'review' | 'immediate' }))}>
              <option value="review">Wait for me</option>
              <option value="immediate">Transcribe immediately</option>
            </select>
          </label>
          <p className="hint">Waiting lets you split the tracks, listen, and name each speaker for that file before anything is transcribed. Play sends everything through with your settings.</p>
          <label className="field">
            <span>Audio</span>
            <select value={draft.mode} onChange={event => setMode(event.target.value as Config['mode'])}>
              <option value="split">One speaker per track</option>
              <option value="single">Single track</option>
            </select>
          </label>
          <p className="hint">OBS records the mix as track 0, your microphone as 1 and desktop audio as 2.</p>
          {draft.mode === 'split' ? (
            <fieldset className="speakers">
              <legend>Speakers</legend>
              {speakers.map((speaker, index) => (
                <div className="speaker" key={index}>
                  <input type="text" value={speaker.name} placeholder="Speaker" aria-label={`Speaker ${index + 1} name`} autoComplete="off"
                    onChange={event => setSpeakers(speakers.map((s, i) => i === index ? { ...s, name: event.target.value } : s))} />
                  <label className="track-number"><span>Track</span>
                    <input type="number" min={0} max={31} step={1} value={speaker.track} aria-label={`Audio track for speaker ${index + 1}`}
                      onChange={event => setSpeakers(speakers.map((s, i) => i === index ? { ...s, track: Math.max(0, Math.trunc(Number(event.target.value) || 0)) } : s))} />
                  </label>
                  <button type="button" className="icon-button quiet" disabled={speakers.length <= 1} aria-label={`Remove speaker ${index + 1}`} title="Remove speaker"
                    onClick={() => setSpeakers(speakers.filter((_, i) => i !== index))}><Icon name="close" /></button>
                </div>
              ))}
              <button type="button" className="button" data-action="add-speaker" onClick={() => {
                const used = new Set(speakers.map(s => s.track))
                setSpeakers([...speakers, { track: Array.from({ length: 32 }, (_, n) => n).find(n => !used.has(n)) ?? 0, name: 'speaker' }])
              }}><Icon name="plus" /> Add Speaker</button>
              <p className="hint">Each speaker is transcribed from their own audio track, then merged by time.</p>
            </fieldset>
          ) : <>
            <label className="field">
              <span>Speaker label</span>
              <input type="text" value={draft.speaker ?? ''} placeholder="Optional" autoComplete="off"
                onChange={event => edit(d => { if (d.mode !== 'single') return d; const { speaker: _old, ...rest } = d; return event.target.value ? { ...rest, speaker: event.target.value } : rest })} />
            </label>
            <p className="hint">The recording's default audio track is transcribed as one voice.</p>
          </>}
        </>}
        {tab === 'recognition' && <>
          <label className="field">
            <span>Language</span>
            <input type="text" value={draft.language} placeholder="pt, en, auto…" autoComplete="off" spellCheck={false} data-field="language"
              onChange={event => edit(d => ({ ...d, language: event.target.value }))} />
          </label>
          <label className="field stacked">
            <span>Vocabulary</span>
            <textarea rows={4} value={state.vocabulary} spellCheck={false} aria-describedby="vocabulary-hint" onChange={event => handlers.setVocabulary?.(event.target.value)} />
          </label>
          <p className="hint" id="vocabulary-hint">Names and terms Whisper should spell correctly, one per line.</p>
          <label className="field stacked">
            <span>Model</span>
            <input type="text" value={draft.model} spellCheck={false} autoComplete="off" onChange={event => edit(d => ({ ...d, model: event.target.value }))} />
          </label>
          <label className="field stacked">
            <span>Speech detector</span>
            <input type="text" value={draft.speechDetector} spellCheck={false} autoComplete="off" onChange={event => edit(d => ({ ...d, speechDetector: event.target.value }))} />
          </label>
          <p className="hint">Whisper.cpp model files, by absolute path. They are used as they are, never copied.</p>
        </>}
        {tab === 'folders' && <>
          <label className="field stacked">
            <span>Folders recordings may be read from</span>
            <textarea rows={4} value={state.roots} spellCheck={false} placeholder={'Your home folder\n/Volumes'} aria-describedby="roots-hint" data-field="roots" onChange={event => handlers.setRoots?.(event.target.value)} />
          </label>
          <p className="hint" id="roots-hint">One absolute path per line. Empty means your home folder and external drives (/Volumes). A recording outside these folders is refused, wherever it is added from.</p>
          <label className="field stacked">
            <span>Tool directories</span>
            <textarea rows={4} value={draft.toolDirectories.join('\n')} spellCheck={false} aria-describedby="tools-hint"
              onChange={event => edit(d => ({ ...d, toolDirectories: event.target.value.split('\n').map(line => line.trim()).filter(Boolean) }))} />
          </label>
          <p className="hint" id="tools-hint">Searched for ffmpeg and whisper after the system path, one absolute path per line.</p>
        </>}
        {tab === 'setup' && <>
          <h3>Requirements</h3>
          {checks === null ? <p className="hint"><Spinner /> Checking…</p> : (
            <ul className="checks">
              {checks.map(check => (
                <li key={check.name} data-ok={check.ok}>
                  <span className={'status ' + (check.ok ? 'good' : 'warn')} role="img" aria-label={check.ok ? 'Found' : 'Missing'}><Icon name={check.ok ? 'done' : 'warning'} /></span>
                  <span className="check-text"><span>{check.name}</span><span className="detail" title={check.detail}>{check.detail}</span></span>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">These are not bundled. Anything missing here stops transcription before it starts.</p>
          <div className="setup-actions">
            <button type="button" className="button" data-action="recheck" onClick={handlers.recheck}>Check Again</button>
          </div>
          {configPath && <p className="hint path" title={configPath}>Settings file: {configPath}</p>}
        </>}
      </div>
      <StatusLine status={state.status} />
    </div>
  )
}

export type SettingsProps =
  | { source: 'server'; config?: never; checks?: never; onSave?: never }
  | { config: Config; checks: readonly Check[] | null; onSave?: (config: Config) => Promise<Result<unknown>>; source?: never }

/** `source="server"`: the form edits the server's settings. `config`: it edits those and hands each edit to `onSave`, asking nobody else. */
export function Settings(props: SettingsProps) {
  return props.config !== undefined ? <SuppliedSettings config={props.config} checks={props.checks} onSave={props.onSave} /> : <ServerSettings />
}

function SuppliedSettings({ config, checks, onSave }: { config: Config; checks: readonly Check[] | null; onSave?: (config: Config) => Promise<Result<unknown>> }) {
  // The caller's save may change between renders; an edit made now is handed to the save that is current when it applies.
  const save = useRef(onSave)
  save.current = onSave
  const settings = useOwned(() => createSettings(next => save.current ? save.current(next) : Promise.resolve({ ok: true as const, value: next })))
  useEffect(() => { settings.adopt(config) }, [settings, config])
  const state = useStore(settings.store)
  return <SettingsView state={state} checks={checks} handlers={{ edit: settings.edit, setVocabulary: settings.setVocabulary, setRoots: settings.setRoots }} />
}

function ServerSettings() {
  const { client, settings } = useSession()
  const server = useStore(client.state)
  const state = useStore(settings.store)
  const [checks, setChecks] = useState<readonly Check[] | null>(null)
  const recheck = async () => { const result = await client.call('setup.check', {}); setChecks(result.ok ? result.value : []) }
  // What is found depends on the settings in effect, so look again whenever they change.
  useEffect(() => { void recheck() }, [server.config])  // eslint-disable-line react-hooks/exhaustive-deps
  return <SettingsView state={state} checks={checks} configPath={server.configPath} configError={server.configError}
    handlers={{ edit: settings.edit, setVocabulary: settings.setVocabulary, setRoots: settings.setRoots, recheck: () => { setChecks(null); void recheck() } }} />
}
