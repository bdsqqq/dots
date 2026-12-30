// The page against the real server: every behaviour the native window had, driven the way a person would.
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { test, expect, row, type TestApp } from './support.ts'
import type { Page } from '@playwright/test'

const values = (fields: import('@playwright/test').Locator) => fields.evaluateAll(all => all.map(field => (field as HTMLInputElement).value))
const status = (page: Page, name: string) => row(page, name).getAttribute('data-status')
const serverStatus = async (app: TestApp, name: string) => (await app.items()).find(item => item.name === name)?.status

test('files wait after being added; splitting, naming and transcribing one file uses ITS names and leaves the others alone', async ({ app, page }) => {
  await app.open(page)
  await expect(page.locator('[data-slot="empty"]')).toContainText('Drop Recordings Here')
  await expect(page.locator('[data-action="play"]')).toBeDisabled()
  // the key was taken out of the address at once
  expect(new URL(page.url()).hash).toBe('')

  // choose two recordings by path, from the server's own folder
  await page.locator('[data-action="add-empty"]').click()
  const picker = page.locator('dialog[open]')
  await expect(picker.locator('.entry')).toHaveText([/older/, /alpha\.mkv/, /beta\.mkv/, /gamma\.mkv/, /notes\.txt/])
  await expect(picker.locator('[data-action="add-selected"]')).toBeDisabled()
  await picker.locator('[data-entry="alpha.mkv"] input').check()
  await picker.locator('[data-entry="beta.mkv"] input').check()
  await picker.locator('[data-action="add-selected"]').click()
  await expect(picker).toHaveCount(0)

  // they wait: nothing was split, nothing transcribed
  await expect(page.locator('.row')).toHaveCount(2)
  await expect(row(page, 'alpha.mkv').locator('.detail')).toHaveText('Ready · split tracks to hear them, or press Play')
  await expect(page.locator('[data-slot="summary"]')).toHaveText('2 ready')
  await page.waitForTimeout(600)
  expect((await app.items()).map(item => [item.status, item.next])).toEqual([['staged', 'split'], ['staged', 'split']])
  expect(existsSync(app.transcript('alpha.mkv'))).toBe(false)

  // step 1: split alpha only
  await row(page, 'alpha.mkv').locator('[data-action="split"]').click()
  const review = row(page, 'alpha.mkv').locator('.review')
  await expect(review.locator('.track')).toHaveCount(3)
  await expect(review.locator('.track-title')).toHaveText(['Track 0 · mixed', 'Track 1 · my mic', 'Track 2 · desktop audio'])
  await expect(review.locator('.track-summary').first()).toHaveText(/^0:01 · -?\d+ dB$/)
  // names start from the settings, for the tracks that exist
  expect(await values(review.locator('.name-field'))).toEqual(['', 'ana', 'bruno'])
  await expect(row(page, 'beta.mkv').locator('.review')).toHaveCount(0)

  // step 2: name. An empty name skips that track.
  await review.locator('[aria-label="Name for track 1"]').fill('Watts')
  await review.locator('[aria-label="Name for track 2"]').fill('')
  await expect(review.locator('.hint')).toHaveText('Leave a name empty to skip that track.')
  await expect.poll(async () => (await app.items())[0]!.review!.names).toEqual([{ track: 0, name: '' }, { track: 1, name: 'Watts' }, { track: 2, name: '' }])

  // step 3: transcribe this file. Only this one.
  await review.locator('[data-action="transcribe"]').click()
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'saved')
  await expect(row(page, 'alpha.mkv').locator('.detail')).toHaveText('alpha.md')
  const text = readFileSync(app.transcript('alpha.mkv'), 'utf8')
  expect(text).toContain('**Watts:** stub words')
  expect(text).not.toContain('ana'); expect(text).not.toContain('bruno')
  expect(await status(page, 'beta.mkv')).toBe('staged')
  expect(existsSync(app.transcript('beta.mkv'))).toBe(false)
  await expect(page.locator('[data-slot="summary"]')).toHaveText('1 ready')
})

test('Play sends every waiting file on: reviewed files with their names, the rest with the settings; a reviewed file with no names is held back and named', async ({ app, page }) => {
  await app.reviewed('alpha.mkv')
  await app.reviewed('beta.mkv')
  await app.add(['gamma.mkv'])
  await app.open(page)
  // alpha: named in review. beta: reviewed, every name cleared. gamma: never split.
  await row(page, 'alpha.mkv').locator('[aria-label="Name for track 2"]').fill('Alan')
  for (const track of [1, 2]) await row(page, 'beta.mkv').locator(`[aria-label="Name for track ${track}"]`).fill('')
  await expect(row(page, 'beta.mkv').locator('[data-action="transcribe"]')).toBeDisabled()
  await expect(row(page, 'beta.mkv').locator('.review .hint')).toHaveText('Name at least one track to transcribe this file.')

  // pressed right after typing: Play still sees that text
  await row(page, 'alpha.mkv').locator('[aria-label="Name for track 1"]').fill('Watts')
  await page.keyboard.press('Meta+Enter')

  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'saved')
  await expect(row(page, 'gamma.mkv')).toHaveAttribute('data-status', 'saved')
  // beta was not transcribed as nobody: it is still waiting, and the message says which file
  await expect(row(page, 'beta.mkv')).toHaveAttribute('data-status', 'staged')
  await expect(page.locator('[data-slot="banner"]')).toHaveText('Not started: beta.mkv. Name at least one track in each, or cancel them.')
  expect(existsSync(app.transcript('beta.mkv'))).toBe(false)
  const alpha = readFileSync(app.transcript('alpha.mkv'), 'utf8'), gamma = readFileSync(app.transcript('gamma.mkv'), 'utf8')
  expect(alpha).toContain('**Watts:**'); expect(alpha).toContain('**Alan:**'); expect(alpha).not.toContain('ana')
  expect(gamma).toContain('**ana:**'); expect(gamma).toContain('**bruno:**')            // the settings
  // the message can be dismissed, and the held file still has its (empty) names
  await page.locator('[data-slot="banner"] [aria-label="Dismiss"]').click()
  await expect(page.locator('[data-slot="banner"]')).toHaveCount(0)
  expect(await values(row(page, 'beta.mkv').locator('.name-field'))).toEqual(['', '', ''])
})

test('Play sends along names whose own save failed; if Play is refused too, nothing runs and the text stays', async ({ app, page }) => {
  await app.reviewed('alpha.mkv')
  await app.open(page)
  const refusal = { status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, failure: { kind: 'conflict', code: 'test', message: 'not now' } }) }
  await page.route('**/api/op/queue.setNames', route => route.fulfill(refusal))
  await page.route('**/api/op/queue.play', route => route.fulfill(refusal))
  const name = row(page, 'alpha.mkv').locator('[aria-label="Name for track 1"]')
  await name.fill('Watts')
  await expect(row(page, 'alpha.mkv').locator('[data-slot="names-error"]')).toHaveText('Not saved: not now')

  await page.locator('[data-action="play"]').click()
  await expect(page.locator('[data-slot="banner"]')).toHaveText('not now')
  await expect(name).toHaveValue('Watts')
  expect(await serverStatus(app, 'alpha.mkv')).toBe('staged')

  await page.unroute('**/api/op/queue.play')
  await page.locator('[data-action="play"]').click()
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'saved')
  const text = readFileSync(app.transcript('alpha.mkv'), 'utf8')
  expect(text).toContain('**Watts:**'); expect(text).not.toContain('ana')
})

test('typed names survive a refetch, a refresh on focus and another window; a rejected save keeps the text and says why', async ({ app, page, context }) => {
  const id = await app.reviewed('alpha.mkv')
  await app.open(page)
  const name = (track: number) => row(page, 'alpha.mkv').locator(`[aria-label="Name for track ${track}"]`)

  // the server refuses saves for a while (it answers 409, like a real conflict); the user keeps typing
  let refuse = true
  await page.route('**/api/op/queue.setNames', route => refuse
    ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, failure: { kind: 'conflict', code: 'test', message: 'someone else is editing this file' } }) })
    : route.continue())
  await name(1).fill('Wat')
  await expect(row(page, 'alpha.mkv').locator('[data-slot="names-error"]')).toHaveText('Not saved: someone else is editing this file')
  await expect(name(1)).toHaveValue('Wat')
  expect((await app.items())[0]!.review!.names[1]).toEqual({ track: 1, name: 'ana' })      // the server never took it

  // meanwhile the list refetches (an unrelated file is added), another window renames a DIFFERENT track, and the stream reconnects
  await app.add(['beta.mkv'])
  await expect(page.locator('.row')).toHaveCount(2)
  const other = await context.newPage()
  await app.open(other)
  await row(other, 'alpha.mkv').locator('[aria-label="Name for track 2"]').fill('Alan')
  await expect(name(2)).toHaveValue('Alan')                  // the other window's edit arrives here…
  await expect(name(1)).toHaveValue('Wat')                   // …and this window's unsaved text is not replaced by the server's "ana"
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))                        // a refresh on focus
  await expect(name(1)).toHaveValue('Wat')

  // the save works again: the text as typed is what gets saved, and the error goes
  refuse = false
  await name(1).fill('Watts')
  await expect(row(page, 'alpha.mkv').locator('[data-slot="names-error"]')).toHaveCount(0)
  await expect.poll(async () => (await app.items())[0]!.review!.names).toEqual([{ track: 0, name: '' }, { track: 1, name: 'Watts' }, { track: 2, name: 'Alan' }])
  await expect(row(other, 'alpha.mkv').locator('[aria-label="Name for track 1"]')).toHaveValue('Watts')

  // a refused "Transcribe This File" leaves the file in review with its names
  await page.route('**/api/op/queue.advance', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, failure: { kind: 'conflict', code: 'busy', message: 'This file is still being split.' } }) }))
  await row(page, 'alpha.mkv').locator('[data-action="transcribe"]').click()
  await expect(row(page, 'alpha.mkv').locator('[data-slot="names-error"]')).toHaveText('Not saved: This file is still being split.')
  await expect(name(1)).toHaveValue('Watts')
  expect(await serverStatus(app, 'alpha.mkv')).toBe('staged')
  expect(id).toBeTruthy()
})

test('the queue survives the server: after a restart the page says it is disconnected, and reopening shows the files and names as they were', async ({ app, page }) => {
  await app.reviewed('alpha.mkv')
  await app.add(['beta.mkv'])
  await app.open(page)
  await row(page, 'alpha.mkv').locator('[aria-label="Name for track 1"]').fill('Watts')
  await expect.poll(async () => (await app.items())[0]!.review!.names[1]!.name).toBe('Watts')

  await app.stop('SIGKILL')
  // what was on screen stays while it tries again
  await expect(page.locator('[data-slot="reconnecting"]')).toBeVisible()
  await expect(page.locator('.row')).toHaveCount(2)
  await app.start()
  // a new launch has a new key: this page says so plainly instead of showing stale or empty data
  await page.goto(app.running.url + '/')
  await expect(page.locator('[data-slot="unauthorized"]')).toContainText('This page is not connected')
  await app.open(page)
  await expect(page.locator('.row')).toHaveCount(2)
  await expect(row(page, 'alpha.mkv').locator('[aria-label="Name for track 1"]')).toHaveValue('Watts')
  expect(await values(row(page, 'alpha.mkv').locator('.name-field'))).toEqual(['', 'Watts', 'bruno'])
  await expect(row(page, 'beta.mkv').locator('[data-action="split"]')).toBeVisible()
})

test('cancelling: a waiting file by its button or Delete; Cancel All asks only while a file is running, and stops it', async ({ app, page }) => {
  await app.add(['alpha.mkv', 'beta.mkv', 'gamma.mkv'])
  await app.open(page)
  // nothing running: a waiting file is cancelled at once, by button and by keyboard
  await row(page, 'alpha.mkv').locator('[data-action="cancel"]').click()
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'cancelled')
  await row(page, 'beta.mkv').focus()
  await page.keyboard.press('Delete')
  await expect(row(page, 'beta.mkv')).toHaveAttribute('data-status', 'cancelled')
  // Delete on a finished row removes it from the list
  await row(page, 'beta.mkv').focus()
  await page.keyboard.press('Delete')
  await expect(row(page, 'beta.mkv')).toHaveCount(0)
  // nothing is running, so Cancel All does not ask
  await page.locator('[data-action="cancel-all"]').click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(row(page, 'gamma.mkv')).toHaveAttribute('data-status', 'cancelled')
  await page.locator('[data-action="clear"]').click()
  await expect(page.locator('[data-slot="empty"]')).toBeVisible()

  // now with a file really running (recognition is held open)
  app.hold('whisper')
  await app.add(['alpha.mkv', 'beta.mkv'], 'run')
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'processing')
  await expect(row(page, 'alpha.mkv').locator('.detail')).toHaveText(/Transcribing ana \(1\/2\)/)
  await expect(page.locator('[data-slot="summary"]')).toHaveText('1 running, 1 waiting')
  await expect(row(page, 'alpha.mkv').locator('[data-action="cancel"]')).toHaveCount(0)      // a running file has no per-row cancel
  await row(page, 'alpha.mkv').focus()
  await page.keyboard.press('Delete')                                                          // and Delete leaves it alone
  await page.locator('[data-action="cancel-all"]').click()
  const dialog = page.locator('dialog[open]')
  await expect(dialog).toContainText('The file being transcribed stops and its progress is lost.')
  await dialog.getByRole('button', { name: 'Keep Running' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await serverStatus(app, 'alpha.mkv')).toBe('processing')
  await page.locator('[data-action="cancel-all"]').click()
  await page.locator('[data-action="confirm-cancel-all"]').click()
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'cancelled')
  await expect(row(page, 'beta.mkv')).toHaveAttribute('data-status', 'cancelled')
  await expect(row(page, 'alpha.mkv').locator('.detail')).toHaveText('Cancelled')             // not reported as a failure
  expect(existsSync(app.transcript('alpha.mkv'))).toBe(false)
  await expect.poll(async () => (await app.call<{ children: number }>('server.status')).children).toBe(0)
})

test('a failed file says why and can be retried; a transcript deleted in Finder leaves the list when the window is focused again', async ({ app, page }) => {
  await app.open(page)
  // a file that does not exist fails, and the queue moves on to the next
  await app.call('queue.add', { paths: [app.recording('missing.mkv'), app.recording('alpha.mkv')], mode: 'run' })
  await expect(row(page, 'missing.mkv')).toHaveAttribute('data-status', 'failed')
  await expect(row(page, 'missing.mkv').locator('.detail')).toContainText('Not a regular file')
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'saved')
  await expect(page.locator('[data-slot="summary"]')).toHaveText('Queue finished')
  // retry goes through the same queue and fails the same way; it is never shown as saved
  await row(page, 'missing.mkv').locator('[data-action="retry"]').click()
  await expect(row(page, 'missing.mkv')).toHaveAttribute('data-status', 'failed')
  // the transcript is deleted outside the app
  unlinkSync(app.transcript('alpha.mkv'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(row(page, 'alpha.mkv')).toHaveCount(0)
  await expect(row(page, 'missing.mkv')).toHaveCount(1)                                        // failed rows stay
  await row(page, 'missing.mkv').locator('[data-action="remove"]').click()
  await expect(page.locator('[data-slot="empty"]')).toBeVisible()
})

test('settings apply on their own: Applying…, Applied, and Not applied with the reason; a rejected edit leaves the last good settings in effect', async ({ app, page, context }) => {
  await app.open(page)
  await page.keyboard.press('Meta+,')
  const settings = page.locator('dialog[open]')
  const line = settings.locator('[data-slot="settings-status"]')
  await expect(line).toHaveText('Changes apply automatically.')
  expect(new URL(page.url()).hash).toBe('#settings')

  // a valid edit: no Save button anywhere
  await expect(settings.getByRole('button', { name: /save/i })).toHaveCount(0)
  await settings.locator('[aria-label="Speaker 1 name"]').fill('Watts')
  await expect(line).toHaveText('Applying…')
  await expect(line).toHaveText('Applied')
  expect((await app.config()).speakers[0]).toEqual({ track: 1, name: 'Watts' })

  // an invalid edit (two speakers on one track) is refused by the server; the form keeps it, the settings in effect do not change
  await settings.locator('[aria-label="Audio track for speaker 2"]').fill('1')
  await expect(line).toHaveText('Applying…')
  await expect(line).toHaveText(/Not applied: .*only one speaker/)
  await expect(line).toHaveAttribute('data-kind', 'rejected')
  await expect(settings.locator('[aria-label="Audio track for speaker 2"]')).toHaveValue('1')
  expect((await app.config()).speakers).toEqual([{ track: 1, name: 'Watts' }, { track: 2, name: 'bruno' }])
  // another window saving something else does not wipe the edit being corrected
  await app.call('config.save', { config: { ...(await app.config()), language: 'en' } })
  await expect(settings.locator('[aria-label="Audio track for speaker 2"]')).toHaveValue('1')
  await settings.locator('[aria-label="Audio track for speaker 2"]').fill('0')
  await expect(line).toHaveText('Applied')
  expect((await app.config()).speakers[1]).toEqual({ track: 0, name: 'bruno' })

  // the other sections; an empty language is refused too
  await settings.getByRole('tab', { name: 'Recognition' }).click()
  await settings.locator('[data-field="language"]').fill('')
  await expect(line).toHaveText(/Not applied: /)
  await settings.locator('[data-field="language"]').fill('en')
  await expect(line).toHaveText('Applied')
  await settings.getByRole('tab', { name: 'Setup' }).click()
  await expect(settings.locator('.checks li')).toHaveCount(6)
  await expect(settings.locator('.checks li').filter({ hasText: 'whisper-cli' }).locator('.detail')).toContainText('stubs/bin/whisper-cli')

  // a second window follows saved settings while it is not editing
  const other = await context.newPage()
  await app.open(other, 'settings')
  await expect(other.locator('dialog[open] [aria-label="Speaker 1 name"]')).toHaveValue('Watts')
  await settings.getByRole('tab', { name: 'Recording' }).click()
  await settings.locator('[aria-label="Speaker 1 name"]').fill('Alan')
  await expect(other.locator('dialog[open] [aria-label="Speaker 1 name"]')).toHaveValue('Alan')

  // "transcribe immediately", changed a moment before adding: the add waits for the edit, so the file runs without review
  await settings.locator('select').first().selectOption('immediate')
  await settings.locator('[data-action="close-settings"]').click()
  await expect(settings).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe('')
  await page.keyboard.press('Meta+o')
  await page.locator('dialog[open] [data-entry="alpha.mkv"] input').check()
  await page.locator('dialog[open] [data-action="add-selected"]').click()
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'saved')
  expect(readFileSync(app.transcript('alpha.mkv'), 'utf8')).toContain('**Alan:**')
})

test('listening copies play in the page, one at a time, and stop when the file leaves review', async ({ app, page }) => {
  await app.reviewed('alpha.mkv')
  await app.open(page)
  const review = row(page, 'alpha.mkv').locator('.review')
  const requests: string[] = []
  page.on('request', request => { if (request.url().includes('/api/preview/')) requests.push(request.url()) })
  await review.getByRole('button', { name: 'Play track 1' }).click()
  // the track became the current one: its position slider replaces its summary
  await expect(review.locator('[aria-label="Position in track 1"]')).toBeVisible()
  await expect.poll(() => requests.length).toBeGreaterThan(0)
  const ticket = (await app.items())[0]!.review!.tracks[1]!.ticket!
  expect(requests[0]).toContain('/api/preview/' + ticket)
  // starting another track switches to it: only one is ever current
  await review.getByRole('button', { name: /track 2/ }).click()
  await expect(review.locator('[aria-label="Position in track 2"]')).toBeVisible()
  await expect(review.locator('[aria-label="Position in track 1"]')).toHaveCount(0)
  await expect(review.locator('input.seek')).toHaveCount(1)
  // the file leaves review: nothing keeps playing for it, and its copies are gone from the server
  await row(page, 'alpha.mkv').locator('[data-action="cancel"]').click()
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'cancelled')
  expect(await page.evaluate(() => document.querySelectorAll('audio').length)).toBe(0)       // the player element is never put in the page
  expect((await fetch(`${app.running.url}/api/preview/${ticket}`)).status).toBe(404)
})

test('adding by path: folders, refusals and what a browser cannot do', async ({ app, page }) => {
  await app.open(page)
  await page.locator('[data-action="add"]').click()
  const picker = page.locator('dialog[open]')
  await expect(picker.locator('.path')).toHaveText(app.recordings)
  await expect(picker.getByRole('button', { name: 'Enclosing folder' })).toBeDisabled()     // the allowed folder is the top
  await picker.locator('[data-entry="older"]').click()
  await expect(picker.locator('.picker-list')).toContainText('This folder is empty.')
  await picker.getByRole('button', { name: 'Enclosing folder' }).click()
  await expect(picker.locator('[data-entry="alpha.mkv"]')).toBeVisible()
  // the server refuses the add (here: the folder stopped being allowed in the meantime); the picker stays open with the selection
  await picker.locator('[data-entry="alpha.mkv"] input').check()
  await app.call('config.save', { config: { ...app.world.config, allowedRoots: [app.recording('older')] } })
  await picker.locator('[data-action="add-selected"]').click()
  await expect(picker.locator('[data-slot="picker-error"]')).toContainText('outside the allowed folders')
  await expect(picker.locator('[data-entry="alpha.mkv"] input')).toBeChecked()
  expect(await app.items()).toEqual([])
  await app.call('config.save', { config: app.world.config })
  await picker.locator('[data-action="add-selected"]').click()
  await expect(picker).toHaveCount(0)
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'staged')

  // dropping a file onto the page in a browser: it says why that cannot work, and offers the folder list instead
  const data = await page.evaluateHandle(() => { const transfer = new DataTransfer(); transfer.items.add(new File(['x'], 'dropped.mkv')); return transfer })
  await page.locator('main.app').dispatchEvent('dragover', { dataTransfer: data })
  await expect(page.locator('[data-slot="drop-hint"]')).toBeVisible()
  await page.locator('main.app').dispatchEvent('drop', { dataTransfer: data })
  await expect(page.locator('[data-slot="drop-hint"]')).toHaveCount(0)
  await expect(page.locator('[data-slot="banner"]')).toContainText('does not reveal where a dropped file is stored')
  await expect(page.locator('dialog[open] .picker')).toBeVisible()
  expect((await app.items()).length).toBe(1)                                                 // nothing was added by the drop
})

test('the page is usable without a mouse and names everything for assistive technology', async ({ app, page }) => {
  await app.reviewed('alpha.mkv')
  await app.add(['beta.mkv'])
  await app.open(page)
  // every control has an accessible name; nothing is a bare icon
  const unnamed = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, input, select, textarea, [role="img"]')]
    .filter(el => el.offsetParent !== null && !(el.getAttribute('aria-label') || el.textContent?.trim() || (el as HTMLInputElement).labels?.length)).map(el => el.outerHTML.slice(0, 80)))
  expect(unnamed).toEqual([])
  await expect(page.getByRole('toolbar', { name: 'Queue' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Recordings' }).getByRole('listitem').filter({ has: page.locator('.row-name') })).toHaveCount(2)
  await expect(page.getByRole('textbox', { name: 'Name for track 1' })).toHaveValue('ana')
  await expect(page.getByRole('button', { name: 'Split tracks of beta.mkv' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Waiting for you' }).first()).toBeVisible()
  // keyboard: reach a name field, type, and send the file, without touching the pointer
  await page.getByRole('textbox', { name: 'Name for track 1' }).focus()
  await page.keyboard.press('Meta+a'); await page.keyboard.type('Watts')
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Transcribe This File' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Transcribe This File' })).toHaveCSS('outline-style', 'solid')   // focus is visible
  await page.keyboard.press('Enter')
  await expect(row(page, 'alpha.mkv')).toHaveAttribute('data-status', 'saved')
  expect(readFileSync(app.transcript('alpha.mkv'), 'utf8')).toContain('**Watts:**')
  // a modal traps the keyboard and gives it back: Escape closes Settings and focus returns to the page
  await page.keyboard.press('Meta+,')
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Recording' })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // reduced motion: the spinner does not spin
  await page.emulateMedia({ reducedMotion: 'reduce' })
  app.hold('whisper'); await app.add(['gamma.mkv'], 'run')
  await expect(row(page, 'gamma.mkv').locator('.spinner')).toHaveCSS('animation-name', 'none')
})
