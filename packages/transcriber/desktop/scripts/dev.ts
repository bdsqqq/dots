// Development: a real server (its own data folder, so the real queue is not touched) plus Vite with hot reload.
// usage: node scripts/dev.ts [--real]      --real uses your actual queue and settings instead of a scratch folder
import { setTimeout as sleep } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readServerFile } from '../core/server.ts'

const root = join(import.meta.dirname, '..')
const real = process.argv.includes('--real')
const home = real ? undefined : join(root, 'build', 'dev-home')
if (home) await mkdir(home, { recursive: true })
const env = { ...process.env, ...(home ? { TRANSCRIBER_HOME: home, TRANSCRIBER_CONFIG: join(home, 'config.json') } : {}) }
const origin = 'http://127.0.0.1:5173'

// Port 0: never collides with a server you already have running. Vite is told which port it got.
const server = spawn(process.execPath, [join(root, 'core/cli.ts'), 'server', '--port', real ? '47823' : '0', '--idle-exit', '0', '--dev-origin', origin], { env, stdio: 'inherit' })
let found: Awaited<ReturnType<typeof readServerFile>>
for (let i = 0; i < 200 && found?.pid !== server.pid; i++) { await sleep(50); found = await readServerFile(home) }
if (!found || found.pid !== server.pid) { console.error('the server did not start (is another one already running for this data folder?)'); server.kill(); process.exit(1) }
const record = found

const vite = spawn(join(root, '..', 'node_modules/.bin/vite'), ['--config', join(root, 'web/vite.config.ts')], { env: { ...env, TRANSCRIBER_DEV_PORT: String(record.port) }, stdio: 'inherit' })
console.log(`\n  open  ${origin}/#token=${record.token}\n  data  ${home ?? 'your real queue and settings'}\n`)
const stop = () => { vite.kill(); server.kill('SIGTERM') }
process.on('SIGINT', stop); process.on('SIGTERM', stop)
vite.once('exit', stop); server.once('exit', () => { vite.kill(); process.exit(0) })
