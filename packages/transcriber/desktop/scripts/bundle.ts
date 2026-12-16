/** The pieces of the app bundle: Info.plist, icons, the engine binary, and the built web interface. */
import { execFileSync } from 'node:child_process'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const root = join(import.meta.dirname, '..')
export const build = join(root, 'build')

/** Recordings the Dock icon accepts. LSHandlerRank None: accept drops without becoming the default opener. */
const contentTypes = ['public.audiovisual-content', 'public.audio', 'public.movie', 'org.matroska.mkv', 'io.iina.mkv', 'org.matroska.mka', 'io.iina.mka']

export function infoPlist(o: { name: string; id: string; executable: string; version: string; extra?: string; minimumSystem?: string }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${o.name}</string>
  <key>CFBundleDisplayName</key><string>${o.name}</string>
  <key>CFBundleIdentifier</key><string>${o.id}</string>
  <key>CFBundleExecutable</key><string>${o.executable}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${o.version}</string>
  <key>CFBundleVersion</key><string>${o.version}</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>${o.minimumSystem ?? '14.0'}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticTermination</key><false/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>CFBundleDocumentTypes</key><array><dict>
    <key>CFBundleTypeName</key><string>Recording</string>
    <key>CFBundleTypeRole</key><string>Viewer</string>
    <key>LSHandlerRank</key><string>None</string>
    <key>LSItemContentTypes</key><array>${contentTypes.map(t => `<string>${t}</string>`).join('')}</array>
  </dict></array>
${o.extra ?? ''}
</dict></plist>
`
}

/**
 * The engine the app launches: a launcher that runs node on the live core/cli.ts, or `command` when given
 * (the nix build passes the host's `transcriber` wrapper, which also puts whisper.cpp and ffmpeg on PATH).
 * Nothing is compiled in, so edits to the TypeScript take effect at the next server start, without rebuilding the app.
 */
export async function engine(options: { command?: string } = {}) {
  const out = join(build, 'transcriber')
  const command = options.command ? [options.command] : [process.execPath, join(root, 'core/cli.ts')]
  await mkdir(build, { recursive: true })
  await writeFile(out, `#!/bin/sh\nexec ${command.map(quote).join(' ')} "$@"\n`, { mode: 0o755 })
  return out
}
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

/** The page the server serves: built by Vite into web/dist. */
export async function web() {
  execFileSync(join(root, '..', 'node_modules/.bin/vite'), ['build', '--config', join(root, 'web/vite.config.ts'), '--logLevel', 'warn'], { stdio: 'inherit' })
  return join(root, 'web/dist')
}

export async function icons() { execFileSync(process.execPath, [join(root, 'scripts/icons.ts')], { stdio: 'inherit' }) }

/** Copy the engine launcher and icons into Contents/Resources. The server serves web/dist from the live tree. */
export async function resources(resourcesDir: string) {
  await mkdir(resourcesDir, { recursive: true })
  await cp(join(build, 'transcriber'), join(resourcesDir, 'transcriber'))
  await cp(join(build, 'icons/AppIcon.icns'), join(resourcesDir, 'AppIcon.icns'))
  await rm(join(resourcesDir, 'frames'), { recursive: true, force: true })
  await cp(join(build, 'icons/frames'), join(resourcesDir, 'frames'), { recursive: true })
}

/** Ad-hoc signature: local use only. Sharing would need a Developer ID and notarization. */
export function sign(app: string) { execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app], { stdio: 'inherit' }) }

export async function dmg(app: string, name: string, out: string) {
  const stage = join(build, 'dmg-' + name.replace(/\W/g, ''))
  await rm(stage, { recursive: true, force: true }); await mkdir(stage)
  await cp(app, join(stage, name + '.app'), { recursive: true, verbatimSymlinks: true })
  execFileSync('ln', ['-s', '/Applications', join(stage, 'Applications')])
  await rm(out, { force: true })
  execFileSync('hdiutil', ['create', '-volname', name, '-srcfolder', stage, '-ov', '-format', 'UDZO', out], { stdio: 'inherit' })
  await rm(stage, { recursive: true, force: true })
}

export { writeFile }
