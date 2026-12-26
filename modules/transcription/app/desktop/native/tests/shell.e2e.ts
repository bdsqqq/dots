// The built app, checked from the inside (native/SelfTest.swift) and from the outside (processes, files, the server).
// It runs the real Transcriber.app against its own bundled engine, with a private data folder, a synthetic recording and
// stand-in recognition tools. The app does not take focus or show a Dock icon while it tests itself; its window opens
// behind the others for a few seconds.
// usage: node native/tests/shell.e2e.ts <Transcriber.app> [<directory for the report and pictures>]
import { setTimeout as sleep } from 'node:timers/promises'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { httpInvoke } from '../../core/client.ts'
import { call } from '../../core/contract.ts'
import { stopServer } from '../../core/lifecycle.ts'
import { readServerFile } from '../../core/server.ts'
import { alive, descendants, makeRecording, makeStubTools, testConfig } from '../../core/testing.ts'

const app = resolve(process.argv[2] ?? join(import.meta.dirname, '../../build/Transcriber.app'))
const root = await realpath(await mkdtemp(join(tmpdir(), 'transcriber-shell-')))
const out = resolve(process.argv[3] ?? join(root, 'out'))
const home = join(root, 'home'), recordings = join(root, 'recordings')
await mkdir(home); await mkdir(recordings); await mkdir(out, { recursive: true })
const stubs = await makeStubTools(join(root, 'stubs'))
const recording = join(recordings, 'session.mkv'), second = join(recordings, 'second.mkv')
makeRecording(recording, 1); makeRecording(second, 1)
await writeFile(join(home, 'config.json'), JSON.stringify(testConfig({ allowedRoots: [recordings] })))

let failures = 0
const expect = (ok: boolean, what: string, detail?: unknown) => { if (ok) console.log('ok  ', what); else { failures++; console.log('FAIL', what, detail === undefined ? '' : JSON.stringify(detail)) } }
const env = {
  ...process.env, TRANSCRIBER_HOME: home, TRANSCRIBER_CONFIG: join(home, 'config.json'), TRANSCRIBER_BASE_PATH: stubs.path,
  TRANSCRIBER_PORT: '0', TRANSCRIBER_IDLE_EXIT_SECONDS: '0', TRANSCRIBER_SHELL_TEST: out, TRANSCRIBER_TEST_FILE: recording, TRANSCRIBER_TEST_FILE_2: second,
}

try {
  expect(existsSync(join(import.meta.dirname, '../../web/dist/index.html')), 'the live tree has a built web interface')
  expect(existsSync(join(app, 'Contents/Resources/transcriber')), 'the app bundles the engine')
  expect(spawnSync('codesign', ['--verify', '--deep', app]).status === 0, 'the app is signed and intact')
  expect((await readServerFile(home)) === undefined, 'no server is running before the app starts')

  const child = spawn(join(app, 'Contents/MacOS/Transcriber'), [], { env, stdio: 'ignore' })
  const code = await Promise.race([new Promise<number | null>(done => child.once('exit', done)), sleep(120_000).then(() => 'timeout' as const)])
  if (code === 'timeout') { child.kill('SIGKILL'); expect(false, 'the app finished its self-test in time') }
  const report = await readFile(join(out, 'report.json'), 'utf8').then(JSON.parse, () => undefined) as Record<string, any> | undefined
  expect(!!report, 'the app wrote its report')
  if (report) {
    for (const step of report.steps as string[]) expect(step.startsWith('ok'), 'app: ' + step.slice(5))
    expect((report.steps as string[]).length >= 13, 'every step of the self-test ran', report.steps.length)
    // the page: served by the server the app found, shown as the app's own interface
    expect(report.page?.origin === `http://127.0.0.1:${report.connection?.port}`, 'the window shows the page from the server the app started', report.page)
    expect(report.page?.hash === '', 'the key was removed from the page address', report.page?.hash)
    expect(report.page?.inApp === true && report.page?.hasShell === true, 'the page knows it is inside the app', report.page)
    expect(/rgba\(0, 0, 0, 0\)|transparent/.test(report.page?.bodyBackground ?? ''), 'the page paints no background, so the window material shows through', report.page?.bodyBackground)
    expect(report.page?.overflow === false && report.smallest?.overflow === false, 'the page fits the window, at its default and smallest size', report.smallest)
    expect(report.smallest?.width === 300 && report.smallest?.add === true && report.smallest?.play === true, 'the smallest window is the 300 px the page is laid out for, with Add and Play visible', report.smallest)
    expect(report.window?.titleHidden && report.window?.transparentTitlebar && report.window?.pageBelowTitlebar && report.window?.acceptsFileDrops, 'window chrome: bare title bar above the page, file drops accepted', report.window)
    expect(report.window?.material === 'NSVisualEffectView', 'the window material is behind the page', report.window?.material)
    // the dropped file: the real path reached the server
    expect(report.afterDrop?.path === recording && report.afterDrop?.status === 'staged', 'a dropped file reaches the queue by its real path, and waits', report.afterDrop)
    expect(report.afterDrop?.dock?.state === 'idle' && report.afterDrop?.dock?.badge === '1', 'the Dock shows one file waiting', report.afterDrop?.dock)
    // the Dock followed the event stream through the run
    const dock = (report.dock as { state: string; badge: string }[]).map(d => d.state + (d.badge ? ':' + d.badge : ''))
    expect(JSON.stringify(report.afterDockDrop?.paths) === JSON.stringify([recording, second]) && report.afterDockDrop?.badge === '2', 'a file dropped on the Dock icon reaches the queue by its real path', report.afterDockDrop)
    expect(dock.includes('working:1/2') && dock.includes('working:2/2'), 'the Dock showed each file being worked on, at its position in the run', dock)
    expect(dock.at(-1) === 'done' || dock.includes('done'), 'the Dock showed the finished state', dock)
    expect(JSON.stringify(report.notifications) === JSON.stringify([['Transcription finished', '2 saved']]), 'one notification, for the finished queue', report.notifications)
    expect(JSON.stringify(report.revealed) === JSON.stringify([join(recordings, 'session.md')]), 'Show in Finder resolves the row to its transcript, and ignores a path it was not told about', report.revealed)
    expect(report.item?.status === 'saved', 'the files were transcribed', report.item)
  }
  for (const name of ['session.md', 'second.md']) expect(existsSync(join(recordings, name)) && (await readFile(join(recordings, name), 'utf8')).includes('**ana:** stub words'), `the transcript is beside the recording (${name})`)
  for (const picture of ['1-empty', '2-settings', '3-saved', '4-smallest']) expect(existsSync(join(out, picture + '.png')), `the app drew its page (${picture}.png)`)

  // the app has quit. The server it started has not.
  expect(code === 0, 'the app quit cleanly', code)
  const record = await readServerFile(home)
  expect(!!record && alive(record.pid), 'quitting the app left the server running')
  if (record) {
    expect(record.pid === report?.connection?.pid, 'it is the same server the app was using')
    const status = await call(httpInvoke(record), 'server.status', {})
    expect(status.ok && status.value.children === 0 && status.value.activeJob === null && status.value.clients === 0, 'the server is idle: no worker, no client', status)
    expect(descendants(record.pid).length === 0, 'nothing is running below the server')
    const list = await call(httpInvoke(record), 'queue.list', {})
    expect(list.ok && list.value.items.map(i => i.status).join() === 'saved,saved', 'the queue is still there for the next client', list)
    // a second launch finds that server instead of starting another
    const reopened = join(root, 'reopened')
    const again = spawn(join(app, 'Contents/MacOS/Transcriber'), [], { env: { ...env, TRANSCRIBER_SHELL_TEST: reopened, TRANSCRIBER_TEST_FILE: '', TRANSCRIBER_TEST_FILE_2: '' }, stdio: 'ignore' })
    await Promise.race([new Promise(done => again.once('exit', done)), sleep(60_000).then(() => again.kill('SIGKILL'))])
    const next = await readFile(join(reopened, 'report.json'), 'utf8').then(JSON.parse, () => undefined) as Record<string, any> | undefined
    expect(next?.connection?.pid === record.pid, 'opening the app again uses the server that is already running', next?.connection)
    expect(next?.page?.rows === 2 && next?.page?.empty === false, 'and shows the queue as it was left', next?.page)
    expect(JSON.stringify(next?.notifications) === '[]' && next?.dock?.length === 1 && next.dock[0].state === 'idle' && next.dock[0].badge === '', 'without announcing old results again', { notifications: next?.notifications, dock: next?.dock })
    // the server goes away while the app is open: the app starts it again and reloads the page with the new key
    const survivor = spawn(join(app, 'Contents/MacOS/Transcriber'), [], { env: { ...env, TRANSCRIBER_SHELL_TEST: join(root, 'unused'), TRANSCRIBER_SHELL_TEST_HOLD: '1', TRANSCRIBER_TEST_FILE: '', TRANSCRIBER_TEST_FILE_2: '' }, stdio: 'ignore' })
    try {
      const watching = async () => { const s = await call(httpInvoke((await readServerFile(home))!), 'server.status', {}).catch(() => undefined); return s?.ok ? s.value : undefined }
      let seen = false
      for (let i = 0; i < 150 && !seen; i++) { await sleep(100); seen = ((await watching())?.clients ?? 0) >= 2 }      // the app's own stream, and its page's
      expect(seen, 'the open app holds two connections to the server: its own and its page\'s')
      process.kill(record.pid, 'SIGKILL')
      let revived: Awaited<ReturnType<typeof readServerFile>>
      for (let i = 0; i < 200; i++) { await sleep(100); revived = await readServerFile(home); if (revived && revived.pid !== record.pid && alive(revived.pid) && ((await watching())?.clients ?? 0) >= 2) break; revived = undefined }
      expect(!!revived, 'when the server dies the open app starts it again, and both its stream and its page reconnect with the new key')
      expect(!!revived && revived.token !== record.token, 'the new server has a new key')
    } finally { survivor.kill('SIGTERM'); await new Promise(done => survivor.once('exit', done)) }
    const after = await readServerFile(home)
    expect(!!after && alive(after.pid), 'and quitting the app (SIGTERM) leaves that server running too')
  }
} finally {
  const stopped = await stopServer({ home, force: true })
  expect(stopped.stopped, 'the test stopped the server it caused to start')
  await rm(root, { recursive: true, force: true }).catch(() => {})
}
console.log(failures ? `${failures} FAILED` : 'PASS native shell')
process.exit(failures ? 1 : 0)
