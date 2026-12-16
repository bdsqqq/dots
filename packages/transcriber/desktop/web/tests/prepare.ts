// Run with node by web/tests/support.ts: makes one test's private world (stand-in recognition tools, synthetic recordings, settings).
// usage: node web/tests/prepare.ts <directory> <recording-name>...   → prints JSON
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRecording, makeStubTools, testConfig } from '../../core/testing.ts'

const [directory, ...names] = process.argv.slice(2) as [string, ...string[]]
await mkdir(directory, { recursive: true })
const root = await realpath(directory)
const home = join(root, 'home'), recordings = join(root, 'recordings')
await mkdir(home); await mkdir(join(recordings, 'older'), { recursive: true })
const stubs = await makeStubTools(join(root, 'stubs'))
for (const name of names) makeRecording(join(recordings, name), 1)
await writeFile(join(recordings, 'notes.txt'), 'not a recording')
const config = testConfig({ allowedRoots: [recordings] })
await writeFile(join(home, 'config.json'), JSON.stringify(config))
console.log(JSON.stringify({ root, home, recordings, control: stubs.control, path: stubs.path, config }))
