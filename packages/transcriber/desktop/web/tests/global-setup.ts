import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The tests drive the BUILT page, served by the real server: build it (with the fixtures page) before anything runs. */
export default function globalSetup() {
  const web = join(dirname(fileURLToPath(import.meta.url)), '..')
  execFileSync(join(web, '..', '..', 'node_modules', '.bin', 'vite'), ['build', '--config', join(web, 'vite.config.ts'), '--mode', 'test', '--logLevel', 'warn'], { stdio: 'inherit' })
}
