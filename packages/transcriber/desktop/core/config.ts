import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { type } from 'arktype'
import { ConfigSchema, type Config, type SpeakerTrack } from './contract.ts'
import { modelDirectory, models } from './models.ts'

export { ConfigSchema }
export type { Config, SpeakerTrack }

export class ConfigError extends Error { readonly code = 'invalid-config' }

export const defaultConfig: Config = {
  version: 1,
  mode: 'split',
  onDrop: 'review',
  speakers: [{ track: 1, name: 'ana' }, { track: 2, name: 'bruno' }],
  language: 'pt',
  vocabulary: [],
  model: join(modelDirectory(), models[0]!.file),
  speechDetector: join(modelDirectory(), models[1]!.file),
  // Searched after PATH, for apps opened from Finder with a minimal PATH. Nix profiles come first so the
  // nix-provided whisper.cpp wins over any leftover Homebrew copy.
  toolDirectories: [join('/etc/profiles/per-user', process.env.USER ?? '', 'bin'), '/run/current-system/sw/bin', join(homedir(), '.nix-profile/bin'), '/opt/homebrew/bin', '/usr/local/bin'],
}

/** Where the server keeps its settings, queue, listening copies and its address. */
export const dataDirectory = () => process.env.TRANSCRIBER_HOME
  ?? (process.platform === 'darwin'
    ? join(homedir(), 'Library/Application Support/Transcriber')
    : join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'transcriber'))
export const configPath = () => process.env.TRANSCRIBER_CONFIG ?? join(dataDirectory(), 'config.json')

/** Validate untrusted JSON (UI saves, hand edits). Every exposed entry path calls this. */
export function parseConfig(raw: unknown): Config {
  const result = ConfigSchema(raw)
  if (result instanceof type.errors) throw new ConfigError(result.summary)
  for (const path of [result.model, result.speechDetector, ...result.toolDirectories, ...(result.allowedRoots ?? [])]) {
    if (!isAbsolute(path)) throw new ConfigError('Paths must be absolute: ' + path)
  }
  if (result.mode === 'split') {
    const tracks = result.speakers.map(s => s.track)
    if (new Set(tracks).size !== tracks.length) throw new ConfigError('Each audio track may be assigned to only one speaker')
  }
  return result
}

/** A missing file means defaults; a malformed file is an error, never silently replaced. */
export async function loadConfig(path = configPath()): Promise<Config> {
  let text: string
  try { text = await readFile(path, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultConfig; throw error }
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new ConfigError('Config is not valid JSON: ' + path) }
  return parseConfig(json)
}

export async function saveConfig(raw: unknown, path = configPath()): Promise<Config> {
  const config = parseConfig(raw)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const staged = join(dirname(path), '.config-' + randomUUID() + '.tmp')
  await writeFile(staged, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  await rename(staged, path)
  return config
}
