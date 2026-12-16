// Builds the app: the engine launcher, the icons, and the Swift shell, signed ad hoc.
// The page is not copied in: the server serves web/dist from the live tree (`pnpm run build:web`).
// usage: node scripts/build-native.ts [--dmg] [--out <directory>] [--engine <command>] [--no-sign]
//   --engine      what the launcher runs (default: this node on this tree's core/cli.ts)
//   --no-sign     leave signing to the caller (the nix build signs with its own tool)
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build, dmg, engine, icons, infoPlist, resources, root, sign } from './bundle.ts'
import { VERSION } from '../core/version.ts'

const flag = (name: string) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined }
const out = resolve(flag('--out') ?? build)
const app = join(out, 'Transcriber.app')
await engine({ command: flag('--engine') }); await icons()
await rm(app, { recursive: true, force: true })
await mkdir(join(app, 'Contents/MacOS'), { recursive: true })
const sources = (await readdir(join(root, 'native'))).filter(f => f.endsWith('.swift')).map(f => join(root, 'native', f))
execFileSync('swiftc', ['-O', '-parse-as-library', '-target', 'arm64-apple-macos26.0', ...sources, '-o', join(app, 'Contents/MacOS/Transcriber')], { stdio: 'inherit' })
await writeFile(join(app, 'Contents/Info.plist'), infoPlist({ name: 'Transcriber', id: 'local.bdsqqq.transcriber', executable: 'Transcriber', version: VERSION, minimumSystem: '26.0' }))
await resources(join(app, 'Contents/Resources'))
if (!process.argv.includes('--no-sign')) sign(app)
if (process.argv.includes('--dmg')) await dmg(app, 'Transcriber', join(out, 'Transcriber.dmg'))
console.log(app)
