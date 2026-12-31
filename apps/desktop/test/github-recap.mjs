import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { prepareWork } from './github-work.mjs'

async function linkedCollection({ home, app }, suffix = '') {
  const root = join(home, 'Transit')
  const projects = ['planner', 'guide'].map((id) => ({ id, path: id, name: id }))
  for (const { id } of projects) {
    const fix = id === 'planner'
    const folder = join(root, id, 'findings', '008-walk')
    await mkdir(folder, { recursive: true })
    await writeFile(
      join(folder, 'record.md'),
      [
        '# ' + (fix ? 'Allow enough time to walk' : 'Display the transfer window'),
        '## Current summary',
        '- **ID** `' +
          (fix ? '52e0298e-ec54-49bb-b2bc-bff7b019f649' : 'f3be0f65-ee36-469e-8e56-cd56350d5567') +
          '`',
        '- **Assessment** `confirmed` Check a transfer.',
        '- **Delivery** `' +
          (fix ? 'fix' : 'reference') +
          '` `ours` [Transit](https://github.com/demo/transit/pull/81' +
          suffix +
          ')',
        ...(suffix
          ? [
              '- **Delivery** `fix` `ours` [Variant](https://github.com/demo/transit/pull/82)',
              '- **Next action** `after-merge` Retry after merge.',
            ]
          : []),
        '- **Next action** `now` `build=preview-b` Check the boundary.',
        '## 2026-02-14',
        '- **Decision** `selected` `id=old` Assume four minutes.',
        '## 2026-02-16',
        '- **Decision** `selected` `id=transfer` `replaces=old` ' +
          (fix
            ? 'Use seven minutes because the platform changed.'
            : 'Keep an extra minute for boarding.'),
        '  - **Case** `walk` Check a five minute window.',
        '### `patch` `for=transfer` [Tested](https://github.com/demo/transit/commit/' +
          'b'.repeat(40) +
          ')',
        '- **Check** [Output](evidence.md)',
        '  - `passed` `covers=walk` `id=earlier` Caught the early train.',
        '## 2026-02-17',
        '### `patch` `for=transfer`',
        '- **Reuse** `build=preview-b`',
        '  - `covers=walk` `from=earlier`',
        '  - [Comparison](evidence.md#scope)',
      ].join('\n'),
    )
    await writeFile(
      join(folder, 'evidence.md'),
      '# Test\n\nTransfer at 05:10 succeeded.' +
        (fix ? '\n\n## Scope\n\nOnly the label changed.' : ''),
    )
  }
  await writeFile(
    join(root, 'records.json'),
    JSON.stringify({ type: 'records', schemaVersion: 1, id: 'transit', projects }),
  )
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, root)
}

export function registerRecap(fixture) {
  test('opens the same linked PR from a file tab delivery', async (t) => {
    const ctx = await fixture(t)
    const page = await prepareWork(ctx)
    await linkedCollection(ctx, '/files#diff-test')
    await page.getByRole('button', { name: 'Open Existing Collection', exact: true }).click()
    await page.locator('.project-row').filter({ hasText: 'planner' }).click()
    await page.locator('.rows button').first().click()
    const section = page.locator('.record-chapter.implementation')
    await section.locator('summary').waitFor()
    if (!(await section.evaluate((node) => node.open))) await section.locator('summary').click()
    const open = section.getByRole('button', { name: 'Open in Kiroku' }).first()
    await open.waitFor({ timeout: 3500 })
    assert.equal(await open.getAttribute('data-target'), 'https://github.com/demo/transit/pull/81')
    await open.click()
    await page.getByRole('button', { name: 'Read with context' }).click()
    await page
      .locator('.work-reader .recap')
      .getByText(/Several fixes are linked/)
      .waitFor()
    assert.match(await page.locator('.work-reader').innerText(), /#81/)
  })

  test(
    'keeps the selected reply while comparing linked records and historical checks',
    { timeout: 30000 },
    async (t) => {
      const ctx = await fixture(t)
      const page = await prepareWork(ctx)
      const { app } = ctx
      const button = (name) => page.getByRole('button', { name, exact: true })
      await linkedCollection(ctx)
      // The watcher reconciles its initial scan with a fresh set of citation IDs.
      await page.evaluate(() => {
        window.reconciled = new Promise((resolve) => {
          const off = window.kiroku.onCollectionChanged(({ viewId }) => {
            off()
            const unwatch = window.kiroku.onWatchStatus((next) => {
              if (next.viewId !== viewId) {
                unwatch()
                resolve()
              }
            })
          })
        })
      })
      await button('Open Existing Collection').click()
      await page.evaluate(() => window.reconciled)
      await page.locator('.toolbar .work-entry').click()
      await page.locator('.work-row').filter({ hasText: '#81' }).click()
      await page.getByText('Please include a case across midnight.').waitFor()
      await button('Related work from this comment').click()
      await page.getByText('Linked records (2)').click()
      await page
        .locator('.related')
        .getByRole('button', { name: /Allow enough time to walk/ })
        .click()
      const record = page.locator('.work-reader .recap-record')
      await record.getByText(/Use seven minutes because/).waitFor()
      await button('Back one visit').click()
      await page.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
      await button('Forward one visit').click()
      await record.getByText(/Use seven minutes because/).waitFor()
      await button('Original comment').click()
      await button('Related work from this comment').click()
      await page.getByText('Linked records (2)').click()
      await page
        .locator('.related')
        .getByRole('button', { name: /Allow enough time to walk/ })
        .click()
      await record.getByText(/Use seven minutes because/).waitFor()
      const guide = join(ctx.home, 'Transit', 'planner', 'findings', '008-walk', 'record.md')
      const original = await readFile(guide, 'utf8')
      await writeFile(guide, original.replace('/pull/81', '/pull/82'))
      await page.getByText(/This linked record is unavailable/).waitFor()
      await page.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
      await writeFile(guide, original)
      await button('Related work from this comment').click()
      await page.getByText('Linked records (2)').waitFor()
      await button('Read with context').click()
      const recap = page.locator('.work-reader section .recap')
      await recap.getByText(/Use seven minutes because/).waitFor()
      await recap.getByText(/Keep an extra minute/).waitFor()
      assert.equal(await recap.locator('.recap-record').count(), 2)
      assert.doesNotMatch(await recap.innerText(), /Assume four minutes/)
      const requests = await app.evaluate(() => globalThis.lookups.length)
      await button('Full context').click()
      await button('Compare two').click()
      const pair = recap.locator('.recap-pair').first()
      await pair
        .getByText(/Assume four minutes/)
        .first()
        .waitFor()
      assert.match(await pair.innerText(), /preview-b/)
      assert.match(await pair.innerText(), /PR head · No check recorded/)
      assert.match(await pair.innerText(), /Passed · demo\/transit@b{40}/)
      await pair.locator('.recap-choice .recap-source').first().click()
      await page
        .locator('.recap-preview mark')
        .filter({ hasText: /Use seven minutes/ })
        .waitFor()
      await button('Back to conversation').click()
      assert.equal(await app.evaluate(() => globalThis.lookups.length), requests)
      const first = pair.locator('.recap-record').first()
      await first.getByRole('button', { name: 'Timeline', exact: true }).click()
      await first
        .locator('.recap-event')
        .filter({ hasText: /Caught the early train/ })
        .waitFor()
      await first.getByRole('checkbox', { name: 'Selected decisions only' }).check()
      assert.equal(await first.locator('.recap-event').count(), 0)
      await first.getByRole('button', { name: 'Compare options' }).click()
      assert.match(await first.locator('.recap-pair').innerText(), /Assume four minutes/)
      await first.getByRole('button', { name: 'Needs confirmation' }).click()
      assert.match(await first.locator('.recap-verification').innerText(), /five minute window/)
      const second = pair.locator('.recap-record').last()
      const comparison = (card) =>
        card.locator('.recap-verification').getByRole('button', { name: 'Comparison', exact: true })
      await comparison(second).click()
      await page.locator('.recap-preview [role="alert"]').waitFor()
      await button('Back to conversation').click()
      await page.locator('.recap-preview').waitFor({ state: 'detached' })
      await comparison(first).click()
      await page.locator('.recap-preview h2[data-cited]').waitFor()
      await button('Back to conversation').click()
      await first.getByRole('button', { name: 'Needs confirmation' }).click()
      await first.locator('.recap-case-result').filter({ hasText: 'Reused' }).waitFor()
      assert.match(await second.innerText(), /Open the cited comparison/)
      await pair.getByRole('combobox', { name: 'First record' }).selectOption({ index: 1 })
      await first.getByText(/Keep an extra minute/).waitFor()
      const path = join(ctx.home, 'Transit', 'planner', 'findings', '008-walk', 'record.md')
      await writeFile(
        path,
        (await readFile(path, 'utf8')).replace('Allow enough time to walk', 'Leave time to walk'),
      )
      await second
        .getByText(/Leave time to walk/)
        .first()
        .waitFor()
      await first.getByText(/Keep an extra minute/).waitFor()
      await second.getByText(/Open the cited comparison/).waitFor()
      await button('Hide').click()
      await button('Refresh conversation').click()
      await page.waitForFunction(() => !document.querySelector('.work-loading'))
      assert.equal(await recap.locator('.recap-record').count(), 0)
      assert.equal(await button('Read with context').getAttribute('aria-pressed'), 'true')
      await page.keyboard.press('Escape')
      await page.locator('.github-work').waitFor({ state: 'hidden' })
      await page.locator('.gear').click()
      await page
        .getByRole('combobox', { name: 'Records under a GitHub reply' })
        .selectOption('closed')
      await page.keyboard.press('Escape')
      await page.locator('.toolbar .work-entry').click()
      await page.locator('.work-row').filter({ hasText: '#81' }).click()
      await button('Read with context').click()
      await recap.getByRole('button', { name: 'Summary' }).waitFor()
      assert.equal(await recap.locator('.recap-record').count(), 0)
      await app.evaluate(({ BrowserWindow }) => {
        const { ipc } = BrowserWindow.getAllWindows()[0].webContents
        ipc.removeHandler('kiroku:get-record')
        ipc.handle('kiroku:get-record', () => ({
          status: 'error',
          error: { code: 'ACCESS_DENIED' },
        }))
      })
      await button('Related work from this comment').click()
      await page.getByText('Linked records (2)').click()
      await page
        .locator('.related')
        .getByRole('button', { name: /Leave time to walk/ })
        .click()
      await page.getByText(/This linked record is unavailable/).waitFor()
      await page.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
      assert.equal(await button('Forward one visit').count(), 0)
    },
  )
}
