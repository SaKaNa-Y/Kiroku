import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// Start in the original 002 visit, with Review note open.
export async function checkResumeWork(page, app, root) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const table = page.locator('.progress-page')
  const back = table.getByRole('button', { name: 'Back', exact: true })
  const title = page.locator('article header h1')
  const entries = page.locator('#reading-history button')
  const review = page.locator('.evidence-pane h2[data-cited]').filter({ hasText: 'Review note' })
  const row = (number) => table.locator('tbody tr').filter({ hasText: number })
  const originalCount = await entries.count()
  await button('Progress').click()
  await row('002').locator('.progress-open').click()
  await title.filter({ hasText: 'agenda' }).waitFor()
  assert.equal(await page.locator('.results').count(), 0)
  assert.equal(await entries.count(), originalCount + 1)
  await button('Back · Progress').click()
  await back.click()
  await review.waitFor()
  assert.equal(await entries.count(), originalCount + 1)
  await button('Progress').click()
  await button('Columns').click()
  await page.getByRole('checkbox', { name: 'Delivery' }).check()
  await page.keyboard.press('Escape')
  await button('Time zone label change').click()
  await page
    .locator('article h2[data-marked]')
    .filter({ hasText: 'Time zone label change' })
    .waitFor()
  assert.equal(await page.locator('.results, .list-mismatch').count(), 0)
  await button('Back · Progress').click()
  await row('004').waitFor()
  assert.equal(await row('004').getAttribute('data-selected'), 'true')
  await button('print sample').click()
  await page
    .locator('.evidence-pane h2[data-cited]')
    .filter({ hasText: 'Printed itinerary' })
    .waitFor()
  await button('Back · Progress').click()
  await back.click()
  await review.waitFor()
  await button('Progress').click()
  await row('004').locator('[data-field=record] button').click()
  await title.filter({ hasText: 'printed agenda' }).waitFor()
  await page.getByRole('navigation').getByRole('button', { name: 'Overview', exact: true }).click()
  await button('Records 6').click()
  await review.waitFor()
  await button('Show record titles').click()
  assert.equal(await page.locator('.project-query').inputValue(), 'train')
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(605, 730),
  )
  await button('Results').waitFor()
  await button('Previous result').waitFor()
  assert.equal(await button('Back · Progress').count(), 0)

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1250, 730),
  )
  await button('Progress').click()
  await row('004').locator('[data-field=record] button').click()
  await title.filter({ hasText: 'printed agenda' }).waitFor()
  const file = join(root, 'calendar/improvements/004-print-time-zone/record.md')
  const original = await readFile(file, 'utf8')
  await writeFile(file, original.replace('2497e4a3-', '3497e4a3-'))
  await button('Refresh collection').click()
  await page.locator('.return-list').click()
  await review.waitFor()
  await button('Show record titles').click()
  assert.equal(await page.locator('.project-query').inputValue(), 'train')
}
