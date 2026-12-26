import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Compared by `transcriber start`: a server from another build is replaced once it is idle.
 * Read from package.json, so a version bump there is the one step that makes running servers yield to new code.
 */
export const VERSION: string = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')).version
