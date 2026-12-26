import { access, constants, stat } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import type { Config } from './config.ts'
import type { Check } from './protocol.ts'

export const tools = ['ffmpeg', 'ffprobe', 'whisper-cli', 'whisper-vad-speech-segments'] as const

/** PATH first, then configured directories: Finder-launched apps get a minimal PATH. */
export function searchPath(config: Config, base = process.env.PATH ?? '') {
  return [...base.split(delimiter).filter(Boolean), ...config.toolDirectories].filter((d, i, all) => all.indexOf(d) === i).join(delimiter)
}

async function find(tool: string, path: string) {
  for (const directory of path.split(delimiter)) {
    const candidate = join(directory, tool)
    try { await access(candidate, constants.X_OK); if ((await stat(candidate)).isFile()) return candidate } catch {}
  }
}

/** Reports what is missing before a long recording is queued; it does not run any model. */
export async function preflight(config: Config, path = searchPath(config)): Promise<Check[]> {
  const checks: Check[] = []
  for (const tool of tools) {
    const found = await find(tool, path)
    checks.push({ name: tool, ok: !!found, detail: found ?? 'not found in PATH or tool directories' })
  }
  for (const [name, file] of [['model', config.model], ['speech detector', config.speechDetector]] as const) {
    const info = await stat(file).catch(() => undefined)
    checks.push({ name, ok: !!info?.isFile(), detail: info?.isFile() ? `${file} (${(info.size / 1e6).toFixed(0)} MB)` : 'missing: ' + file })
  }
  return checks
}
