import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { prepareWork } from './github-work.mjs'
import { openAndRecheck } from './launch.mjs'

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
        '  - **Case** `earlier-rule` Check the earlier rule.',
        '### `patch` `for=old` [Original](https://github.com/demo/transit/commit/' +
          'c'.repeat(40) +
          ')',
        '- **Check** [Historical proof](old.md)',
        '  - `passed` `covers=earlier-rule` Former boundaries passed.',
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
    await writeFile(join(folder, 'old.md'), '# Early run\n\nWalked across the original platform.')
    await writeFile(
      join(folder, 'evidence.md'),
      '# Test\n\nTransfer at 05:10 succeeded.' +
        (fix ? '\n\n## Scope\n\nOnly the label changed.' : ''),
    )
  }
  await offerCollection(root, app, projects)
}

async function ambiguousCollection({ home, app }) {
  const root = join(home, 'Transit')
  const entries = {
    planner: [
      '- **Next action** `after-review` Retry the test.',
      '## 2026-02-14',
      '- **Decision** `selected` `id=short` Allow four minutes.',
      '- **Decision** `selected` `id=long` Allow seven minutes.',
      '- **Decision** `selected` `id=notice` `scope=docs` Explain the delay. [Platform observation](reason.md#scope)',
    ],
    guide: [
      '- **Next action** `now` Check the signage.',
      '## 2026-02-14',
      '- **Decision** `paused` `id=pause` `scope=product-delivery` Pause publication.',
      '- **Decision** `resumed` `id=one` `scope=product-delivery` `replaces=pause` Publish today.',
      '- **Decision** `resumed` `id=two` `scope=product-delivery` `replaces=pause` Publish tomorrow.',
    ],
    stations: [
      '- **Archive** `finding` `unresolved` `on=2026-02-20` We canceled this task.',
      '- **Next action** `now` Update the timetable.',
      '- **Next action** `after-merge` Retry after merge.',
    ],
  }
  for (const [id, lines] of Object.entries(entries)) {
    const folder = join(root, id, id === 'stations' ? 'archive' : 'findings', '008-walk')
    await mkdir(folder, { recursive: true })
    await writeFile(
      join(folder, 'record.md'),
      [
        '# Check the transfer window',
        '## Current summary',
        '- **ID** `' + randomUUID() + '`',
        '- **Assessment** `confirmed` Check a transfer.',
        '- **Delivery** `' +
          (id === 'planner' ? 'fix' : 'reference') +
          '` `ours` [Transit](https://github.com/demo/transit/pull/81)',
        ...lines,
      ].join('\n'),
    )
    if (id === 'planner')
      await writeFile(
        join(folder, 'reason.md'),
        '# Observations\n\n## Scope\n\nThe platform was closed for repairs.',
      )
  }
  await offerCollection(
    root,
    app,
    Object.keys(entries).map((id) => ({ id, path: id, name: 'Transit' })),
  )
}

async function offerCollection(root, app, projects) {
  await writeFile(
    join(root, 'records.json'),
    JSON.stringify({ type: 'records', schemaVersion: 1, id: 'transit', projects }),
  )
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, root)
}

async function openComment(page) {
  await openAndRecheck(page.getByRole('button', { name: 'Open Existing Collection', exact: true }))
  await page.locator('.toolbar .work-entry').click()
  await page.locator('.work-row').filter({ hasText: '#81' }).click()
  await page.getByText('Please include a case across midnight.').waitFor()
}
async function openReply(page) {
  await openComment(page)
  await page.getByRole('button', { name: 'Read with context' }).click()
  return page.locator('.work-reader section .recap')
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
    'returns to the original comment when a linked record moves to another PR',
    { timeout: 30000 },
    async (t) => {
      const ctx = await fixture(t)
      const page = await prepareWork(ctx)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await linkedCollection(ctx)
      await openComment(page)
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
    },
  )
  test(
    'keeps the selected reply while comparing linked records and historical checks',
    { timeout: 30000 },
    async (t) => {
      const ctx = await fixture(t)
      const page = await prepareWork(ctx)
      const { app } = ctx
      const button = (name) => page.getByRole('button', { name, exact: true })
      await linkedCollection(ctx)
      const recap = await openReply(page)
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
      await button('Back to context').click()
      await pair.locator('.recap-choice button:focus').waitFor()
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
      await page.locator('.recap-anchor[aria-pressed="true"]:focus').waitFor()
      await first.getByRole('button', { name: 'Needs confirmation' }).click()
      await first.locator('.recap-case-result').filter({ hasText: 'Reused' }).waitFor()
      assert.match(await second.innerText(), /Open the cited comparison/)
      await button('By role').click()
      await recap.locator('.recap-case-result').filter({ hasText: 'Reused' }).waitFor()
      await button('Hide').click()
      await button('Full context').click()
      await button('Compare two').click()
      await first.locator('.recap-case-result').filter({ hasText: 'Reused' }).waitFor()
      await second.getByText(/Open the cited comparison/).waitFor()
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
      const filter = second.getByRole('button', { name: 'Needs confirmation' })
      await filter.click()
      await comparison(second).click()
      await page.locator('.recap-preview h2[data-cited]').waitFor()
      await button('Back to context').click()
      await second.getByText(/No outstanding cases/).waitFor()
      await second
        .locator('button[aria-pressed="true"]:focus')
        .filter({ hasText: 'Needs confirmation' })
        .waitFor()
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

  test('opens the original proof on an earlier build without counting it on the target', async (t) => {
    const ctx = await fixture(t)
    const page = await prepareWork(ctx)
    await linkedCollection(ctx)
    const recap = await openReply(page)
    await recap.getByRole('button', { name: 'Full context' }).click()
    const checks = recap.locator('.recap-record').first().locator('.recap-verification')
    await checks.getByRole('button', { name: 'History' }).click()
    const build = checks.getByRole('combobox', { name: 'Build' })
    await build.selectOption({ label: 'demo/transit@' + 'c'.repeat(40) })
    assert.match(await checks.innerText(), /Needs confirmation · 1 \/ 1/)
    assert.match(await checks.innerText(), /Check the earlier rule/)
    assert.match(await checks.innerText(), /Former boundaries passed/)
    assert.doesNotMatch(await checks.innerText(), /Caught the early train/)
    await checks.getByRole('button', { name: 'Historical proof' }).click()
    await page
      .locator('.recap-preview')
      .getByText(/Walked across the original platform/)
      .waitFor()
    await page.keyboard.press('Escape')
    await checks.locator('button:focus').filter({ hasText: 'Historical proof' }).waitFor()
    await build.selectOption({ label: 'PR head · demo/transit@' + 'a'.repeat(40) })
    assert.match(await checks.innerText(), /No check recorded/)
    assert.doesNotMatch(await checks.innerText(), /Former boundaries passed/)
  })

  test('keeps ambiguous decisions and inactive steps distinct across same-name projects', async (t) => {
    const ctx = await fixture(t)
    const page = await prepareWork(ctx)
    await ambiguousCollection(ctx)
    const recap = await openReply(page)
    const planner = recap.locator('.recap-record').filter({ hasText: 'planner' })
    const guide = recap.locator('.recap-record').filter({ hasText: 'guide' })
    await planner.getByText(/Explain the delay/).waitFor()
    assert.match(await planner.innerText(), /Several decisions compete/)
    await guide.getByText(/Pause publication/).waitFor()
    assert.match(await guide.innerText(), /Several decisions replace/)
    assert.doesNotMatch(await guide.innerText(), /No decision recorded/)
    assert.equal((await planner.innerText()).match(/Platform observation/g)?.length, 1)
    await planner.getByRole('button', { name: 'Platform observation' }).click()
    await page.locator('.recap-preview h2[data-cited]').waitFor()
    assert.match(await page.locator('.recap-preview').innerText(), /closed for repairs/)
    await page.getByRole('button', { name: 'Back to conversation' }).click()
    await recap.getByRole('button', { name: 'Full context' }).click()
    await planner.getByText(/Check the value of Next action/).waitFor()
    assert.doesNotMatch(await planner.innerText(), /Actions\s+Retry the test/)
    assert.match(await guide.innerText(), /Check the signage/)
    const archived = recap.locator('.recap-record').filter({ hasText: 'stations' })
    await archived.getByText(/We canceled this task/).waitFor()
    assert.doesNotMatch(await archived.innerText(), /Update the timetable|Retry after merge/)
    await archived.locator('.recap-roles button').first().click()
    await page.getByRole('button', { name: 'Back to conversation' }).click()
    await page.waitForFunction(() => {
      const reply = document.querySelector('.recap-anchor[aria-pressed="true"]:focus')
      if (!reply) return false
      const { x, y, width, height } = reply.getBoundingClientRect()
      return reply.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })
    await recap.getByRole('button', { name: 'Compare two' }).click()
    const first = recap.getByRole('combobox', { name: 'First record' })
    const second = recap.getByRole('combobox', { name: 'Second record' })
    const options = await first.locator('option').allTextContents()
    assert.match(options[0], /planner/)
    assert.match(options[1], /guide/)
    assert.match(options[2], /stations/)
    const right = await second.inputValue()
    await first.selectOption({ index: 2 })
    await archived.getByText(/We canceled this task/).waitFor()
    assert.equal(await second.inputValue(), right)
    await guide.getByText(/Check the signage/).waitFor()
  })
}
