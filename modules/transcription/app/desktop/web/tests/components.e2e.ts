// Components given their data: no provider, no server state, no request. The same views the app uses.
import { test, expect, watchApi } from './support.ts'

const calls = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { calls?: unknown[] }).calls ?? [])

test.beforeEach(async ({ app, page }) => {
  // No key in the address: this page could not call the API even if it tried, and it must not try.
  await page.setViewportSize({ width: 900, height: 900 })
  await page.goto(app.running.url + '/fixtures.html')
  await expect(page.locator('[data-fixture="queue"] .row')).toHaveCount(7)
})

test('supplied data renders with no request at all, including an empty list and a cold start', async ({ app, page }) => {
  const api = watchApi(page)
  await page.reload()
  await expect(page.locator('[data-fixture="queue"] .row')).toHaveCount(7)
  // an empty list is data: the empty state, not a loading state and not a fetch
  await expect(page.locator('[data-fixture="queue-empty"] [data-slot="empty"]')).toContainText('Drop Recordings Here')
  await expect(page.locator('[data-fixture="queue-empty"] [aria-busy="true"]')).toHaveCount(0)
  // every status is presented, by the same row the app uses
  await expect(page.locator('[data-fixture="queue"] .row')).toHaveCount(7)
  for (const status of ['staged', 'queued', 'processing', 'saved', 'failed', 'cancelled']) await expect(page.locator(`[data-fixture="queue"] .row[data-status="${status}"]`).first()).toBeVisible()
  await expect(page.locator('[data-fixture="queue"] .row[data-status="processing"] .detail')).toHaveText('Transcribing ana (1/2)')
  await expect(page.locator('[data-fixture="queue"] .row[data-status="failed"] .detail')).toContainText('No audio track 2')
  await expect(page.locator('[data-fixture="panel"] .track')).toHaveCount(3)
  await expect(page.locator('[data-fixture="panel"] .track-summary').nth(2)).toHaveText('0:06 · silent')
  await expect(page.locator('[data-fixture="toolbar"] [data-slot="summary"]')).toHaveText('2 ready, 1 running, 1 waiting')
  await expect(page.locator('[data-fixture="settings"] [data-slot="settings-status"]')).toHaveText('Changes apply automatically.')
  await expect(page.locator('[data-fixture="picker"] .entry')).toHaveCount(3)
  // interacting still asks nobody but the caller
  await page.locator('[data-fixture="row"] [aria-label="Name for track 1"]').fill('Watts')
  await page.locator('[data-fixture="queue"] .row[data-status="queued"] [data-action="cancel"]').click()
  await page.waitForTimeout(300)
  expect(api).toEqual([])
  expect(await calls(page)).toEqual([['setNames', 'reviewed', [{ track: 1, name: 'Watts' }]], ['cancel', 'queued']])
  expect(await app.items()).toEqual([])                       // the real server heard nothing
})

test('a resolved failure from the caller is a failure: what was typed stays, the reason is shown, and nothing reports success', async ({ page }) => {
  const section = page.locator('[data-fixture="row"]')
  const name = section.locator('[aria-label="Name for track 1"]')
  await expect(name).toHaveValue('ana')                      // names start from what was supplied
  await page.locator('[data-control="fail"]').check()
  await name.fill('Watts')
  await expect(section.locator('[data-slot="names-error"]')).toHaveText('Not saved: the caller refused this name')
  await expect(name).toHaveValue('Watts')                     // the draft is kept for another try
  // a refused "transcribe" keeps the file in review, with its names
  await section.locator('[data-action="transcribe"]').click()
  await expect(section.locator('[data-slot="names-error"]')).toHaveText('Not saved: the caller refused to transcribe')
  await expect(section.locator('.review')).toBeVisible()
  await expect(name).toHaveValue('Watts')
  // the caller accepts again: the same text is saved and the error goes
  await page.locator('[data-control="fail"]').uncheck()
  await name.fill('Watts!')
  await expect(section.locator('[data-slot="names-error"]')).toHaveCount(0)
  await expect(name).toHaveValue('Watts!')
  // an empty name is a value (skip this track), and with no names at all the file cannot be sent
  await section.locator('[aria-label="Name for track 2"]').fill('')
  await name.fill('')
  await expect(section.locator('[data-action="transcribe"]')).toBeDisabled()
  await expect(section.locator('.review .hint')).toHaveText('Name at least one track to transcribe this file.')

  // settings: the same rule
  const settings = page.locator('[data-fixture="settings"]')
  await page.locator('[data-control="fail"]').check()
  await settings.locator('[aria-label="Speaker 1 name"]').fill('Alan')
  await expect(settings.locator('[data-slot="settings-status"]')).toHaveText('Applying…')
  await expect(settings.locator('[data-slot="settings-status"]')).toHaveText('Not applied: the caller refused these settings')
  await expect(settings.locator('[aria-label="Speaker 1 name"]')).toHaveValue('Alan')
  await expect(settings.locator('[data-slot="saves"]')).toHaveText('0')
  await page.locator('[data-control="fail"]').uncheck()
  await settings.locator('[aria-label="Speaker 1 name"]').fill('Alan W')
  await expect(settings.locator('[data-slot="settings-status"]')).toHaveText('Applied')
  await expect(settings.locator('[data-slot="saves"]')).toHaveText('1')

  // choosing files: a refused add keeps the selection and does not report "added"
  const picker = page.locator('[data-fixture="picker"]')
  await page.locator('[data-control="fail"]').check()
  await picker.locator('[data-entry="session.mkv"] input').check()
  await picker.locator('[data-action="add-selected"]').click()
  await expect(picker.locator('[data-slot="picker-error"]')).toHaveText('Not added: the caller refused these files')
  await expect(picker.locator('[data-entry="session.mkv"] input')).toBeChecked()
  await expect(picker.locator('[data-slot="added"]')).toHaveText('false')
  await page.locator('[data-control="fail"]').uncheck()
  await picker.locator('[data-action="add-selected"]').click()
  await expect(picker.locator('[data-slot="added"]')).toHaveText('true')
  expect((await calls(page)).filter(call => (call as unknown[])[0] === 'pick')).toEqual([['pick', ['/recordings/session.mkv']], ['pick', ['/recordings/session.mkv']]])
})

test('Cancel All asks first only when a file is running; a component adapts to its box, not to the window', async ({ page }) => {
  // nothing running: no question
  await page.locator('[data-fixture="toolbar-idle"] [data-action="cancel-all"]').click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expect(await calls(page)).toEqual([['cancelAll-idle']])
  // a file is running: ask, and do nothing unless confirmed
  await page.locator('[data-fixture="toolbar"] [data-action="cancel-all"]').click()
  const dialog = page.locator('dialog[open]')
  await expect(dialog).toContainText('Stop the current file and cancel everything?')
  await expect(dialog.getByRole('button', { name: 'Keep Running' })).toBeFocused()        // the safe choice has the focus
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await calls(page)).toEqual([['cancelAll-idle']])
  await page.locator('[data-fixture="toolbar"] [data-action="cancel-all"]').click()
  await page.locator('[data-action="confirm-cancel-all"]').click()
  expect(await calls(page)).toEqual([['cancelAll-idle'], ['cancelAll']])

  // the window is 900 px wide; the same toolbar in a 300 px box has already folded its secondary buttons into "More"
  const narrow = page.locator('[data-fixture="narrow"]')
  await expect(page.locator('[data-fixture="toolbar"] [data-action="settings"]')).toBeVisible()
  await expect(page.locator('[data-fixture="toolbar"] [data-action="more"]')).toBeHidden()
  await expect(narrow.locator('[data-action="more"]')).toBeVisible()
  await expect(narrow.locator('[data-action="settings"]')).toBeHidden()
  await expect(narrow.locator('[data-action="add"]')).toBeVisible()
  await expect(narrow.locator('[data-action="play"]')).toBeVisible()
  await narrow.locator('[data-action="more"]').click()
  await expect(narrow.getByRole('menuitem')).toHaveText(['Clear Finished', 'Cancel All', 'Settings'])
  // nothing in the narrow box is wider than the box
  const overflow = await narrow.evaluate(box => [...box.querySelectorAll<HTMLElement>('*')].filter(el => el.getBoundingClientRect().right > box.getBoundingClientRect().right + 0.5 && !el.closest('.menu')).map(el => el.className))
  expect(overflow).toEqual([])
})
