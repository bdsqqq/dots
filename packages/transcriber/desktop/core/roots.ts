import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'

/** A path the engine refuses, kept distinguishable: malformed, outside the allowed folders, or not there. */
export class PathError extends Error {
  readonly kind: 'invalid-input' | 'denied' | 'not-found'; readonly code: string
  constructor(kind: 'invalid-input' | 'denied' | 'not-found', code: string, message: string) { super(message); this.kind = kind; this.code = code }
}

/** Used when the settings name no folders: the home folder, and external drives. */
export const defaultRoots = () => process.platform === 'darwin' ? [homedir(), '/Volumes'] : [homedir(), '/media', '/mnt', '/run/media']

/** Roots as the disk really has them (symlinks resolved). A root that does not exist allows nothing. */
export async function realRoots(roots: readonly string[]): Promise<string[]> {
  const real = await Promise.all(roots.filter(isAbsolute).map(root => realpath(root).catch(() => undefined)))
  return real.filter((root): root is string => !!root).filter((root, i, all) => all.indexOf(root) === i)
}

const inside = (root: string, path: string) => root === sep || path === root || path.startsWith(root + sep)

/**
 * The real location of `raw`, or a PathError when it is not inside one of `roots` (already real, see realRoots).
 * Symlinks are resolved before comparing, so a link inside a root that points out of it is refused,
 * and `..` cannot climb out. A file that does not exist yet is judged by its deepest existing folder.
 */
export async function resolveInside(roots: readonly string[], raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || !raw || raw.includes('\0')) throw new PathError('invalid-input', 'invalid-path', 'A path must be a non-empty string.')
  if (!isAbsolute(raw)) throw new PathError('invalid-input', 'invalid-path', 'Paths must be absolute: ' + raw)
  let existing = resolve(raw)
  const missing: string[] = []
  let real: string | undefined
  for (;;) {
    try { real = await realpath(existing); break }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw new PathError('denied', 'unreadable-path', `Cannot read ${raw} (${code}).`)
      if (dirname(existing) === existing) throw new PathError('not-found', 'no-such-path', 'No such path: ' + raw)
      missing.unshift(basename(existing)); existing = dirname(existing)
    }
  }
  const path = missing.length ? join(real, ...missing) : real
  if (!roots.some(root => inside(root, path))) {
    throw new PathError('denied', 'outside-allowed-roots', `${raw} is outside the allowed folders (${roots.join(', ') || 'none'}). Add its folder to "allowedRoots" in the settings to allow it.`)
  }
  return path
}

const mediaExtensions = new Set(['.mkv', '.mka', '.mp4', '.m4a', '.m4v', '.mov', '.mp3', '.wav', '.flac', '.aac', '.ogg', '.opus', '.webm', '.aiff', '.caf'])
const listLimit = 2000

export type PathEntry = { name: string; path: string; kind: 'directory' | 'file'; size?: number; media: boolean }

/** One folder's contents for choosing recordings by path. Hidden entries and links that leave the roots are left out. */
export async function listDirectory(roots: readonly string[], directory?: string) {
  if (!roots.length) throw new PathError('denied', 'no-allowed-roots', 'No allowed folder exists. Set "allowedRoots" in the settings.')
  const real = await resolveInside(roots, directory ?? roots[0])
  const info = await stat(real).catch(() => undefined)
  if (!info) throw new PathError('not-found', 'no-such-path', 'No such folder: ' + directory)
  if (!info.isDirectory()) throw new PathError('invalid-input', 'not-a-directory', 'Not a folder: ' + directory)
  let names
  try { names = await readdir(real, { withFileTypes: true }) }
  catch (error) { throw new PathError('denied', 'unreadable-path', `Cannot list ${real} (${(error as NodeJS.ErrnoException).code}).`) }
  const visible = names.filter(entry => !entry.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))
  const entries: PathEntry[] = []
  for (const entry of visible.slice(0, listLimit)) {
    let path = join(real, entry.name)
    if (entry.isSymbolicLink()) { try { path = await resolveInside(roots, path) } catch { continue } }
    const target = await stat(path).catch(() => undefined)
    if (target?.isDirectory()) entries.push({ name: entry.name, path, kind: 'directory', media: false })
    else if (target?.isFile()) entries.push({ name: entry.name, path, kind: 'file', size: target.size, media: mediaExtensions.has(extname(entry.name).toLowerCase()) })
  }
  entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory'))
  const parent = dirname(real)
  return { directory: real, ...(parent !== real && roots.some(root => inside(root, parent)) ? { parent } : {}), roots: [...roots], entries, truncated: visible.length > listLimit }
}
