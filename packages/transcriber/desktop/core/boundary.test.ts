import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/** Every module reachable from `entry` through relative imports, and every bare specifier any of them imports (types included). */
async function importGraph(entry: string, read: (path: string) => Promise<string> = path => readFile(path, 'utf8'), exists: (path: string) => boolean = existsSync, leaf: (path: string) => boolean = () => false) {
  const transpiler = new Bun.Transpiler({ loader: 'tsx' })
  const files = new Set<string>(), external = new Set<string>()
  async function visit(file: string) {
    if (files.has(file)) return
    files.add(file)
    // A leaf is recorded as reached, and not looked into.
    if (leaf(file)) return
    const source = await read(file)
    // scanImports drops type-only imports; a type import is harmless at runtime but still couples the contract to that module.
    const specifiers = new Set([...transpiler.scanImports(source).map(i => i.path), ...[...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]!)])
    for (const specifier of specifiers) {
      if (specifier.startsWith('.')) {
        const base = resolve(dirname(file), specifier)
        if (/\.(css|svg|png)$/.test(base)) continue
        const candidates = /\.tsx?$/.test(base) ? [base] : [base + '.ts', base + '.tsx']
        await visit(candidates.find(candidate => exists(candidate)) ?? candidates[0]!)
      }
      else if (!specifier.startsWith('react/jsx-')) external.add(specifier)   // added by the JSX transform, not written by anyone
    }
  }
  await visit(entry)
  return { files: [...files], external: [...external].sort() }
}

test('the browser-safe contract imports arktype and nothing else: no node, no bun, no other core module', async () => {
  const graph = await importGraph(join(import.meta.dir, 'contract.ts'))
  expect(graph.external).toEqual(['arktype'])
  expect(graph.files).toEqual([join(import.meta.dir, 'contract.ts')])
  expect(await readFile(join(import.meta.dir, 'contract.ts'), 'utf8')).not.toMatch(/\b(process|Bun|require)\s*[.(]/)
})

test('the check is able to fail: it sees node imports where they exist, directly or through another module', async () => {
  expect((await importGraph(join(import.meta.dir, 'operations.ts'))).external).toContain('node:fs/promises')
  const fixture: Record<string, string> = {
    '/f/contract.ts': "import { type } from 'arktype'\nimport type { X } from './helper'\nexport const a = type('string')",
    '/f/helper.ts': "import { readFile } from 'node:fs/promises'\nexport type X = typeof readFile",
  }
  const graph = await importGraph('/f/contract.ts', async path => fixture[path]!, path => path in fixture)
  expect(graph.external).toEqual(['arktype', 'node:fs/promises'])
  expect(graph.files).toHaveLength(2)
})

test('the page reaches the engine only through the contract, and only for its types: nothing from node or the handlers is bundled', async () => {
  const web = join(import.meta.dir, '..', 'web', 'src')
  for (const entry of ['main.tsx', 'fixtures.tsx']) {
    const graph = await importGraph(join(web, entry), undefined, undefined, file => !file.startsWith(web))
    // everything the page imports from outside itself
    expect(graph.external).toEqual(['react', 'react-dom/client'])
    expect(graph.files.filter(file => !file.startsWith(web))).toEqual([join(import.meta.dir, 'contract.ts')])
    // and the contract only as types, so not even arktype is shipped to the browser
    for (const file of graph.files.filter(file => file.startsWith(web))) {
      const source = await readFile(file, 'utf8')
      for (const line of source.split('\n').filter(line => /from ['"](\.\.\/)+core\//.test(line))) expect([file, line.trimStart().startsWith('import type ')]).toEqual([file, true])
    }
  }
  // the built page, when there is one, says the same: no engine code, no schema library, no node
  const assets = join(import.meta.dir, '..', 'web', 'dist', 'assets')
  for (const name of (await readdir(assets).catch(() => [] as string[])).filter(name => name.endsWith('.js'))) {
    const bundle = await readFile(join(assets, name), 'utf8')
    // (a module specifier, quoted: React's own code has object keys called `node`)
    for (const marker of ['"node:', "'node:", 'arktype', 'createInvoke', 'whisper-cli', 'Bun.serve']) expect([name, marker, bundle.includes(marker)]).toEqual([name, marker, false])
  }
})
