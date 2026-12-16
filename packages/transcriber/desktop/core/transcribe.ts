import { constants } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, open, rm, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  audio, combine, labelSpeaker, render, splitTracks, transcribe as recognize, whisperCpp,
  type Transcript, type TranscriptionModel,
} from '../../src/transcription.ts'
import type { Config, SpeakerTrack } from './config.ts'

export class RecordingError extends Error {
  readonly code: 'not-a-file' | 'missing-track' | 'output-unwritable' | 'no-audio'
  constructor(code: 'not-a-file' | 'missing-track' | 'output-unwritable' | 'no-audio', message: string) { super(message); this.code = code }
}

/** Everything that differs between the app, the CLI, and tests is passed in, not read ambiently. */
export type TranscribeDeps = {
  /** Directory for intermediate WAV/clip files; deleted after each recording. */
  workRoot: string
  /** Defaults to local whisper.cpp from the config paths. Tests substitute a controlled model. */
  model?: (config: Config) => TranscriptionModel
  onStep?: (step: string) => void
}

/**
 * Transcribe one recording and write Markdown next to it.
 * Split mode selects zero-based audio-array indices; every requested track is
 * checked before any recognition starts. Existing files are never overwritten.
 * `speakers` replaces the configured speakers for this one file (names chosen during review).
 */
export async function transcribeRecording(deps: TranscribeDeps, config: Config, input: string, speakers?: readonly SpeakerTrack[]): Promise<{ output: string }> {
  const info = await lstat(input).catch(() => undefined)
  if (!info?.isFile()) throw new RecordingError('not-a-file', 'Not a regular file: ' + input)
  const step = deps.onStep ?? (() => {})
  await mkdir(deps.workRoot, { recursive: true, mode: 0o700 })
  const work = await mkdtemp(join(deps.workRoot, 'job-'))
  // The transcription library reads its scratch location at call time; jobs are sequential.
  const previous = process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY
  process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY = work
  try {
    const model = (deps.model ?? (c => whisperCpp({ model: c.model, speechDetector: c.speechDetector })))(config)
    const options = { model, language: config.language, vocabulary: config.vocabulary }
    let transcript: Transcript
    if (config.mode === 'split') {
      step('reading tracks')
      const tracks = await splitTracks(audio(input))
      const requested = speakers ?? config.speakers
      if (!requested.length) throw new RecordingError('missing-track', 'No tracks are named. Name at least one track.')
      const selected = requested.map(speaker => {
        const track = tracks[speaker.track]
        if (!track) throw new RecordingError('missing-track', `No audio track ${speaker.track} for ${speaker.name}. This file has: ${tracks.map((t, i) => `${i} ${t.name}`).join(', ')}`)
        return { ...speaker, track }
      })
      const parts: Transcript[] = []
      for (const [index, speaker] of selected.entries()) {
        step(`transcribing ${speaker.name} (${index + 1}/${selected.length})`)
        parts.push(labelSpeaker(await recognize({ ...options, audio: speaker.track }), speaker.name))
      }
      transcript = combine(...parts)
    } else {
      step('transcribing')
      const result = await recognize({ ...options, audio: input })
      transcript = config.speaker ? labelSpeaker(result, config.speaker) : result
    }
    step('writing')
    return { output: await writeBeside(input, render(transcript)) }
  } finally {
    if (previous === undefined) delete process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY
    else process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY = previous
    await rm(work, { recursive: true, force: true })
  }
}

/** `session.mkv` → `session.md`, then `session 2.md`, … Publishing is exclusive. */
export async function writeBeside(input: string, markdown: string): Promise<string> {
  const directory = dirname(input), stem = basename(input, extname(input))
  const staged = join(directory, '.' + stem + '.' + randomUUID() + '.partial')
  let handle
  try { handle = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644) }
  catch (error) { throw new RecordingError('output-unwritable', `Cannot write next to the recording (${(error as Error).message})`) }
  try {
    try { await handle.writeFile(markdown, 'utf8') } finally { await handle.close() }
    for (let n = 1; n < 1000; n++) {
      const output = join(directory, stem + (n === 1 ? '' : ' ' + n) + '.md')
      try { await link(staged, output); return output }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    }
    throw new RecordingError('output-unwritable', 'Too many existing transcripts named ' + stem)
  } finally { await unlink(staged).catch(() => {}) }
}
