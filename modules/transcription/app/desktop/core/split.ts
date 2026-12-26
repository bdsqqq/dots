import { spawn } from 'node:child_process'
import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { TrackPreview } from './protocol.ts'
import { RecordingError } from './transcribe.ts'

/** Runs a tool to completion, or kills it as soon as the signal aborts. */
function run(command: string[], signal: AbortSignal): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('aborted', 'AbortError'))
    const child = spawn(command[0]!, command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', d => { stdout += d }); child.stderr.on('data', d => { stderr += d })
    const abort = () => child.kill('SIGTERM')
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', reject)
    child.once('close', code => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(new DOMException('aborted', 'AbortError'))
      else if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`process failed (${code}): ${command.join(' ')}\n${stderr.slice(-2000)}`))
    })
  })
}

type Stream = { index: number; codec_type: string; codec_name?: string; channels?: number; duration?: string; tags?: { title?: string; DURATION?: string } }

/** Reads the volume line volumedetect prints; absent for an empty track. */
export function parseVolume(log: string) {
  const mean = /mean_volume:\s*(-?[\d.]+|-inf) dB/.exec(log)?.[1], max = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(log)?.[1]
  const number = (v?: string) => v === undefined || v === '-inf' ? undefined : Number(v)
  return { meanVolumeDb: number(mean), maxVolumeDb: number(max) }
}

/**
 * Extracts every audio track into its own small listening copy (mono AAC) so the user can hear who is who.
 * Track numbers are zero-based positions among the audio tracks, the same numbering transcription uses.
 * The listening copies are never transcribed; they live under `previewDirectory` and are the caller's to delete.
 */
export async function splitForReview(
  deps: { previewDirectory: string; onStep?: (step: string) => void },
  input: string,
  signal: AbortSignal,
): Promise<TrackPreview[]> {
  const probe = JSON.parse((await run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', input], signal)).stdout) as { streams?: Stream[]; format?: { duration?: string } }
  const audio = (probe.streams ?? []).filter(s => s.codec_type === 'audio')
  if (!audio.length) throw new RecordingError('no-audio', 'This file has no audio tracks.')
  await mkdir(deps.previewDirectory, { recursive: true, mode: 0o700 })
  const formatDuration = probe.format?.duration ? Number(probe.format.duration) : undefined
  const tracks: TrackPreview[] = []
  try {
    for (const [index, stream] of audio.entries()) {
      deps.onStep?.(`splitting track ${index + 1} of ${audio.length}`)
      const out = join(deps.previewDirectory, `track-${index}.m4a`)
      const log = (await run(['ffmpeg', '-nostdin', '-hide_banner', '-nostats', '-v', 'info', '-n', '-i', input, '-map', `0:a:${index}`, '-vn', '-ac', '1', '-c:a', 'aac', '-b:a', '64k', '-af', 'volumedetect', out], signal)).stderr
      const duration = Number(stream.duration) || formatDuration
      tracks.push({ index, title: stream.tags?.title, codec: stream.codec_name ?? 'unknown', channels: stream.channels ?? 1,
        durationSeconds: Number.isFinite(duration) ? duration : undefined, ...parseVolume(log), path: out, bytes: (await stat(out)).size })
    }
  } catch (error) { await rm(deps.previewDirectory, { recursive: true, force: true }); throw error }
  return tracks
}
