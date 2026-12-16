// Layout is a property of pixels, so pixels are what is checked: every state of the window, at every size from the
// smallest the app allows up to a wide one, including short windows. Nothing here names a breakpoint; the rules are
// what a person would notice: nothing cut off sideways, nothing on top of something else, the main buttons always there.
import { test, expect, row } from './support.ts'
import type { Page } from '@playwright/test'

const widths = [300, 320, 360, 400, 430, 480, 560, 640, 700, 820, 1000, 1200]
const heights = [200, 260, 340, 480, 800]

type Problem = { kind: string; detail: string }
/** Measures the page as drawn. Runs in the browser. */
async function audit(page: Page): Promise<Problem[]> {
  return page.evaluate(() => {
    const problems: { kind: string; detail: string }[] = []
    const width = document.documentElement.clientWidth, height = document.documentElement.clientHeight
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }
    const name = (el: Element) => el.getAttribute('data-action') ?? el.getAttribute('aria-label') ?? el.className.toString().split(' ')[0] ?? el.tagName
    // 1. the page itself never scrolls sideways, and nothing visible reaches past the window's side edges
    if (document.documentElement.scrollWidth > width) problems.push({ kind: 'page-overflow', detail: `page is ${document.documentElement.scrollWidth}px wide in a ${width}px window` })
    for (const el of document.querySelectorAll('button, input, select, textarea, .row-name, .detail, .summary, .hint, .track-title, h2, .banner, .dialog, .menu')) {
      if (!shown(el)) continue
      const r = el.getBoundingClientRect()
      if (r.left < -0.5 || r.right > width + 0.5) problems.push({ kind: 'cut-off', detail: `${name(el)} spans ${Math.round(r.left)}..${Math.round(r.right)} of ${width}` })
    }
    // 2. an open dialog fits in the window in both directions (it scrolls inside when the window is short)
    for (const dialog of document.querySelectorAll('dialog[open]')) {
      const r = dialog.getBoundingClientRect()
      if (r.top < -0.5 || r.bottom > height + 0.5) problems.push({ kind: 'dialog-too-tall', detail: `${Math.round(r.top)}..${Math.round(r.bottom)} of ${height}` })
    }
    const modal = document.querySelector('dialog[open]')
    // 3. toolbar: Add and Play are always visible and inside the window; no two controls overlap; they share one line
    const toolbar = document.querySelector('.toolbar')
    if (toolbar) {
      const controls = [...toolbar.querySelectorAll(':scope > button, .cluster > button, .more > button')].filter(shown)
      for (const action of ['add', 'play']) {
        const el = controls.find(c => c.getAttribute('data-action') === action)
        if (!el) { problems.push({ kind: 'missing', detail: action + ' is not visible' }); continue }
        const r = el.getBoundingClientRect()
        if (r.top < 0 || r.bottom > height || r.left < 0 || r.right > width) problems.push({ kind: 'missing', detail: action + ' is outside the window' })
      }
      const boxes = controls.map(c => ({ name: name(c), r: c.getBoundingClientRect() }))
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!.r, b = boxes[j]!.r
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) problems.push({ kind: 'overlap', detail: `${boxes[i]!.name} and ${boxes[j]!.name}` })
      }
      if (new Set(boxes.map(b => Math.round(b.r.top + b.r.height / 2))).size > 1) problems.push({ kind: 'toolbar-wrapped', detail: boxes.map(b => `${b.name}@${Math.round(b.r.top)}`).join(' ') })
      // every secondary action is reachable one way or the other: as a button, or behind a visible "More"
      const more = controls.some(c => c.getAttribute('data-action') === 'more')
      for (const action of ['clear', 'cancel-all', 'settings']) if (!more && !controls.some(c => c.getAttribute('data-action') === action)) problems.push({ kind: 'unreachable', detail: action })
      // the anchors: Add starts at the left edge, the cluster ends at the right edge, at every width
      const add = boxes.find(b => b.name === 'add'), play = boxes.find(b => b.name === 'play')
      if (add && Math.abs(add.r.left - 12) > 1) problems.push({ kind: 'anchor', detail: `Add starts at ${add.r.left}` })
      if (play && Math.abs(width - play.r.right - 12) > 1) problems.push({ kind: 'anchor', detail: `Play ends ${width - play.r.right}px from the right edge` })
    }
    // 4. rows: within a row, the name, the status icon and the buttons never overlap, and the name keeps some room
    if (!modal) for (const main of document.querySelectorAll('.row-main')) {
      const parts = [...main.querySelectorAll('.status, .row-name, .row-actions > *')].filter(shown).map(el => ({ name: name(el), r: el.getBoundingClientRect() }))
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
        const a = parts[i]!.r, b = parts[j]!.r
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) problems.push({ kind: 'row-overlap', detail: `${parts[i]!.name} and ${parts[j]!.name}` })
      }
      const label = main.querySelector('.row-name')?.getBoundingClientRect()
      if (label && label.width < 60) problems.push({ kind: 'name-squeezed', detail: `${Math.round(label.width)}px` })
    }
    // 5. name fields stay usable
    for (const field of document.querySelectorAll('.name-field')) if (shown(field) && field.getBoundingClientRect().width < 80) problems.push({ kind: 'field-squeezed', detail: `${Math.round(field.getBoundingClientRect().width)}px` })
    // 6. the list is not blank: when there are rows and no dialog over them, part of the list is on screen (it scrolls for the rest)
    const content = document.querySelector('.content')
    if (content && !modal) {
      const r = content.getBoundingClientRect()
      if (r.height < 40) problems.push({ kind: 'no-room-for-list', detail: `${Math.round(r.height)}px` })
      if (content.scrollWidth > content.clientWidth + 0.5) problems.push({ kind: 'list-scrolls-sideways', detail: `${content.scrollWidth} in ${content.clientWidth}` })
    }
    return problems
  })
}

async function sweep(page: Page, state: string) {
  const found: string[] = []
  let checked = 0
  for (const height of heights) for (const width of widths) {
    await page.setViewportSize({ width, height })
    for (const problem of await audit(page)) found.push(`${state} @ ${width}x${height}: ${problem.kind}: ${problem.detail}`)
    checked++
  }
  // widening the window never takes anything away: what is a button at one width is a button at every wider one
  await page.setViewportSize({ width: 300, height: 480 })
  let before = -1
  for (let width = 300; width <= 1200; width += 20) {
    await page.setViewportSize({ width, height: 480 })
    const visible = await page.locator('.toolbar .inline-secondary:visible, .toolbar .label:visible').count()
    if (visible < before) found.push(`${state}: widening to ${width}px hid something (${before} → ${visible})`)
    before = visible
    checked++
  }
  return { found, checked }
}

test('nothing is cut off, overlapped or lost at any window size, in every state of the window, including narrow and short ones', async ({ app, page }) => {
  test.setTimeout(240_000)
  const results: { found: string[]; checked: number }[] = []
  const state = async (name: string) => { results.push(await sweep(page, name)); await page.setViewportSize({ width: 700, height: 480 }) }

  await app.open(page)
  await state('empty')

  // a long name, rows in every state, a review open, an error banner, a running file
  await app.call('queue.add', { paths: [app.recording('missing recording with a very long name that has to give way before the buttons do - 2026-11-30 session.mkv')], mode: 'run' })
  await app.reviewed('alpha.mkv')
  await app.add(['beta.mkv'])
  await expect(row(page, 'alpha.mkv').locator('.track')).toHaveCount(3)
  await state('review open')

  await row(page, 'alpha.mkv').getByRole('button', { name: 'Play track 1' }).click()
  await expect(row(page, 'alpha.mkv').locator('input.seek')).toBeVisible()
  await page.evaluate(() => (window as unknown as { transcriber: { report(message: string): void } }).transcriber.report('Not started: a file with a long name that goes on for a while and then some more.mkv. Name at least one track in each, or cancel them.'))
  await state('playing a track, with a message')

  app.hold('whisper')
  await app.add(['gamma.mkv'], 'run')
  await expect(row(page, 'gamma.mkv')).toHaveAttribute('data-status', 'processing')
  await state('a file running')

  await page.locator('[data-action="cancel-all"]').click({ trial: false }).catch(async () => { await page.locator('[data-action="more"]').click(); await page.locator('[data-menu-action="cancel-all"]').click() })
  await expect(page.locator('dialog[open]')).toBeVisible()
  await state('confirming Cancel All')
  await page.keyboard.press('Escape')

  await page.evaluate(() => { location.hash = '#settings' })
  await expect(page.locator('dialog[open] .settings')).toBeVisible()
  for (const tab of ['Recording', 'Recognition', 'Folders', 'Setup']) {
    await page.locator('dialog[open]').getByRole('tab', { name: tab }).click()
    await state('settings: ' + tab)
  }
  await page.locator('[data-action="close-settings"]').click()

  await page.keyboard.press('Meta+o')
  await expect(page.locator('dialog[open] .entry').first()).toBeVisible()
  await state('choosing recordings')
  await page.keyboard.press('Escape')

  // the "More" menu, where it exists
  await page.setViewportSize({ width: 320, height: 300 })
  await page.locator('[data-action="more"]').click()
  await expect(page.getByRole('menuitem')).toHaveCount(3)
  for (const width of [300, 320, 360, 420]) for (const height of [200, 300]) {
    await page.setViewportSize({ width, height })
    const menu = await page.locator('.menu').boundingBox()
    if (menu && (menu.x < 0 || menu.x + menu.width > width)) results.push({ found: [`more menu @ ${width}x${height}: cut off sideways`], checked: 1 })
  }

  const found = results.flatMap(result => result.found)
  const checked = results.reduce((sum, result) => sum + result.checked, 0)
  console.log(`layout: checked ${checked} window sizes across ${results.length} states; ${found.length} problems`)
  expect([...new Set(found.map(line => line.replace(/\d+x\d+/, '#').replace(/-?\d+(\.\d+)?/g, '#')))].slice(0, 12), found.slice(0, 12).join('\n')).toEqual([])
  expect(checked).toBeGreaterThan(900)
})

test('the layout check is able to fail: a toolbar that cannot shrink is caught', async ({ app, page }) => {
  await app.add(['alpha.mkv'])
  await app.open(page)
  await page.setViewportSize({ width: 320, height: 300 })
  expect(await audit(page)).toEqual([])
  // undo the adaptation: force every label and button to stay, as a toolbar with fixed contents would
  await page.addStyleTag({ content: '.toolbar { flex-wrap: nowrap !important } .toolbar .inline-secondary, .toolbar .label { display: inline-flex !important } .toolbar .inline-secondary { width: auto !important; padding: 0 12px !important }' })
  const kinds = new Set((await audit(page)).map(problem => problem.kind))
  expect([...kinds].sort()).toEqual(expect.arrayContaining(['cut-off', 'page-overflow']))
  // and a row whose name is not allowed to give way is caught too
  await page.addStyleTag({ content: '.toolbar { display: none !important } .row-text { min-width: max-content !important; flex: none !important } .row-name { overflow: visible !important }' })
  await app.call('queue.add', { paths: [app.recording('a recording with a very long name that would push everything off the right edge of a narrow window.mkv')] })
  await expect(page.locator('.row')).toHaveCount(2)
  expect((await audit(page)).map(problem => problem.kind)).toEqual(expect.arrayContaining(['cut-off']))
})
