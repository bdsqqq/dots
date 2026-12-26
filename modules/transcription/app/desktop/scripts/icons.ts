/** Render the shared icon assets: AppIcon.icns plus Dock frames used by both shells. */
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FRAME_COUNT, renderIcon, renderSmallIcon, type IconState } from '../icon/icon.ts'

const root = join(import.meta.dirname, '..'), out = join(root, 'build/icons'), svg = join(out, 'svg')
await rm(out, { recursive: true, force: true })
await mkdir(svg, { recursive: true }); await mkdir(join(out, 'frames'), { recursive: true })
const rasterizer = join(root, 'build/rasterize')
execFileSync('swiftc', ['-O', ...(process.env.SWIFT_TARGET ? ['-target', process.env.SWIFT_TARGET] : []), join(root, 'icon/rasterize.swift'), '-o', rasterizer], { stdio: 'inherit' })

const jobs: string[] = []
const add = async (name: string, content: string, sizes: [number, string][]) => {
  const path = join(svg, name + '.svg'); await writeFile(path, content)
  for (const [size, png] of sizes) jobs.push(String(size), path, png)
}
// iconset for the .icns (idle appearance).
const iconset = join(out, 'AppIcon.iconset'); await mkdir(iconset)
const small: [number, string][] = [], large: [number, string][] = []
for (const base of [16, 32, 128, 256, 512]) {
  for (const [px, name] of [[base, `icon_${base}x${base}.png`], [base * 2, `icon_${base}x${base}@2x.png`]] as const) {
    (px <= 64 ? small : large).push([px, join(iconset, name)])
  }
}
await add('small', renderSmallIcon(), small)
await add('idle', renderIcon('idle'), [...large, [1024, join(out, 'icon.png')]])
// Dock frames at 512 px (Dock maximum is 256 pt, i.e. 512 px on Retina).
for (const state of ['idle', 'done', 'failed'] as IconState[]) await add('dock-' + state, renderIcon(state), [[512, join(out, 'frames', state + '.png')]])
for (let i = 0; i < FRAME_COUNT; i++) {
  await add('working-' + i, renderIcon('working', i / FRAME_COUNT), [[512, join(out, 'frames', `working-${String(i).padStart(2, '0')}.png`)]])
}
execFileSync(rasterizer, jobs, { stdio: 'inherit' })
await writeFile(join(out, 'AppIcon.icns'), await icns(iconset))
console.log('icons →', out)

/**
 * An .icns is a header plus PNG chunks keyed by size, so it is written here rather than by Apple's iconutil,
 * which keeps the build reproducible outside Xcode (nix builds the app with only swiftc and the SDK).
 */
async function icns(directory: string) {
  const types: [string, string][] = [
    ['icp4', 'icon_16x16.png'], ['icp5', 'icon_32x32.png'], ['ic11', 'icon_16x16@2x.png'], ['ic12', 'icon_32x32@2x.png'],
    ['ic07', 'icon_128x128.png'], ['ic13', 'icon_128x128@2x.png'], ['ic08', 'icon_256x256.png'], ['ic14', 'icon_256x256@2x.png'],
    ['ic09', 'icon_512x512.png'], ['ic10', 'icon_512x512@2x.png'],
  ]
  const chunks = await Promise.all(types.map(async ([type, file]) => {
    const png = await readFile(join(directory, file))
    const head = Buffer.alloc(8); head.write(type, 0, 'ascii'); head.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([head, png])
  }))
  const head = Buffer.alloc(8); head.write('icns', 0, 'ascii'); head.writeUInt32BE(8 + chunks.reduce((n, c) => n + c.length, 0), 4)
  return Buffer.concat([head, ...chunks])
}
