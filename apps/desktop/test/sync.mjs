import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { openAndRecheck } from './launch.mjs'

const target = 'https://github.com/example/calendar/pull/1'

async function repository(root, verified) {
  await mkdir(root)
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Calendar')
  git('config', 'user.email', 'calendar@example.test')
  await writeFile(
    join(root, 'records.json'),
    JSON.stringify({
      type: 'records',
      schemaVersion: 1,
      id: 'sample',
      projects: [{ id: 'app', path: 'calendar' }],
    }),
  )
  for (const [i, role] of ['fix', 'reference', 'reproduction'].entries()) {
    const path = join(root, 'calendar', 'findings', '00' + (i + 1) + '-cost')
    await mkdir(path, { recursive: true })
    await writeFile(
      join(path, 'record.md'),
      [
        '# Calendar cost ' + (i + 1),
        '## Current summary',
        '- **ID** `' + crypto.randomUUID() + '`',
        '- **Assessment** `confirmed` Cost.',
        ...(i === 1 ? ['- **Next action** `after-merge` Check [the date](' + target + ').'] : []),
        '- **Delivery** `' + role + '` `external` [Change](' + target + ').',
        ...(verified && !i
          ? [
              '## 2026-04-08',
              '- **Decision** `selected` `id=display` Show the date.',
              '  - **Case** `day` Show the day.',
              '### `integrated` `for=display` [commit](https://github.com/example/calendar/commit/' +
                'a'.repeat(40) +
                ')',
              '- **Check** Show all dates.',
              '  - `passed` `covers=day`',
            ]
          : []),
      ].join('\n'),
    )
  }
  await writeFile(
    join(root, 'calendar/github-status.json'),
    JSON.stringify({
      schemaVersion: 1,
      targets: { [target]: { state: 'open', isDraft: false, observedAt: '2026-04-06T09:08:07Z' } },
    }),
  )
  if (verified === 'reuse') {
    const example = await readFile(
      new URL('../../../examples/records/archive-reuse.md', import.meta.url),
      'utf8',
    )
    await writeFile(
      join(root, 'calendar/findings/001-cost/record.md'),
      example.split('````markdown\n')[1].split('````')[0],
    )
  }
  git('add', '.')
  git('commit', '-qm', 'initial')
  await writeFile(join(root, 'note'), 'staged')
  git('add', 'note')
  await writeFile(join(root, 'note'), 'editing')
  return git
}

export function registerSync(fixture) {
  for (const verified of [false, true, 'reuse'])
    test(
      verified === 'reuse'
        ? 'archive reuse and open a later correction from the Records Inbox'
        : verified
          ? 'archive a verified fix separately through bilingual Sync'
          : 'preview, cancel and save one shared merge from the bilingual Sync menu',
      { timeout: 45000 },
      async (t) => {
        const { app, token, home, restart } = await fixture(t)
        const path = join(home, 'records')
        const git = await repository(path, verified)
        const initial = git('status', '--porcelain')
        const page = await app.firstWindow()
        page.setDefaultTimeout(8000)
        await app.evaluate(
          ({ BrowserWindow, dialog }, { path, target, reuse }) => {
            // Hidden windows lack native focus. Keep the IPC user activation check.
            BrowserWindow.getAllWindows()[0].webContents.isFocused = () => true
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
            const identity = globalThis.fetch
            globalThis.lookups = []
            globalThis.merge = (reuse ? 'b' : 'a').repeat(40)
            globalThis.fetch = async (url, init) => {
              if (String(url) !== 'https://api.github.com/graphql') return identity(url, init)
              const { variables } = JSON.parse(init.body)
              globalThis.lookups.push(variables)
              if (variables.tested) {
                const { tested, corrected } = variables
                if (corrected.startsWith('c') && !globalThis.retry)
                  return Response.json({ data: null })
                return Response.json({
                  data: {
                    viewer: { databaseId: 42 },
                    repository: {
                      nameWithOwner: 'example/calendar',
                      visibility: 'PUBLIC',
                      tested: { oid: tested, tree: { oid: 'd'.repeat(40) } },
                      corrected: {
                        oid: corrected,
                        tree: { oid: corrected.startsWith('b') ? 'd'.repeat(40) : 'e'.repeat(40) },
                      },
                    },
                  },
                })
              }
              const date = '2026-04-07T09:08:07Z'
              return Response.json({
                data: {
                  t0: {
                    visibility: 'PUBLIC',
                    target: {
                      __typename: 'PullRequest',
                      number: 1,
                      url: target,
                      title: 'Calendar cost',
                      state: 'MERGED',
                      isDraft: false,
                      updatedAt: date,
                      closedAt: date,
                      mergedAt: date,
                      mergeCommit: { oid: globalThis.merge },
                    },
                  },
                },
              })
            }
          },
          { path, target, reuse: verified === 'reuse' },
        )
        const language = async (value) => {
          await page.evaluate(
            (language) => window.kiroku.preferences({ kind: 'set', language }),
            value,
          )
          await page.waitForFunction(
            (language) => document.documentElement.lang === language,
            value,
          )
        }
        const lookups = () => app.evaluate(() => globalThis.lookups)
        const button = (name) => page.getByRole('button', { name, exact: true })
        const sync = page.locator('.sync-controls > button').first()
        const ready = page.locator('.sync-progress b')
        await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
        await language('en')
        await page.locator('.gear').click()
        await page.locator('.gh-connect').click()
        await page.locator('.gh-pat').click()
        await page.locator('.token-form input[type=password]').fill(token)
        await page.locator('.token-form input[type=checkbox]').uncheck()
        await page.locator('.token-verify').click()
        await page.locator('.gh-confirm').click()
        await page.locator('.gh-signout').waitFor()
        await page.keyboard.press('Escape')
        await openAndRecheck(button('Open Existing Collection'))
        await button('Sync activity').click()
        assert.deepEqual(
          await page.evaluate(() =>
            window.kiroku.sync({ action: 'start', viewId: crypto.randomUUID(), path: 'forbidden' }),
          ),
          { status: 'error', error: { code: 'INVALID_REQUEST' } },
        )
        const grants = page.locator('.sync-access input[type=checkbox]')
        await grants.first().waitFor()
        assert.deepEqual(await grants.evaluateAll((items) => items.map((item) => item.checked)), [
          false,
          false,
          false,
          false,
          false,
        ])
        await page.keyboard.press('Escape')
        await button('Sync').click()
        await grants.first().waitFor()
        await grants.first().check()
        await page.keyboard.press('Meta+r')
        await page.locator('.refresh-controls [data-success=true]').waitFor()
        await grants.first().waitFor()
        assert.equal(await grants.first().isChecked(), true)
        assert.deepEqual(await lookups(), [])
        // A settings form cannot grant access when another window has focus.
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].webContents.isFocused = () => false
        })
        await button('Save settings').click()
        await page
          .getByText('Cannot load sync activity. Check access to this collection.')
          .waitFor()
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].webContents.isFocused = () => true
        })
        // Mocking isFocused does not dispatch the focus event that restores the view.
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await grants.first().waitFor()
        assert.equal(await grants.first().isChecked(), false)
        for (const grant of await grants.all()) await grant.check()
        await button('Save settings').click()
        await page.locator('.sync-options:not([open])').waitFor()
        assert.deepEqual(await lookups(), [])
        assert.equal(git('status', '--porcelain'), initial)
        await page.keyboard.press('Escape')
        await page.evaluate(() => {
          window.syncNotices = []
          window.endSyncNotices = window.kiroku.onSyncChanged((notice) =>
            window.syncNotices.push(notice),
          )
        })
        await button('Sync').click()
        await button('Save all changes').waitFor()
        await page.locator('.sync-file').first().waitFor()
        assert.equal(await page.locator('.sync-file').count(), 3)
        const notices = await page.evaluate(() => {
          window.endSyncNotices()
          return window.syncNotices
        })
        assert.ok(notices.length)
        for (const notice of notices) assert.deepEqual(Object.keys(notice), ['viewId'])
        const status = (previewId) =>
          page.evaluate(
            ({ viewId, previewId }) => window.kiroku.sync({ action: 'status', viewId, previewId }),
            { viewId: notices.at(-1).viewId, previewId },
          )
        const summary = await status()
        assert.equal(summary.status, 'ok')
        assert.deepEqual(summary.data.preview.changes, [])
        assert.deepEqual(await lookups(), [{ owner0: 'example', name0: 'calendar', number0: 1 }])
        await sync.click()
        await button('Cancel').click()
        await ready.getByText('Ready', { exact: true }).waitFor()
        assert.deepEqual(await status(summary.data.preview.id), {
          status: 'error',
          error: { code: 'INVALID_REQUEST' },
        })
        assert.equal((await status()).data.stage, 'idle')
        assert.equal(git('rev-list', '--count', 'HEAD'), '1')
        assert.equal(git('status', '--porcelain'), initial)
        assert.equal((await lookups()).length, 1)
        await page.keyboard.press('Escape')
        await button('Sync').click()
        await button('Save all changes').waitFor()
        await page.locator('.sync-file').first().waitFor()
        // While the view is unsubscribed it could miss an account revocation.
        await page.evaluate(() => {
          const trigger = document.querySelector('.sync-controls button')
          const observer = new MutationObserver(() => {
            if (!trigger.disabled) return
            window.previewDuringRefresh = !!document.querySelector('.sync-file')
            observer.disconnect()
          })
          observer.observe(trigger, { attributes: true })
        })
        await page.keyboard.press('Meta+r')
        await page.waitForFunction(() => window.previewDuringRefresh !== undefined)
        assert.equal(await page.evaluate(() => window.previewDuringRefresh), false)
        await page.locator('.sync-file').first().waitFor()
        await language('zh-Hans')
        await button('同步活动').waitFor()
        await page.getByText('预览首次保存', { exact: true }).waitFor()
        await button('保存全部更改').click()
        const saved = page.locator('.sync-summary code').first()
        await saved.waitFor()
        if (verified) {
          await page
            .locator('.sync-summary small')
            .filter({ hasText: '归档提交' })
            .first()
            .waitFor()
          assert.equal(git('rev-list', '--count', 'HEAD'), '3')
          assert.equal(await saved.getAttribute('title'), git('rev-parse', 'HEAD'))
          assert.equal(git('log', '-1', '--format=%s'), 'chore(records): archive verified records')
          assert.match(git('show', 'HEAD:calendar/archive/001-cost/record.md'), /\*\*Archive\*\*/)
          assert.equal(git('status', '--porcelain'), initial)
          if (verified === 'reuse') {
            const archived = 'calendar/archive/001-cost/record.md'
            const original = git('show', 'HEAD:' + archived)
            assert.match(original, /## Archive evidence/)
            const tested = 'a'.repeat(40)
            const previous = 'b'.repeat(40)
            const corrected = 'c'.repeat(40)
            const pair = { owner: 'example', repo: 'calendar', tested }
            assert.deepEqual((await lookups()).at(-1), { ...pair, corrected: previous })
            // Changing archive permission invalidates prior observations. The active
            // records still need this PR, so Sync checks it again.
            await language('en')
            await page.locator('.sync-options summary').click()
            await grants.last().uncheck()
            await button('Save settings').click()
            await page.locator('.sync-options:not([open])').waitFor()
            await page.keyboard.press('Escape')
            await app.evaluate((_, oid) => {
              globalThis.merge = oid
            }, corrected)
            const earlier = git('rev-list', 'HEAD').split('\n')
            await button('Sync').click()
            await page.waitForFunction((prior) => {
              const latest = document.querySelector('.sync-summary code')?.title
              return latest && !prior.includes(latest)
            }, earlier)
            await page.keyboard.press('Escape')
            await page.locator('.toolbar .inbox-entry').click()
            const row = page.locator('.triage-open').filter({ hasText: 'Calendar dates' })
            await row.click()
            const detail = page.locator('.triage-destination .archive-review')
            await detail.getByText('Unconfirmed', { exact: true }).first().waitFor()
            assert.deepEqual((await lookups()).filter((v) => v.tested).at(-1), {
              ...pair,
              corrected,
            })
            await app.evaluate(() => {
              globalThis.retry = true
            })
            await detail.getByText('Retry comparison').click()
            await detail.getByText('Needs review', { exact: true }).waitFor()
            await button('Open record').click()
            const opened = page.locator('.recap-body .archive-review')
            await opened.getByText('Git tree · Different').waitFor()
            for (const oid of [previous, corrected, tested])
              await opened.getByText(oid, { exact: false }).first().waitFor()
            assert.equal(await opened.locator('mark').count(), 2)
            assert.equal(await row.count(), 1)
            assert.equal(git('show', 'HEAD:' + archived), original)
            assert.equal(git('rev-list', '--count', 'HEAD'), '4')
            assert.equal(git('status', '--porcelain'), initial)
            return
          }
          assert.equal((await lookups()).length, 2)
          await button('立即归档已验证的记录').click()
          await page.getByText(/没有符合条件的记录/).waitFor()
          assert.equal(git('rev-list', '--count', 'HEAD'), '3')
          await page.keyboard.press('Escape')
          const file = 'calendar/findings/002-cost/record.md'
          const original = await readFile(join(path, file), 'utf8')
          const proof = git('show', 'HEAD:calendar/archive/001-cost/record.md').split(
            '## 2026-04-08',
          )[1]
          await writeFile(
            join(path, file),
            original
              .split('\n')
              .filter((line) => !line.includes('**Next action**'))
              .join('\n')
              .replace('`reference`', '`fix`') +
              '\n## 2026-04-08' +
              proof,
          )
          const firstArchive = git('rev-parse', 'HEAD')
          git('add', file)
          git('commit', '-qm', 'Record the retest', '--', file)
          await button('刷新集合').click()
          await button('同步活动').click()
          await button('立即归档已验证的记录').click()
          await page
            .locator('.sync-summary')
            .last()
            .locator('small')
            .filter({ hasText: '归档提交' })
            .locator('code')
            .filter({ hasNotText: firstArchive.slice(0, 10) })
            .first()
            .waitFor()
          assert.equal(git('rev-list', '--count', 'HEAD'), '5')
          assert.match(git('show', 'HEAD:calendar/archive/002-cost/record.md'), /\*\*Archive\*\*/)
          assert.equal((await lookups()).length, 2)
          assert.equal(git('status', '--porcelain'), initial)
          return
        }
        await page
          .getByText('记录仍处于活跃状态。请选择验收用例，并在合并提交上逐项验证通过。')
          .waitFor()
        assert.equal(await saved.getAttribute('title'), git('rev-parse', 'HEAD'))
        assert.equal((await lookups()).length, 2)
        assert.equal(git('rev-list', '--count', 'HEAD'), '2')
        assert.equal(
          git('diff', '--name-only', 'HEAD^', 'HEAD'),
          'README.md\ncalendar/README.md\ncalendar/github-status.json',
        )
        assert.equal(git('status', '--porcelain'), initial)
        assert.equal(git('show', ':note'), 'staged')
        assert.equal(await readFile(join(path, 'note'), 'utf8'), 'editing')
        assert.equal(
          JSON.parse(git('show', 'HEAD:calendar/github-status.json')).targets[target].state,
          'merged',
        )
        assert.equal(git('show', 'HEAD:calendar/README.md').split('merged at ').length - 1, 3)
        assert.match(git('show', 'HEAD:README.md'), /1 merged/)
        await page.keyboard.press('Escape')
        await button('刷新集合').click()
        await button('同步').click()
        await page.locator('.sync-summary').first().getByText('已检查 0 项 · 更改 0 项').waitFor()
        assert.equal(git('rev-list', '--count', 'HEAD'), '2')
        assert.equal((await lookups()).length, 2)
        await page.getByText('已合并，可以继续', { exact: true }).click()
        await page.getByRole('heading', { name: 'Calendar cost 2', exact: true }).first().waitFor()
        // The session credential disappears on quit. Reopen the same collection offline.
        const next = await restart()
        const offline = await next.firstWindow()
        offline.setDefaultTimeout(8000)
        await offline.locator('.rows button').first().waitFor()
        for (const number of [1, 2, 3]) {
          await offline
            .locator('.rows button')
            .filter({ hasText: 'Calendar cost ' + number })
            .click()
          await offline
            .getByRole('heading', { name: 'Calendar cost ' + number, exact: true })
            .first()
            .waitFor()
          await offline
            .locator('.saved-status')
            .filter({ hasText: /example\/calendar PR #1.*已合并/ })
            .first()
            .waitFor()
        }
        assert.equal(git('rev-list', '--count', 'HEAD'), '2')
        assert.equal(git('status', '--porcelain'), initial)
      },
    )
}
