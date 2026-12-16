// Not a check: writes pictures of the page for a person to look at. Runs only when TRANSCRIBER_SHOTS=<directory> is set.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, row } from './support.ts'

const out = process.env.TRANSCRIBER_SHOTS
test.skip(!out, 'set TRANSCRIBER_SHOTS=<directory> to write screenshots')

for (const scheme of ['light', 'dark'] as const) {
  test(`screenshots (${scheme})`, async ({ app, page }) => {
    mkdirSync(out!, { recursive: true })
    await page.emulateMedia({ colorScheme: scheme })
    const shot = (name: string) => page.screenshot({ path: join(out!, `${scheme}-${name}.png`) })
    await app.open(page)
    await shot('1-empty')
    await app.call('queue.add', { paths: [app.recording('2026-11-30 missing session.mkv')], mode: 'run' })
    await app.reviewed('alpha.mkv')
    await app.add(['beta.mkv'])
    await app.call('queue.add', { paths: [app.recording('gamma.mkv')], mode: 'run' })
    await expect(row(page, 'gamma.mkv')).toHaveAttribute('data-status', 'saved')
    await expect(row(page, 'alpha.mkv').locator('.track')).toHaveCount(3)
    await page.setViewportSize({ width: 700, height: 560 })
    await shot('2-queue-700')
    await page.setViewportSize({ width: 320, height: 560 })
    await shot('3-queue-320')
    await page.locator('[data-action="more"]').click()
    await shot('4-more-menu-320')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1000, height: 560 })
    await shot('5-queue-1000')
    await page.setViewportSize({ width: 700, height: 560 })
    await page.keyboard.press('Meta+,')
    await expect(page.locator('dialog[open] .settings')).toBeVisible()
    await shot('6-settings')
    await page.locator('dialog[open]').getByRole('tab', { name: 'Setup' }).click()
    await expect(page.locator('dialog[open] .checks li')).toHaveCount(6)
    await shot('7-settings-setup')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+o')
    await expect(page.locator('dialog[open] .entry').first()).toBeVisible()
    await shot('8-add')
  })
}
