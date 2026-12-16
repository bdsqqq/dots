/** Render the shared icon assets: AppIcon.icns plus Dock frames used by both shells. */
import { execFileSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FRAME_COUNT, renderIcon, renderSmallIcon, type IconState } from '../icon/icon.ts'

const root = join(import.meta.dirname, '..'), out = join(root, 'build/icons'), svg = join(out, 'svg')
await rm(out, { recursive: true, force: true })
await mkdir(svg, { recursive: true }); await mkdir(join(out, 'frames'), { recursive: true })
const rasterizer = join(root, 'build/rasterize')
execFileSync('swiftc', ['-O', join(root, 'icon/rasterize.swift'), '-o', rasterizer], { stdio: 'inherit' })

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
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(out, 'AppIcon.icns')], { stdio: 'inherit' })
console.log('icons →', out)
