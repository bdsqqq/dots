import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fetchModels, verify, type ModelSpec } from './models.ts'

const body = (text: string) => new Response(new TextEncoder().encode(text))
const spec = (text: string, file = 'a.bin'): ModelSpec => ({ name: file, file, url: 'https://example.invalid/' + file, sha256: createHash('sha256').update(text).digest('hex') })

test('fetch downloads only what is missing, verifies it, and never overwrites a file with another hash', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'models-'))
  const a = spec('alpha', 'a.bin'), b = spec('beta', 'b.bin')
  const asked: string[] = []
  const download = async (url: string) => { asked.push(url); return body(url.endsWith('a.bin') ? 'alpha' : 'beta') }
  expect((await verify(directory, [a, b])).map(s => s.state)).toEqual(['missing', 'missing'])
  expect((await fetchModels({ directory, specs: [a, b], download })).map(s => s.state)).toEqual(['ok', 'ok'])
  expect(await readFile(join(directory, 'a.bin'), 'utf8')).toBe('alpha')
  // a second fetch has nothing to do
  await fetchModels({ directory, specs: [a, b], download })
  expect(asked).toEqual([a.url, b.url])
  // someone else's file at the same name is reported, not replaced
  await writeFile(join(directory, 'b.bin'), 'mine')
  expect((await verify(directory, [b]))[0]!.state).toBe('mismatch')
  await expect(fetchModels({ directory, specs: [b], download })).rejects.toThrow('move it aside')
  expect(await readFile(join(directory, 'b.bin'), 'utf8')).toBe('mine')
})

test('a corrupt download is rejected and leaves nothing behind', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'models-'))
  const a = spec('alpha')
  await expect(fetchModels({ directory, specs: [a], download: async () => body('tampered') })).rejects.toThrow('expected ' + a.sha256)
  expect((await verify(directory, [a]))[0]!.state).toBe('missing')
  await expect(readFile(join(directory, 'a.bin.partial'))).rejects.toThrow()
  await expect(fetchModels({ directory, specs: [a], download: async () => new Response(null, { status: 404 }) })).rejects.toThrow('download failed (404)')
})
