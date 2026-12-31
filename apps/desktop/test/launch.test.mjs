import { checkResumeWork } from './resume-work.mjs'
import { checkHome } from './home.mjs'
import { registerGitHub } from './github.mjs'
import { registerEvidenceCopy } from './clipboard.mjs'
import assert from 'node:assert/strict'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { expect } from 'playwright/test'
import { headed, launch as launchApp, openAndRecheck } from './launch.mjs'

test('the built window runs offline in its own profile', { timeout: 90000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-test-'))
  const profile = join(home, 'profile')
  const application = await launchApp({
    env: {
      ...process.env,
      HOME: home,
      KIROKU_DATA_DIR: profile,
      ELECTRON_RENDERER_URL: 'http://127.0.0.1:1',
      PATH: home,
      GH_CONFIG_DIR: home,
    },
  })
  t.after(async () => {
    await application.close()
    await rm(home, { recursive: true, force: true })
  })
  const page = await application.firstWindow()
  page.setDefaultTimeout(6000)
  await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
  assert.match(page.url(), /^file:/)

  const state = await application.evaluate(({ app, BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    return {
      profile: app.getPath('userData'),
      session: app.getPath('sessionData'),
      sandbox: prefs.sandbox,
      isolated: prefs.contextIsolation,
      node: prefs.nodeIntegration,
    }
  })
  assert.deepEqual(state, { profile, session: profile, sandbox: true, isolated: true, node: false })
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  assert.deepEqual(await page.evaluate(() => Object.keys(window.kiroku)), [
    'getSystemLanguage',
    'getLayout',
    'saveLayout',
    'sync',
    'githubAccounts',
    'githubChecks',
    'githubReview',
    'githubInbox',
    'githubActions',
    'githubOffline',
    'onLibraryDenied',
    'githubRelated',
    'githubWork',
    'onGitHubAccessDenied',
    'onGitHubSessionEnded',
    'openTokenForm',
    'getGitHubCliHint',
    'calendarExample',
    'listConnections',
    'disconnectCollection',
    'resumeCollection',
    'openCollection',
    'refreshCollection',
    'cancelImport',
    'listRecords',
    'openEvidence',
    'revealEvidence',
    'openWebLink',
    'getRecord',
    'onCacheRebuilt',
    'onSyncChanged',
    'onCollectionChanged',
    'onGitHubPower',
    'onWatchStatus',
    'onImportProgress',
    'preferences',
    'onPreferences',
    'sessionHistory',
    'onHistory',
  ])
  assert.deepEqual(await page.evaluate(() => window.kiroku.githubAccounts({ action: 'list' })), {
    status: 'ok',
    data: { kind: 'accounts', accounts: [] },
  })
  assert.deepEqual(
    await page.evaluate(() =>
      window.kiroku.githubAccounts({ action: 'verify-cli', login: '--help' }),
    ),
    {
      status: 'error',
      error: { code: 'INVALID_REQUEST' },
    },
  )
  assert.deepEqual(await page.evaluate(() => window.kiroku.getGitHubCliHint('other.host')), {
    status: 'error',
    error: { code: 'INVALID_REQUEST' },
  })
  assert.deepEqual(await page.evaluate(() => window.kiroku.getGitHubCliHint()), {
    status: 'ok',
    data: { kind: 'unavailable' },
  })
  const language = await page.evaluate(() => window.kiroku.getSystemLanguage())
  assert.equal(language.ok, true)
  assert.equal(await page.locator('html').getAttribute('lang'), language.data)
  assert.deepEqual(await page.evaluate(() => window.kiroku.getSystemLanguage('unexpected')), {
    ok: false,
    error: 'invalid-request',
  })

  if (!headed) {
    assert.deepEqual(await page.evaluate(() => window.kiroku.calendarExample({ action: 'open' })), {
      status: 'error',
      error: { code: 'ACCESS_DENIED' },
    })
    assert.equal(existsSync(join(home, 'Kiroku', 'examples')), false)
  }
  const radio = (name) => page.getByRole('radio', { name, exact: true })
  const settings = page.getByRole('button', { name: /Settings|设置/ })
  await settings.click()
  const dropdown = page.getByRole('combobox', { name: /^(Language|语言)$/ })
  async function choose(name) {
    await dropdown.click()
    await page.locator('[role=option]:focus').waitFor()
    await page.getByRole('option', { name }).click()
  }
  await choose(/^English$/)
  await page.getByRole('combobox', { name: 'Language' }).waitFor()
  await radio('Light').click()
  const background = () =>
    page.locator('main').evaluate((element) => getComputedStyle(element).backgroundColor)
  const light = await background()
  await dropdown.press('Enter')
  // The popup can be visible before the selected option receives keyboard focus.
  const focusedOption = (name) =>
    page.getByRole('option', { name, exact: true }).and(page.locator(':focus'))
  await focusedOption('English').waitFor()
  await page.keyboard.press('ArrowDown')
  await focusedOption('简体中文').waitFor()
  await page.keyboard.press('Enter')
  await page.getByRole('radiogroup', { name: '外观' }).waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-Hans')
  await dropdown.and(page.locator(':focus')).waitFor()
  await radio('深色').click()
  assert.notEqual(await background(), light)
  assert.equal(await radio('深色').getAttribute('aria-checked'), 'true')
  await choose(/^跟随系统/)
  await page.waitForFunction((value) => document.documentElement.lang === value, language.data)
  await choose(/^English$/)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })

  const examples = join(home, 'examples')
  await cp(join(import.meta.dirname, '../../../examples/records'), examples, { recursive: true })
  await writeFile(
    join(examples, 'records/calendar/ABOUT.md'),
    [
      '# The Calendar workspace',
      'First line.',
      '',
      'Second paragraph.',
      '',
      '[See the replay](findings/002-lost-scroll-position/attachments/scroll-replay.md#review-note)',
    ].join('\n'),
  )
  const duplicates = join(home, 'cross-project-duplicates')
  await cp(join(examples, 'invalid/duplicate-id'), duplicates, { recursive: true })
  await mkdir(join(duplicates, 'print'))
  await rename(join(duplicates, 'calendar/improvements'), join(duplicates, 'print/improvements'))
  const manifest = join(duplicates, 'records.json')
  const collection = JSON.parse(await readFile(manifest, 'utf8'))
  collection.projects.push({ id: 'example-print', path: 'print' })
  await writeFile(manifest, JSON.stringify(collection))
  const aliases = join(home, 'aliases')
  const projects = [
    {
      id: 'one',
      path: 'Team A',
      name: 'Journey Planner',
      repositoryUrl: 'https://github.com/team/app',
    },
    {
      id: 'two',
      path: 'Team  A',
      name: 'Journey  Planner',
      repositoryUrl: 'https://github.com:443/team/app',
    },
    { id: 'three', path: 'web', name: 'Website', repositoryUrl: 'https://github.com/team/web' },
    { id: 'four', path: 'fork', name: 'Website', repositoryUrl: 'https://github.com/fork/web' },
  ]
  for (const { path } of projects) await mkdir(join(aliases, path), { recursive: true })
  const hold = 'findings/002-lost-scroll-position'
  await cp(join(examples, 'records/calendar', hold), join(aliases, 'web', hold), {
    recursive: true,
  })
  await writeFile(
    join(aliases, 'records.json'),
    JSON.stringify({ type: 'records', schemaVersion: 1, id: 'aliases', projects }),
  )
  // Use the real sandbox, filesystem and worker until the final reply-order test.
  await application.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async (_owner, options) => {
        if (options.properties.join() !== 'openDirectory')
          throw new Error('Expected a folder picker')
        const selected = paths.shift()
        return { canceled: !selected, filePaths: selected ? [selected] : [] }
      }
    },
    [
      null,
      join(examples, 'invalid/unsupported-version'),
      join(examples, 'records'),
      duplicates,
      join(examples, 'records'),
      join(examples, 'invalid/unsupported-version'),
      join(examples, 'invalid/duplicate-id'),
      join(examples, 'projects/empty'),
      aliases,
      join(examples, 'projects/mixed'),
      join(examples, 'projects/warnings'),
      join(examples, 'projects/mixed'),
    ],
  )
  assert.deepEqual(await page.evaluate(() => window.kiroku.openCollection({ path: 'forbidden' })), {
    status: 'error',
    error: { code: 'INVALID_REQUEST' },
  })
  assert.deepEqual(
    await page.evaluate(() =>
      window.kiroku.cancelImport({ importId: crypto.randomUUID(), path: 'forbidden' }),
    ),
    { status: 'error', error: { code: 'INVALID_REQUEST' } },
  )
  assert.deepEqual(await page.evaluate(() => window.kiroku.openCollection()), {
    status: 'canceled',
  })
  const open = page.getByRole('button', { name: 'Open Existing Collection' })
  await open.press('Enter')
  await page
    .getByRole('alert')
    .getByText(/version 2.*version 1/)
    .waitFor()
  // Stop at the first progress event so the test does not race a small import.
  const stop = await open.evaluate(
    (button) =>
      new Promise((resolve) => {
        const unsubscribe = window.kiroku.onImportProgress(({ importId }) => {
          unsubscribe()
          resolve(window.kiroku.cancelImport({ importId }))
        })
        button.click()
      }),
  )
  assert.deepEqual(stop, {
    status: 'ok',
    data: { accepted: true },
  })
  await open.and(page.locator(':enabled')).waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
  assert.equal(await page.locator('.totals').count(), 0)
  await openAndRecheck(open)
  await page.locator('.project-row').filter({ hasText: 'calendar' }).click()
  const badge = page.locator('.rows .hold')
  assert.equal(await badge.evaluate((el) => getComputedStyle(el).color), 'rgb(237, 182, 117)')
  await badge.click()
  await page.locator('.field-warning button').filter({ hasText: '002' }).click()
  await page.locator('article header h1').filter({ hasText: 'Add a city' }).waitFor()
  await page.locator('.project-back').click()
  const searchProject = page.locator('.project-search input')
  await searchProject.fill('print')
  await searchProject.press('Enter')
  await badge.waitFor()
  await page.locator('article header h1').filter({ hasText: 'Add a city' }).waitFor()
  assert.equal(await page.locator('.reader').getAttribute('data-reading'), 'true')
  await page.locator('.collection-switch').click()
  await openAndRecheck(open)
  const calendar = page.getByRole('heading', { name: 'calendar', exact: true })
  await calendar.waitFor()
  await page.getByText('calendar · 8 records').waitFor()
  const rows = page.locator('.rows button')
  const body = page.locator('article .prose')
  const sidebar = page.getByRole('navigation')
  const edge = page.locator('.reader .edge')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 6)
  assert.equal(await body.count(), 0)
  await checkHome(page)
  for (const [name, count] of [
    ['Archived', 2],
    ['Explorations', 1],
    ['Improvements', 2],
    ['Findings', 3],
  ]) {
    await sidebar.getByRole('button', { name: new RegExp(name) }).click()
    assert.equal(await rows.count(), count)
    assert.equal(await page.locator('.list-controls').count(), 1)
  }
  const agenda = rows.filter({ hasText: '002' })
  await agenda.click()
  await body.getByText('Preview B, compact retry').waitFor()
  assert.equal(await body.locator('a, img').count(), 0)
  const resize = async (width) =>
    application.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 590),
      width,
    )
  const [cache] = await cacheDirectories(profile, true)
  await waitForCache(cache, 8)
  const divider = page.getByRole('separator', { name: 'Results width' })
  await divider.press('ArrowRight')
  assert.equal(await divider.getAttribute('aria-valuenow'), '258')
  await divider.dblclick()
  assert.equal(await divider.getAttribute('aria-valuenow'), '250')
  await checkVerification(page, resize, rows, sidebar, examples)
  await checkRefresh(page, examples, agenda, sidebar, resize, application)
  await checkFieldWarnings(page, examples, rows)
  await checkComparison(page, examples, rows)
  await agenda.click()
  await body.getByText('Preview B, compact retry').waitFor()
  await page.mouse.move(600, 200)
  await resize(800)
  await page.waitForFunction(() => window.innerWidth === 800)
  await sidebar.waitFor({ state: 'hidden' })
  const toggle = page.getByRole('button', { name: 'Toggle sidebar' })
  await toggle.press('Enter')
  await sidebar.locator('button:focus').waitFor()
  await page.keyboard.press('Escape')
  await sidebar.waitFor({ state: 'hidden' })
  await resize(650)
  await rows.first().waitFor({ state: 'hidden' })
  assert.equal(await body.isVisible(), true)
  const article = page.locator('article')
  const position = await article.evaluate((element) => {
    element.scrollTop = 100
    return element.scrollTop
  })
  assert.ok(position > 0)
  await toggle.press('Enter')
  await sidebar.locator('button:focus').waitFor()
  await page.keyboard.press('Escape')
  await toggle.and(page.locator(':focus')).waitFor()
  assert.equal(await article.evaluate((element) => element.scrollTop), position)
  await page.getByRole('button', { name: 'Results', exact: true }).click()
  await agenda.click()
  await resize(920)
  await sidebar.waitFor()
  await body.getByText('Preview B, compact retry').waitFor()
  await toggle.click()
  await sidebar.waitFor({ state: 'hidden' })
  await edge.hover()
  await sidebar.waitFor()
  await page.mouse.move(600, 200)
  await sidebar.waitFor({ state: 'hidden' })
  const report = page.getByRole('button', { name: /Import report/ })
  await report.focus()
  await edge.hover()
  await sidebar.waitFor()
  await page.keyboard.press('Escape')
  await sidebar.waitFor({ state: 'hidden' })
  await page.mouse.move(600, 200)
  await edge.hover()
  await sidebar.waitFor()
  await toggle.click()
  await page.mouse.move(600, 200)
  await page.keyboard.press('Escape')
  await sidebar.waitFor()
  await body.getByText('Preview B, compact retry').waitFor()
  await report.click()
  await page.getByText('example-workspace', { exact: true }).waitFor()
  assert.deepEqual(await page.locator('.totals dd').allTextContents(), ['3', '2', '1', '2'])
  await page.keyboard.press('Escape')
  await page.locator('.collection-switch').click()
  await open.click()
  await page
    .getByRole('alert')
    .getByText(/version 2.*version 1/)
    .waitFor()
  assert.equal(await calendar.isVisible(), true)
  assert.equal(await body.isVisible(), true)
  await refreshFromAnotherFile(page, examples)
  assert.match(await page.getByRole('alert').innerText(), /version 2.*version 1/)
  await rows.first().click()
  await writeFile(
    join(examples, 'records/calendar/findings/002-lost-scroll-position/record.md'),
    '# Changed',
  )
  await agenda.click()
  await page.getByText(/This record changed/).waitFor()
  assert.equal(await body.count(), 0)
  await report.click()
  await page.getByText('example-workspace', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.collection-switch').click()
  await openAndRecheck(open)
  await checkDuplicateWarnings(page, examples)
  await page.locator('.collection-switch').click()
  await open.click()
  await page.getByText('This collection has no projects.').waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
  await report.click()
  await page.getByRole('dialog').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.collection-switch').click()
  await open.click()
  const search = page.getByRole('searchbox', { name: 'Search projects or directories' })
  await search.waitFor()
  const details = page.locator('.project-row small')
  assert.deepEqual(await details.allInnerTexts(), [
    'Team A',
    'Team  A',
    'https://github.com/team/web',
    'https://github.com/fork/web',
  ])
  await search.fill('Journey Planner')
  assert.deepEqual(await details.allInnerTexts(), ['Team A', 'Team  A'])
  await search.fill('Team  A')
  assert.deepEqual(await details.allInnerTexts(), ['Team  A'])
  await search.press('Enter')
  await page.getByText('two', { exact: true }).waitFor()
  await page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  const currentProject = page.locator('.preview-index [aria-current="true"]')
  assert.match(await currentProject.innerText(), /https:\/\/github.com\/team\/web/)
  await page.keyboard.press('Escape')
  await page.locator('.collection-switch').click()
  await open.click()
  // Home still has the same search box while the new collection opens.
  await page.getByRole('heading', { name: 'Choose a project', exact: true }).waitFor()
  await search.waitFor()
  await report.click()
  const row = page.getByRole('dialog').getByRole('listitem').filter({ hasText: 'transit/mobile' })
  assert.match(await row.innerText(), /Journey Planner\n+transit\/mobile/)
  await page.keyboard.press('Escape')
  await search.fill('absent')
  await page.getByText('No matching projects').waitFor()
  await search.fill('journey')
  assert.equal(await page.getByRole('button', { name: /Journey Planner/ }).count(), 2)
  await search.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.getByText('通勤 · No records yet').waitFor()
  await page.getByRole('status').getByText('No records yet').waitFor()
  await settings.click()
  await choose(/^简体中文$/)
  await page.keyboard.press('Escape')
  await page.getByText('通勤 · 暂无记录').waitFor()
  await page.getByRole('button', { name: '返回项目列表' }).click()
  assert.equal(await page.getByRole('searchbox').inputValue(), 'journey')
  await page.getByRole('searchbox').fill('transit/mobile')
  await page.getByRole('button', { name: /Journey Planner.*mobile/ }).click()
  await page.getByText('transit/mobile · 1 条记录').waitFor()
  await rows.filter({ hasText: '001' }).click()
  await body.getByText(/The return fare doubles/).waitFor()
  await page.getByRole('button', { name: '切换侧边栏' }).click()
  await sidebar.waitFor({ state: 'hidden' })
  await edge.hover()
  await sidebar.getByRole('button', { name: 'Journey Planner' }).click()
  await page
    .locator('.project-picker .project-row[aria-current=true]')
    .filter({ hasText: 'transit/mobile' })
    .waitFor()
  await page.getByRole('searchbox').fill('rail')
  await page.getByRole('searchbox').press('Enter')
  await page
    .locator('.overview-content')
    .getByRole('button', { name: /记录.*1/ })
    .first()
    .click()
  await rows.filter({ hasText: 'Oak Street' }).click()
  await body.getByText(/Oak Street disappears/).waitFor()
  assert.equal(await sidebar.isVisible(), false)
  assert.doesNotMatch(await body.innerText(), /return fare/)
  await page.locator('.collection-switch').click()
  await openAndRecheck(page.getByRole('button', { name: '打开已有集合' }))
  await page.getByRole('heading', { name: '选择项目' }).waitFor()
  await page.getByRole('button', { name: /导入警告/ }).click()
  await page
    .getByRole('dialog')
    .getByText(/repositoryUrl/)
    .first()
    .waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.collection-switch').click()
  await page.getByRole('button', { name: '打开已有集合' }).click()
  await page.getByRole('heading', { name: '选择项目' }).waitFor()
  await page.getByRole('button', { name: /transit\/mobile/ }).waitFor()
  await page.locator('.collection-switch:enabled').waitFor()
  await checkLateReplies(application, page)
  assert.equal(
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
    headed,
  )
  await assert.rejects(
    application.evaluate(({ session }) => session.defaultSession.fetch('http://127.0.0.1:5173/')),
    /ERR_BLOCKED_BY_CLIENT/,
  )
  assert.equal(await page.evaluate(() => window.open('about:blank') === null), true)
  assert.equal(
    await application.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      return new Promise((resolve) => {
        contents.once('will-navigate', (event) => resolve(event.defaultPrevented))
        void contents.executeJavaScript("location.assign('blocked.html')")
      })
    }),
    true,
  )
  assert.equal(application.windows().length, 1)
  await page.close()
  assert.equal(page.isClosed(), true)
})

// Control only the order of detail replies after both real 001s have been read.
async function checkLateReplies(application, page) {
  const pending = await application.evaluateHandle(({ BrowserWindow }) => {
    const ipc = BrowserWindow.getAllWindows()[0].webContents.ipc
    const channel = 'kiroku:get-record'
    ipc.removeHandler(channel)
    // A refresh can request the same record again with a new reference.
    // All requests within a visit share its outcome, not its record reference.
    const visits = Array.from({ length: 3 }, () => ({
      requested: Promise.withResolvers(),
      reply: Promise.withResolvers(),
    }))
    let current
    ipc.handle(channel, async (_event, { recordRef }) => {
      const visit = current
      visit.requested.resolve()
      const text = await visit.reply.promise
      if (!text) return { status: 'error', error: { code: 'STALE_VIEW' } }
      return {
        status: 'ok',
        data: {
          recordRef,
          text,
          citations: [],
          diagnostics: [],
          outline: {
            owners: {},
            localTargets: [],
            decisions: [],
            headings: [],
            connections: [],
            purposes: {},
          },
          reading: { cases: [], builds: [], nextActions: [], implementation: [] },
        },
      }
    })
    return {
      visits,
      begin(index) {
        current = visits[index]
      },
    }
  })
  for (const [index, name] of [/mobile/, /rail/, /mobile/].entries()) {
    const project = page.getByRole('button', { name })
    await project.waitFor()
    await pending.evaluate((state, index) => state.begin(index), index)
    await project.click()
    await page.locator('.rows button').click()
    await page.locator('article [role=status]').waitFor()
    await pending.evaluate(({ visits }, index) => visits[index].requested.promise, index)
    if (index === 0) {
      // The explicit sidebar choice survives opening another collection.
      await page.getByRole('navigation').waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: '切换侧边栏' }).click()
    }
    if (index < 2) await page.getByRole('button', { name: '返回项目列表' }).click()
  }
  await pending.evaluate(({ visits }) => visits[2].reply.resolve('Current visit'))
  await page.getByText('Current visit').waitFor()
  await pending.evaluate(({ visits }) => {
    visits[1].reply.resolve('Earlier project')
    visits[0].reply.resolve(null)
  })
  await page.evaluate(async () => {
    await window.kiroku.getSystemLanguage()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.equal(await page.locator('article .prose').innerText(), 'Current visit')
}

async function checkVerification(page, resize, rows, sidebar, examples) {
  const reading = page.locator('article')
  const verification = reading.locator('.verification')
  const cases = verification.locator('.case-row')
  const hold = /Review on hold/
  assert.match(await rows.filter({ hasText: '002' }).innerText(), hold)
  await reading.getByRole('button', { name: 'Verification', exact: true }).click()
  assert.equal(await cases.count(), 2)
  assert.equal(await verification.locator('[aria-expanded=true]').count(), 0)
  assert.match(await cases.first().innerText(), /Passed/)
  assert.match(await cases.last().innerText(), hold)
  assert.match(await verification.innerText(), /Current target unknown/)
  assert.doesNotMatch(await verification.innerText(), /Conflict|1 of 2 confirmed/)
  await cases.first().click()
  assert.match(await verification.locator('.attempt').innerText(), /Preview B, first run/)
  await cases.first().click()
  await cases.last().click()
  const attempts = verification.locator('.attempt')
  assert.equal(await attempts.count(), 2)
  assert.match(await attempts.first().innerText(), /intermittent-reset/)
  await attempts
    .last()
    .getByRole('button', { name: /Passed/ })
    .click()
  assert.equal(await attempts.count(), 2)
  await attempts.last().getByText('View details').click()
  const tab = verification.getByRole('tab', { selected: true })
  await tab.filter({ hasText: 'Preview B, compact retry' }).waitFor()
  assert.match(await verification.innerText(), /Review on hold · Attempt 1/)
  await page.locator('.focus-toggle').click()
  await page.locator('.outline').waitFor()
  await page.locator('.rows').waitFor({ state: 'hidden' })
  await tab.focus()
  await page.locator('.edge').hover()
  await sidebar.waitFor()
  await page.keyboard.press('Escape')
  await sidebar.waitFor({ state: 'hidden' })
  await tab.and(page.locator(':focus')).waitFor()
  await page.locator('.outline').waitFor()
  await page.mouse.move(600, 200)
  await page.locator('.focus-toggle').focus()
  await page.keyboard.press('Escape')
  await tab.filter({ hasText: 'Preview B, compact retry' }).waitFor()
  for (const width of [1200, 800, 650, 1200, 920]) {
    await resize(width)
    await tab.press('ArrowLeft')
    await tab.filter({ hasText: 'Failed' }).waitFor()
    assert.match(
      await verification.getByRole('tabpanel', { name: /Failed/ }).innerText(),
      /intermittent-reset/,
    )
    await tab.press('ArrowRight')
    await tab.filter({ hasText: 'Preview B, compact retry' }).waitFor()
    assert.match(
      await verification.getByRole('tabpanel', { name: /Passed/ }).innerText(),
      /compact retry/,
    )
  }
  const review = verification.locator('.held-elsewhere button').filter({ hasText: 'Review note' })
  await review.scrollIntoViewIfNeeded()
  const position = await reading.evaluate((el) => el.scrollTop)
  await review.click()
  const preview = page.locator('.evidence-pane')
  await preview.locator('h2[data-cited]').waitFor()
  assert.equal(await preview.locator('h2[data-cited]').innerText(), 'Review note')
  const index = page.locator('.results[data-index=true]')
  await index.getByRole('button', { name: /002.*agenda/ }).hover()
  await page
    .locator('.record-peek')
    .getByText(/agenda jumps/)
    .waitFor()
  await page.getByRole('button', { name: 'Show record titles' }).click()
  await page.getByRole('separator', { name: 'Results width' }).waitFor()
  await page.locator('.title-toggle').click()
  await index.waitFor()
  assert.match(await preview.locator('p[data-cited]').innerText(), /hold review/)
  for (const label of ['first run', 'compact retry']) {
    const files = preview.getByRole('button', { name: 'Files', exact: true })
    if (await files.isVisible()) await files.click()
    await preview.locator('.evidence-files button').filter({ hasText: label }).click()
    await preview.locator('h2[data-cited]').filter({ hasText: label }).waitFor()
    assert.match(
      await preview.locator('.evidence-tools').innerText(),
      new RegExp('/ ' + label, 'i'),
    )
  }
  const recordTab = page.locator('.view-tabs button').first()
  await recordTab.click()
  await tab.filter({ hasText: 'Preview B, compact retry' }).waitFor()
  assert.equal(await reading.evaluate((el) => el.scrollTop), position)
  await tab.press('Escape')
  await attempts.last().locator('[aria-pressed=true]').waitFor()
  await attempts.first().getByText('Original check').click()
  const marked = reading.locator('[data-marked]')
  assert.match(await marked.innerText(), /failed/)
  const note = marked.getByRole('button', { name: 'Review note' })
  await note.scrollIntoViewIfNeeded()
  const sourcePosition = await reading.evaluate((el) => el.scrollTop)
  await note.click()
  await preview.locator('h2[data-cited]').waitFor()
  await recordTab.click()
  assert.match(await marked.innerText(), /failed/)
  assert.equal(await reading.evaluate((el) => el.scrollTop), sourcePosition)

  const folder = join(examples, 'records/calendar/findings/002-lost-scroll-position')
  for (const [file, message, warnings, denied] of [
    ['record.md', /cannot find this record.*Open the collection again/, 0],
    ['attachments/scroll-replay.md', /File not found/, 1],
    ['attachments/scroll-replay.md', /Access denied/, 1, true],
  ]) {
    const path = join(folder, file)
    await rename(path, path + '.moved')
    try {
      if (denied) await symlink(path + '.moved', path)
      await note.click()
      assert.match(await preview.getByRole('alert').innerText(), message)
      assert.equal(await preview.locator('.evidence-files b [role=img]').count(), warnings)
      await recordTab.click()
    } finally {
      if (denied) await unlink(path)
      await rename(path + '.moved', path)
    }
  }
  await cases.last().click()
  assert.match(await cases.last().innerText(), hold)
  assert.match(await reading.locator('header').innerText(), hold)
  await reading.locator('.checks > summary').click()
  await page.locator('.view-tabs').getByRole('button', { name: 'Evidence', exact: true }).click()
  const files = preview.getByRole('button', { name: 'Files', exact: true })
  if (await files.isVisible()) await files.click()
  await preview.getByRole('button', { name: 'By purpose' }).click()
  await preview
    .locator('.evidence-use')
    .filter({ hasText: 'Review note' })
    .getByRole('button', { name: 'Show in Record' })
    .click()
  await verification.locator('[data-marked]').filter({ hasText: 'Review note' }).waitFor()
  assert.equal(await cases.last().getAttribute('aria-expanded'), 'true')
  assert.equal(await cases.first().getAttribute('aria-expanded'), 'false')
  await rows.filter({ hasText: '003' }).click()
  await page
    .locator('article .shortcuts')
    .getByRole('button', { name: 'Verification', exact: true })
    .click()
  await cases.first().click()
  assert.equal(await attempts.getByText(/Build unknown/).count(), 2)
  assert.doesNotMatch(await verification.innerText(), /Conflict/)
  await sidebar.getByRole('button', { name: /Improvements/ }).click()
  await rows.filter({ hasText: '004' }).click()
  await page
    .locator('article .shortcuts')
    .getByRole('button', { name: 'Verification', exact: true })
    .click()
  await cases.first().waitFor()
  assert.equal(await cases.filter({ hasText: 'No check recorded' }).count(), 2)
  assert.match(
    await reading.locator('.implementation').innerText(),
    /Page header change.*Time zone label change/s,
  )
  await checkPrintEvidence(page, resize, rows, examples)
  await rows.filter({ hasText: '005' }).click()
  await reading
    .locator('.checks > summary')
    .getByText(/Unknown · No agreed cases/)
    .waitFor()
  assert.match(await reading.locator('header').innerText(), /Decision pending/)
  await page.locator('.view-tabs').getByRole('button', { name: 'Evidence', exact: true }).click()
  assert.match(
    await page.locator('.source-view header').innerText(),
    /Which shortcut can a writer use/,
  )
  await page.locator('.view-tabs button').first().click()
  await reading.getByRole('button', { name: 'Expand all' }).click()
  const options = reading.locator('.record-chapter.decisions')
  assert.match(await options.innerText(), /Use the T key.*Add a Today command/s)
  await sidebar.getByRole('button', { name: /Explorations/ }).click()
  await rows.filter({ hasText: '006' }).click()
  await reading
    .locator('.record-chapter.decisions > summary')
    .filter({ hasText: 'No decision recorded' })
    .waitFor()
  await sidebar.getByRole('button', { name: /Archived/ }).click()
  await rows.filter({ hasText: '008' }).click()
  await reading.locator('header').filter({ hasText: 'Unresolved' }).waitFor()
  await page.locator('.view-tabs').getByRole('button', { name: 'Evidence', exact: true }).click()
  assert.match(
    await page.locator('.source-view header').innerText(),
    /Unresolved.*no live platform feed/s,
  )
  await rows.filter({ hasText: '007' }).click()
  await page
    .locator('article .shortcuts')
    .getByRole('button', { name: 'Verification', exact: true })
    .click()
  await cases.first().click()
  await attempts.first().getByText('View details').click()
  assert.match(await verification.locator('.build-summary').innerText(), /1 of 1 confirmed/)
  const original = verification.getByRole('button', { name: /View Original print build/ })
  assert.match(await original.innerText(), /Cases with failures · 1/)
  assert.doesNotMatch(
    await verification.locator('.build-summary').innerText(),
    /Cases with failures/,
  )
  await original.click()
  assert.match(await cases.first().innerText(), /Failed/)
  await verification.getByText('Return to current task').click()
  assert.match(await cases.first().innerText(), /Passed/)
  assert.match(await reading.locator('header').innerText(), /Resolved/)
  await sidebar.getByRole('button', { name: /Findings/ }).click()
}

// Wait for the new detail, not just the start of a scan.
async function refreshFromAnotherFile(page, examples) {
  const citation = page.locator('article [data-citation]').first()
  const before = await citation.getAttribute('data-citation')
  const file = join(examples, 'records/calendar/evidence/travel/README.md')
  await writeFile(file, (await readFile(file, 'utf8')) + '\n')
  await page.waitForFunction((id) => {
    const next = document.querySelector('article [data-citation]')?.dataset.citation
    return next && next !== id
  }, before)
}

async function checkRefresh(page, examples, agenda, sidebar, resize, application) {
  const manifest = join(examples, 'records/records.json')
  const dir = join(examples, 'records/calendar/findings/002-lost-scroll-position')
  const record = join(dir, 'record.md')
  const report = join(dir, 'attachments/scroll-replay.md')
  const [declaration, body, markdown] = await Promise.all(
    [manifest, record, report].map((path) => readFile(path, 'utf8')),
  )
  const refresh = page.getByRole('button', { name: 'Refresh collection' })
  const preview = page.locator('.evidence-pane')
  const marked = preview.locator('h2[data-cited]')
  const attempts = page.locator('.attempt')
  await agenda.click()
  await page.locator('article').getByRole('button', { name: 'Verification', exact: true }).click()
  await page.locator('.case-row').last().click()
  await attempts.last().locator('.inspect').click()
  await page.locator('.held-elsewhere button').filter({ hasText: 'Review note' }).click()
  await marked.waitFor()
  // A replaced attachment must update the open passage without a manual refresh.
  await writeFile(
    report + '.tmp',
    markdown.replace('## Review note', 'Outside the citation.\n\n## Review note') +
      '\nExternal save.\n' +
      '\nExtra content.\n'.repeat(100),
  )
  await rename(report + '.tmp', report)
  await preview
    .getByText(/External save/)
    .first()
    .waitFor()
  await marked.waitFor()
  assert.equal(await refresh.getAttribute('data-success'), 'false')
  assert.equal(await preview.getByText('Outside the citation.').getAttribute('data-cited'), null)
  const attachment = preview.locator('.document')
  const position = await attachment.evaluate((el) => {
    el.scrollTop = 1300
    return el.scrollTop
  })
  assert.ok(position > 1000)
  await refreshFromAnotherFile(page, examples)
  await preview.locator('.evidence-tools').filter({ hasText: 'Review note' }).waitFor()
  assert.equal(await attachment.evaluate((el) => el.scrollTop), position)
  await writeFile(report, markdown)
  await preview
    .getByText(/External save/)
    .first()
    .waitFor({ state: 'hidden' })
  await marked.waitFor()
  // Hold only the next parser batch until the main process accepts cancellation.
  // The real IPC handler, scan, parser and publication checks still run.
  const pendingTitle = 'Pending refresh title'
  await writeFile(record, body.replace(/^# .*/, '# ' + pendingTitle))
  const gate = await application.evaluateHandle(() => {
    const { Worker } = process.getBuiltinModule('node:worker_threads')
    const send = Worker.prototype.postMessage
    const abort = AbortController.prototype.abort
    const stopped = Promise.withResolvers()
    Worker.prototype.postMessage = function (message, ...args) {
      if (!message?.batch) return send.call(this, message, ...args)
      Worker.prototype.postMessage = send
      void stopped.promise.then(() => send.call(this, message, ...args))
    }
    AbortController.prototype.abort = function (...args) {
      abort.apply(this, args)
      stopped.resolve()
    }
    return () => {
      Worker.prototype.postMessage = send
      AbortController.prototype.abort = abort
      stopped.resolve()
    }
  })
  await resize(650)
  await page.waitForFunction(() => window.innerWidth < 820)
  const cancelVisible = await refresh.evaluate(
    (button) =>
      new Promise((resolve) => {
        const controls = button.closest('.refresh-controls')
        const observer = new MutationObserver(() => {
          const cancel = controls.querySelector('button[title="Cancel"]')
          if (cancel) {
            cancel.click()
            return
          }
          const status = controls.querySelector('[role="status"]')
          if (status?.textContent === 'Canceling…' || !button.disabled) {
            observer.disconnect()
            resolve(
              status?.textContent === 'Canceling…' &&
                getComputedStyle(status).clipPath === 'none' &&
                status.offsetWidth > 1 &&
                controls.querySelector('button[aria-label="Canceling…"]')?.disabled,
            )
          }
        })
        observer.observe(controls, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        })
        button.click()
      }),
  )
  assert.equal(cancelVisible, true)
  await resize(920)
  await refresh.and(page.locator(':enabled')).waitFor()
  await gate.evaluate((release) => release())
  await gate.dispose()
  assert.equal(await refresh.getAttribute('data-success'), 'false')
  assert.equal(await page.getByText(pendingTitle, { exact: true }).count(), 0)
  await writeFile(record, body)
  assert.equal(await page.locator('.refresh-warning').count(), 0)
  await marked.waitFor()
  const moved = join(examples, 'records/calendar/findings/002-renamed')
  await writeFile(report, markdown + '\nMoved report.\n')
  await rename(dir, moved)
  await refresh.click()
  await page.locator('.refresh-controls [data-success=true]').waitFor()
  await preview
    .getByText(/Moved report/, { exact: false })
    .first()
    .waitFor()
  await marked.waitFor()
  await rename(moved, dir)
  await writeFile(report, markdown.replace('## Review note', '## Maintainer feedback'))
  await page.keyboard.press('Meta+r')
  await preview.locator('.section-warning').waitFor()
  assert.equal(await marked.count(), 0)
  await writeFile(report, markdown)
  await resize(650)
  const files = preview.getByRole('button', { name: 'Files', exact: true })
  await files.click()
  await rename(report, report + '.saved')
  await refresh.click()
  await preview.getByText('File not found', { exact: true }).waitFor()
  await preview.locator('.evidence-files [role=img]').waitFor()
  assert.equal(await files.getAttribute('aria-expanded'), 'true')
  await files.click()
  await resize(920)
  await symlink(report + '.saved', report)
  const retry = preview.getByRole('button', { name: 'Try again' })
  await retry.click()
  await preview.getByText('Access denied', { exact: true }).waitFor()
  await rm(report)
  await rename(report + '.saved', report)
  await retry.click()
  await marked.waitFor()
  await page.locator('.view-tabs button').first().click()
  await page.getByRole('tab', { name: /compact retry/ }).waitFor()
  const withoutRetry = body.slice(0, body.indexOf('- **Check** [Preview B, compact retry]'))
  await writeFile(record, withoutRetry)
  await refresh.click()
  await page.locator('.attempt-lost').waitFor()
  const compact = page.locator('.case-row').last()
  assert.match(await compact.innerText(), /Failed/)
  assert.match(await compact.innerText(), /Review on hold/)
  await writeFile(
    record,
    withoutRetry.replace(
      /Capture the order of .*/,
      'Retest [this revision](https://github.com/example/calendar/commit/' + 'a'.repeat(40) + ').',
    ),
  )
  await refresh.click()
  await compact.filter({ hasText: 'No check recorded' }).waitFor()
  await page.locator('.attempt-lost').waitFor()
  assert.equal(await attempts.count(), 1)
  assert.equal(await attempts.locator('[aria-pressed=true]').count(), 0)
  // Keep watcher notifications pending while exercising the manual retry.
  // Otherwise an automatic refresh can remove the retry button or clear its
  // success icon. CollectionWatch resends pending changes until consumed.
  const resume = await application.evaluateHandle(({ BrowserWindow }) => {
    const frame = BrowserWindow.getAllWindows()[0].webContents.mainFrame
    const send = frame.send
    frame.send = function (channel, ...args) {
      if (channel !== 'kiroku:collection-changed') return send.call(this, channel, ...args)
    }
    return () => {
      frame.send = send
    }
  })
  try {
    const broken = JSON.parse(declaration)
    broken.projects[0].name = ''
    broken.projects[0].path = 'absent'
    await writeFile(manifest, JSON.stringify(broken))
    await refresh.click()
    await page.locator('.refresh-warning').click()
    await page
      .locator('.refresh-problem > p')
      .filter({ hasText: 'The project folder must exist' })
      .waitFor()
    await page.locator('.attempt-lost').waitFor()
    await page.locator('.refresh-problem summary').click()
    await page
      .locator('.refresh-problem .diagnostics')
      .getByText(/The name must fit/)
      .waitFor()
    await writeFile(manifest, declaration)
    await page.locator('.refresh-problem button').click()
    await page.locator('.refresh-controls [data-success=true]').waitFor()
    assert.equal(await page.locator('.refresh-warning').count(), 0)
  } finally {
    await resume.evaluate((release) => release())
    await resume.dispose()
  }
  await writeFile(record, body.replace('e8f47452', 'd8f47452'))
  await refresh.click()
  await page.locator('.missing-record').waitFor()
  assert.equal(await page.locator('.rows [aria-current=true]').count(), 0)
  await writeFile(record, body)
  await page.locator('.missing-record button').first().click()
  await page.locator('article header').waitFor()
  await sidebar.getByRole('button', { name: /Findings/ }).click()
}

async function checkFieldWarnings(page, examples, rows) {
  const file = join(examples, 'records/calendar/findings/001-duplicate-reminder/record.md')
  const original = await readFile(file, 'utf8')
  const refresh = page.getByRole('button', { name: 'Refresh collection' })
  const reminder = rows.filter({ hasText: '001' })
  await writeFile(
    file,
    original
      .replace('covers=single', 'covers=recurring')
      .replace('- **Assessment**', '\n**Assessment**') +
      '\n[Report](../../evidence/travel/README.md)\n',
  )
  await refresh.click()
  await page.locator('.refresh-controls [data-success=true]').waitFor()
  await reminder.click()
  const group = page.locator('.warning-group.verification')
  await page.locator('.checks > summary').filter({ hasText: 'Warnings' }).waitFor()
  await group.locator('summary').waitFor({ state: 'attached' })
  assert.equal(await group.evaluate((el) => el.open), false)
  await page.locator('.warning-count').filter({ hasText: '2' }).click()
  await page.locator('.warning-popup button').filter({ hasText: 'recurring' }).click()
  assert.equal(await group.evaluate((el) => el.open), true)
  const warning = page.locator('.field-warning').filter({ hasText: 'recurring' })
  await warning.getByRole('button').click()
  const source = page.locator('.warning-source')
  assert.match(await source.locator('mark').innerText(), /covers=recurring/)
  await refreshFromAnotherFile(page, examples)
  assert.match(await source.locator('mark').innerText(), /covers=recurring/)
  const copied = await source.locator('pre').evaluate((el) => {
    const selection = window.getSelection()
    selection.selectAllChildren(el)
    const clipboardData = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }))
    selection.removeAllRanges()
    return clipboardData.getData('text/plain')
  })
  assert.equal(copied, await readFile(file, 'utf8'))
  await source.getByRole('button', { name: 'Previous warning' }).click()
  assert.match(await source.locator('mark').innerText(), /Assessment/)
  await source.getByRole('button', { name: 'Back to record' }).click()
  await writeFile(
    file,
    original.replace(
      'covers=single',
      'covers=single,single`\n  - `passed` `covers=single` `errors=bad',
    ),
  )
  await refresh.click()
  await group.locator('summary').filter({ hasText: '2' }).waitFor()
  await group
    .locator('p')
    .filter({ hasText: 'does not count toward any case' })
    .waitFor({ state: 'attached' })
  await group
    .locator('p')
    .filter({ hasText: 'ignored the invalid error count' })
    .waitFor({ state: 'attached' })
  const sentence = 'The reminder appears twice.'
  await writeFile(
    file,
    original
      .replace('## Current summary', sentence + '\n\n## Current summary')
      .replace(/^- \*\*Assessment\*\*.*$/m, '- **Assessment** `unknown` ' + sentence)
      .replace('`ours`', '`invalid-owner`')
      .replace('`selected`', '`invalid-choice`'),
  )
  await refresh.click()
  for (const [chapter, field] of [
    ['decisions', 'Decision'],
    ['implementation', 'Delivery'],
  ]) {
    await page.locator('.record-chapter.' + chapter + ' > summary .hold').waitFor()
    await page.locator('.warning-count').click()
    await page.locator('.warning-popup button').filter({ hasText: field }).first().click()
    await page.locator('.record-chapter.' + chapter + '[open] .field-warning:focus').waitFor()
  }
  await page.locator('.record-chapter.background > summary').click()
  assert.equal(
    await page
      .locator('.record-chapter.background')
      .getByText(sentence, { exact: true })
      .filter({ visible: true })
      .count(),
    1,
  )
  await writeFile(file, original)
  await refresh.click()
  await page.locator('.warning-count').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Source', exact: true }).click()
  assert.equal(await source.locator('.inline-issue').count(), 0)
  await page.keyboard.press('Escape')
  await page.locator('.different-build > summary').click()
  await page.getByText('Suggested by Kiroku').waitFor()
  assert.equal(await page.locator('.next-action').count(), 0)
}

async function checkComparison(page, examples, rows) {
  const root = join(examples, 'records/calendar/findings')
  const reminder = join(root, '001-duplicate-reminder/record.md')
  const compact = join(root, '002-lost-scroll-position/record.md')
  const [a, b] = await Promise.all([readFile(reminder, 'utf8'), readFile(compact, 'utf8')])
  const refresh = page.getByRole('button', { name: 'Refresh collection' })
  const scenario =
    a
      .replace(
        '## Current summary',
        '## Current summary\n\n- **Next action** `now` `build=preview-b` Verify this case.',
      )
      .replace('`covers=single`', '`covers=single` `id=reminder-a`') +
    [
      '',
      '## 2001-03-12',
      '',
      '### `patch` `for=calendar`',
      '',
      '- **Reuse** `build=preview-b`',
      '  - `covers=single` `from=reminder-a`',
      '  - **Change** Only the settings label changed.',
      '  - **Reason** The reminder logic, inputs and environment stayed the same. [Scope](#scope)',
      '',
      '## Scope',
      '',
      'The test covers local events.',
      '',
    ].join('\n')
  await writeFile(reminder, scenario)
  await writeFile(
    compact,
    b
      .replaceAll('**Check**', '**Check** `build=preview-b`')
      .replaceAll('`covers=compact`', '`covers=compact` `conditions=compact-replay`'),
  )
  await refresh.click()
  await page.locator('.build-summary').filter({ hasText: '1 reused' }).waitFor()
  assert.match(
    await page.locator('.build-summary').innerText(),
    /1 of 1 confirmed.*0 passed here.*Cases run here: 0/s,
  )
  await page.locator('.case-row').first().click()
  await page
    .locator('.reuse-note')
    .getByRole('button', { name: /Original pass/ })
    .click()
  await page
    .getByRole('tabpanel')
    .locator('.attempt-meta')
    .filter({ hasText: '2001-03-11' })
    .waitFor()
  assert.match(await page.locator('.build-summary').innerText(), /preview-b.*1 of 1 confirmed/s)
  await page
    .locator('.reuse-note')
    .getByRole('button', { name: 'Calendar preview A', exact: true })
    .click()
  await page.locator('article h2:focus').filter({ hasText: 'Calendar preview A' }).waitFor()
  await page.locator('.reuse-note').getByRole('button', { name: 'Scope' }).click()
  await page.locator('article h2:focus').filter({ hasText: 'Scope' }).waitFor()
  await page.getByRole('button', { name: /View Calendar preview A/ }).click()
  await page.locator('.build-summary').filter({ hasText: 'Calendar preview A' }).waitFor()
  assert.match(
    await page.locator('article .record-status').innerText(),
    /Current build · preview-b/,
  )
  await page.getByText('Return to current task').click()
  await page.locator('.case-row').first().click()
  const comparison = join(root, '001-duplicate-reminder/comparison.md')
  await writeFile(
    reminder,
    scenario.split('  - **Change**')[0] + '  - [Comparison](comparison.md#scope)\n',
  )
  await refresh.click()
  await page.locator('.build-summary').filter({ hasText: '0 of 1 confirmed' }).waitFor()
  const compare = page
    .locator('.reuse-note')
    .getByRole('button', { name: 'Comparison', exact: true })
  await compare.click()
  await page.locator('.evidence-pane').getByText('File not found', { exact: true }).waitFor()
  await page.locator('.view-tabs button').first().click()
  assert.match(await page.locator('.build-summary').innerText(), /0 of 1 confirmed/)
  await writeFile(
    comparison,
    '## Scope\n\nOnly the label changed. Inputs and behavior are unchanged.\n',
  )
  await compare.click()
  await page.locator('.evidence-pane h2[data-cited]').waitFor()
  await page.locator('.view-tabs button').first().click()
  await page.locator('.build-summary').filter({ hasText: '1 of 1 confirmed' }).waitFor()
  await unlink(comparison)
  await rows.filter({ hasText: 'Conflict' }).click()
  await page
    .locator('article .shortcuts')
    .getByRole('button', { name: 'Verification', exact: true })
    .click()
  const row = page.locator('.case-row').last()
  await row.filter({ hasText: 'Conflict' }).click()
  assert.equal(await page.locator('.attempt').count(), 2)
  await page.locator('.disposition').filter({ hasText: 'intermittent-reset' }).waitFor()
  await row.click()
  assert.match(await row.innerText(), /Conflict.*Review on hold/s)
  await writeFile(reminder, a)
  await writeFile(compact, b)
  await refresh.click()
  await row.filter({ hasNotText: 'Conflict' }).waitFor()
  assert.match(await row.innerText(), /Review on hold/)
}

async function checkPrintEvidence(page, resize, rows, examples) {
  await resize(1320)
  const article = page.locator('article')
  const actions = article.locator('.next-action')
  assert.match(await actions.first().innerText(), /Now.*Identify the pull request/s)
  assert.match(await actions.last().innerText(), /Waiting for.*Once both/s)
  const delivery = article.locator('details.implementation')
  await delivery.locator('summary').click()
  for (const label of ['Page header change', 'Time zone label change']) {
    await delivery.getByRole('button', { name: label, exact: true }).click()
    await article.locator('.prose h2[data-marked]').filter({ hasText: label }).waitFor()
  }
  const print = join(examples, 'records/calendar/improvements/004-print-time-zone/record.md')
  const original = await readFile(print, 'utf8')
  await writeFile(print, original.replace('## Time zone label change', '## Renamed label'))
  await article.locator('.section-warning').filter({ hasText: 'time-zone-label-change' }).waitFor()
  await writeFile(print, original)
  await article
    .locator('.prose h2[data-marked]')
    .filter({ hasText: 'Time zone label change' })
    .waitFor()
  assert.equal(await article.locator('.section-warning').count(), 0)
  await delivery.locator('summary').click()
  const background = article.locator('details.background')
  await background.locator('summary').click()
  const assessment = background.getByRole('button', { name: 'printed itinerary', exact: true })
  const pane = page.locator('.evidence-pane')
  for (const mode of ['By file', 'By purpose']) {
    await assessment.scrollIntoViewIfNeeded()
    const position = await article.evaluate((el) => el.scrollTop)
    await assessment.click()
    await pane.locator('h2[data-cited]').filter({ hasText: 'Printed itinerary' }).waitFor()
    assert.match(
      await page.locator('.source-view header').innerText(),
      /Identify the pull request.*Once both.*build containing both/s,
    )
    const files = pane.getByRole('button', { name: 'Files', exact: true })
    if (await files.isVisible()) await files.click()
    await pane.getByRole('button', { name: mode, exact: true }).click()
    const use = pane.locator('.evidence-use').filter({ hasText: 'print sample' })
    assert.equal(await use.locator('details[open]').count(), 0)
    await use.locator('summary').click()
    assert.match(await use.locator('p').innerText(), /reserves a line/)
    await page.locator('.view-tabs button').first().click()
    assert.equal(await article.evaluate((el) => el.scrollTop), position)
    await assessment.click()
    await pane.locator('h2[data-cited]').waitFor()
    if (await files.isVisible()) await files.click()
    await pane.getByRole('button', { name: mode, exact: true }).click()
    await use.getByRole('button', { name: 'Show in Record' }).click()
    await article
      .locator('details.implementation[open] [data-marked]')
      .filter({ hasText: 'print sample' })
      .waitFor()
    assert.equal(
      await article.locator('.case-row').filter({ hasText: 'No check recorded' }).count(),
      2,
    )
  }
  await background.getByRole('button', { name: 'printed itinerary', exact: true }).click()
  await pane.locator('h2[data-cited]').waitFor()
  const files = pane.getByRole('button', { name: 'Files', exact: true })
  if (await files.isVisible()) await files.click()
  await pane.locator('.file-entry').filter({ hasText: 'travel/README.md' }).click()
  await pane.locator('.document h2').first().waitFor()
  assert.equal(await pane.locator('[data-cited]').count(), 0)
  await page.locator('.view-tabs button').first().click()
  const related = article.locator('details.relatedWork')
  await related.locator('summary').click()
  await related.getByRole('button', { name: 'print check', exact: true }).click()
  await article.locator('h2[data-marked]').filter({ hasText: 'Calendar print build C' }).waitFor()
  assert.match(await article.locator('header').innerText(), /Resolved/)
  await article.evaluate((el) => {
    el.scrollTop = 0
  })
  const archive = join(examples, 'records/calendar/archive/007-last-day/record.md')
  const previous = await readFile(archive, 'utf8')
  await writeFile(archive, previous + '\nUpdated footer.\n')
  await article.locator('.prose').getByText('Updated footer.', { exact: true }).waitFor()
  assert.equal(await article.evaluate((el) => el.scrollTop), 0)
  await writeFile(archive, previous.replace('## Calendar print build C', '## Renamed build'))
  await article.locator('.section-warning').waitFor()
  await writeFile(archive, previous)
  await article.locator('.section-warning').waitFor({ state: 'detached' })
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /Improvements/ })
    .click()
  await rows.filter({ hasText: '004' }).click()
  await resize(920)
}

async function checkDuplicateWarnings(page, examples) {
  const rows = page.locator('.rows button').filter({ hasText: 'Duplicate ID' })
  await rows.last().waitFor()
  assert.equal(await rows.count(), 2)
  await rows.filter({ hasText: '001' }).click()
  const issue = page.locator('.field-warning')
  const current = issue.getByRole('button', { name: /This record/ })
  for (const [number, next] of [
    ['001', '002'],
    ['002', '001'],
  ]) {
    await current.filter({ hasText: number }).click()
    await page.locator('.warning-source mark').filter({ hasText: '9f9e9042' }).waitFor()
    assert.equal(await page.locator('.warning-source .source-toolbar button').count(), 1)
    await page.keyboard.press('Escape')
    await issue.getByRole('button', { name: new RegExp(next + ' ·') }).click()
  }
  await current.filter({ hasText: '001' }).waitFor()
  const path = join(examples, 'invalid/duplicate-id/calendar/findings/001-sunday/record.md')
  const original = await readFile(path, 'utf8')
  await writeFile(path, original.replace(/^- \*\*ID\*\*.*$/m, ''))
  await page.getByRole('button', { name: 'Refresh collection' }).click()
  await page.locator('.rows button').filter({ hasText: '001', hasNotText: 'Duplicate ID' }).click()
  await page.getByRole('button', { name: 'record.md · Current summary' }).click()
  const source = page.locator('.warning-source')
  assert.equal(await source.locator('mark').innerText(), '## Current summary')
  assert.match(await source.locator('.inline-issue').innerText(), /record ID/)
  const copied = await source.locator('pre').evaluate((el) => {
    const selection = window.getSelection()
    selection.selectAllChildren(el)
    const clipboardData = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }))
    selection.removeAllRanges()
    return clipboardData.getData('text/plain')
  })
  assert.equal(copied, await readFile(path, 'utf8'))
  await page.keyboard.press('Escape')
}

async function waitForCache(directory, expectedRows) {
  const path = join(directory, 'parse.sqlite')
  const deadline = Date.now() + 4500
  // The worker publishes the cache after the reader becomes visible.
  for (;;) {
    try {
      const db = new DatabaseSync(path, { readOnly: true })
      try {
        assert.equal(
          db.prepare('SELECT count(*) AS count FROM record_parse_cache').get().count,
          expectedRows,
        )
        return
      } finally {
        db.close()
      }
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

async function cacheDirectories(profile, activeOnly = false) {
  const { bindings, last } = JSON.parse(
    await readFile(join(profile, 'workspace', 'connections.json'), 'utf8'),
  )
  return bindings
    .filter(({ id }) => !activeOnly || id === last)
    .map(({ cacheKey }) => join(profile, 'records-cache', cacheKey))
}

test(
  'the collection menu keeps matching copies separate and waits for a choice after disconnect',
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'kiroku-connections-'))
    const paths = []
    for (const name of ['First', 'Second', 'Third']) {
      const path = join(home, name, 'Records')
      paths.push(path)
      await mkdir(join(path, 'project'), { recursive: true })
      await writeFile(
        join(path, 'records.json'),
        JSON.stringify({
          type: 'records',
          schemaVersion: 1,
          id: 'copies',
          projects: [{ id: 'one', name, path: 'project' }],
        }),
      )
    }
    const app = await launchApp({
      env: { ...process.env, HOME: home, KIROKU_DATA_DIR: join(home, 'profile') },
    })
    t.after(async () => {
      await app.close()
      await rm(home, { recursive: true, force: true })
    })
    await app.evaluate(({ dialog }, folders) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] })
    }, paths)
    const page = await app.firstWindow()
    page.setDefaultTimeout(4500)
    const menu = page.locator('.collection-switch')
    const open = page.getByRole('button', { name: /Open Existing Collection|打开已有集合/ })
    for (const name of ['First', 'Second', 'Third']) {
      if (name !== 'First') await menu.click()
      await openAndRecheck(open)
      await page.getByRole('heading', { name, exact: true }).waitFor()
    }
    const caches = await cacheDirectories(join(home, 'profile'))
    assert.equal(new Set(caches).size, 3)
    await Promise.all(caches.map((path) => waitForCache(path, 0)))
    const select = async (name) =>
      openAndRecheck(page.locator('.connection > button').filter({ hasText: name }))
    await menu.click()
    await select('First')
    await page.getByRole('heading', { name: 'First', exact: true }).waitFor()
    for (const name of ['First', 'Second', 'Third']) {
      await menu.click()
      await page.getByRole('button', { name: /Manage collections|管理集合/ }).click()
      await page.getByRole('button', { name: new RegExp('(Disconnect|断开连接).*' + name) }).click()
      const clear = page.locator('.clear-inbox input')
      assert.equal(await clear.isChecked(), false)
      const keys = await page.evaluate(async () => {
        const { items } = (await window.kiroku.listConnections()).data
        return items.map((item) => 'kiroku.record-inbox.v1.' + JSON.stringify(item.inboxScope))
      })
      assert.equal(new Set(keys).size, keys.length)
      await page.waitForFunction(
        (keys) => keys.every((key) => localStorage.getItem(key) !== null),
        keys,
      )
      if (name === 'First') await clear.check()
      await page.getByRole('button', { name: /^(Disconnect|断开连接)$/ }).click()
      await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
      assert.deepEqual(
        await page.evaluate((keys) => keys.map((key) => localStorage.getItem(key) !== null), keys),
        keys.map((_, index) => name !== 'First' || index !== 0),
      )
      await page
        .getByRole('button', { name: /Open Existing Collection|打开已有集合/ })
        .and(page.locator(':enabled'))
        .waitFor()
      assert.equal(existsSync(caches.shift()), false)
      assert.ok(caches.every((path) => existsSync(join(path, 'parse.sqlite'))))
      const next = name === 'First' ? 'Second' : name === 'Second' ? 'Third' : undefined
      assert.equal(await page.locator('.connection').count(), name === 'First' ? 2 : next ? 1 : 0)
      if (next) {
        await select(next)
        await page.getByRole('heading', { name: next, exact: true }).waitFor()
      }
    }
  },
)

test(
  'keeps reader state across layout changes and exposes list failures',
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'kiroku-panes-'))
    const profile = join(home, 'profile')
    const sample = join(home, 'sample')
    await cp(join(import.meta.dirname, '../../../examples/records/records'), sample, {
      recursive: true,
    })
    await mkdir(profile)
    const panes = { sidebar: 280, results: 420, collapsed: false }
    await writeFile(join(profile, 'layout.json'), JSON.stringify({ version: 1, panes }))
    const app = await launchApp({
      env: { ...process.env, HOME: home, KIROKU_DATA_DIR: profile },
    })
    t.after(async () => {
      await app.close()
      await rm(home, { recursive: true, force: true })
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(5000)
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, sample)
    await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
    await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'en' }))
    await openAndRecheck(page.getByRole('button', { name: 'Open Existing Collection' }))
    const resize = async (width) => {
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 480),
        width,
      )
      await page.waitForFunction((w) => window.innerWidth === w, width)
    }
    await resize(1200)
    const list = page.locator('.rows')
    const sidebar = page.getByRole('navigation')
    const lifecycle = page.getByRole('combobox', { name: 'Lifecycle' })
    await lifecycle.selectOption('archived')
    const filters = page.locator('.list-controls').getByRole('button', { name: /^Filters/ })
    await filters.click()
    await page.getByRole('checkbox', { name: 'Resolved', exact: true }).check()
    await filters.click()
    await lifecycle.selectOption('active')
    await page.getByText('Active records have no archive outcome.').waitFor()
    await page.getByRole('button', { name: /Inactive Resolved/ }).click()
    // Reader saves the position in its scroll listener. Let that event run
    // before changing lists and removing the listener.
    await list.evaluate(async (el) => {
      if (el.scrollTop === 40) return
      const scroll = new Promise((resolve) =>
        el.addEventListener('scroll', resolve, { once: true }),
      )
      el.scrollTop = 40
      if (el.scrollTop !== 40) throw new Error('Expected a scrollable list')
      await scroll
    })
    await sidebar.getByRole('button', { name: /Findings/ }).click()
    await sidebar.getByRole('button', { name: /Records/ }).click()
    assert.equal(await list.evaluate((el) => el.scrollTop), 40)
    await list.locator('button').first().click()
    const focus = page.locator('.focus-toggle')
    await focus.waitFor()
    const top = await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    assert.ok(top > 0)
    await focus.click()
    await list.waitFor({ state: 'hidden' })
    await page.locator('.toolbar-path').filter({ hasText: 'calendar' }).waitFor()
    await focus.click()
    await list.waitFor()
    assert.equal(await list.evaluate((el) => el.scrollTop), top)
    // Explorations starts with the same record as Records. Findings selects a different one.
    for (const folder of [/Explorations/, /Findings/]) {
      await sidebar.getByRole('button', { name: folder }).click()
      await list.locator('button').first().click()
      await sidebar.getByRole('button', { name: /Records/ }).click()
      assert.equal(await list.locator('button').first().getAttribute('aria-current'), 'true')
      assert.equal(await list.evaluate((el) => el.scrollTop), top)
    }
    const divider = page.getByRole('separator', { name: 'Results width' })
    await resize(900)
    await divider.and(page.locator('[aria-valuenow="220"]')).waitFor()
    assert.equal(await list.evaluate((el) => el.parentElement.offsetWidth), 220)
    await divider.press('ArrowRight')
    await resize(1200)
    await divider.and(page.locator('[aria-valuenow="420"]')).waitFor()
    assert.equal(await list.evaluate((el) => el.parentElement.offsetWidth), 420)
    assert.deepEqual(await page.evaluate(() => window.kiroku.getLayout()), {
      status: 'ok',
      data: panes,
    })
    await resize(600)
    const toolbar = page.locator('.toolbar')
    const pin = toolbar.getByRole('button', { name: 'Pin', exact: true })
    const unpin = toolbar.getByRole('button', { name: 'Unpin', exact: true })
    await pin.click()
    await unpin.waitFor()
    await page.getByRole('button', { name: 'Results', exact: true }).click()
    const focused = list.locator('button:focus')
    await focused.waitFor()
    assert.equal(await unpin.or(pin).count(), 0)
    assert.ok(
      await focused.evaluate((row) => {
        const bounds = row.parentElement.getBoundingClientRect()
        const rect = row.getBoundingClientRect()
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom
      }),
    )
    assert.equal(await list.locator('button').first().getAttribute('aria-current'), 'true')
    // Full-width rows wrap less. The old offset is now past the end of the list.
    const remaining = await list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
    assert.ok(Math.abs(remaining) <= 1, 'Results must stay at the bottom')
    await page.keyboard.press('Escape')
    await list.waitFor({ state: 'hidden' })
    await page.locator('.back-results').click()
    await page.getByRole('button', { name: 'Type', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Finding', exact: true }).check()
    await list.locator('[aria-current=true]').waitFor({ state: 'detached' })
    assert.ok(await list.isVisible())
    assert.equal(await unpin.or(pin).count(), 0)
    await page.keyboard.press('Escape')
    await unpin.click()
    await pin.waitFor()
    await toolbar.getByRole('button', { name: 'First result' }).click()
    await page.locator('.toolbar').getByText('1 of 3', { exact: true }).waitFor()
    assert.equal(await page.locator('.list-mismatch').count(), 0)
    // Only the refreshed list fails. Keep the active selection and real refresh path.
    await app.evaluate(({ BrowserWindow }) => {
      const ipc = BrowserWindow.getAllWindows()[0].webContents.ipc
      ipc.removeHandler('kiroku:list-records')
      ipc.handle('kiroku:list-records', () => ({ status: 'error', error: { code: 'STALE_VIEW' } }))
    })
    await page.getByRole('button', { name: 'Refresh collection' }).click()
    await page.getByRole('alert').filter({ hasText: 'Cannot read records' }).waitFor()
  },
)

registerGitHub()
registerEvidenceCopy(launchApp, false)

test('opens each Home action at its own source line even with identical text', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-home-'))
  const sample = join(home, 'sample')
  await cp(join(import.meta.dirname, '../../../examples/records/records'), sample, {
    recursive: true,
  })
  const file = join(sample, 'calendar/findings/002-lost-scroll-position/record.md')
  const original = await readFile(file, 'utf8')
  const lines = original.split('\n')
  const index = lines.findIndex((line) => line.startsWith('- **Next action** `now`'))
  assert.ok(index >= 0)
  lines.splice(index, 0, lines[index])
  lines.splice(
    index + 2,
    0,
    ...['Third', 'Fourth', 'Fifth'].map(
      (name) => '- **Next action** `now` ' + name + ' instruction.',
    ),
  )
  await writeFile(file, lines.join('\n'))
  const app = await launchApp({
    env: { ...process.env, HOME: home, KIROKU_DATA_DIR: join(home, 'profile') },
  })
  t.after(async () => {
    await app.close()
    await rm(home, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, sample)
  await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
  await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'en' }))
  await page.getByRole('button', { name: 'Open Existing Collection' }).click()
  for (const step of [1, 0]) {
    await page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click()
    await page.getByRole('button', { name: 'Next actions', exact: true }).click()
    const row = page.locator('.home-row').filter({ hasText: 'Capture the order' })
    const expand = row.locator('[aria-expanded]')
    if ((await expand.getAttribute('aria-expanded')) === 'false') await expand.click()
    await row.locator('.home-step').nth(step).click()
    const line = index + step + 1
    const target = page.locator(`article [data-passage][data-line="${line}"]`)
    await expect(target.filter({ hasText: 'Capture the order', visible: true })).toBeInViewport({
      ratio: 1,
    })
    await expect(page.locator('article [data-passage]')).toHaveCount(1)
    assert.equal(await page.getByRole('button', { name: 'Close project matches' }).count(), 0)
  }
  await page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click()
  const view = page.locator('.home-view:visible')
  await view.getByRole('searchbox').fill('Fifth instruction')
  await view.locator('[aria-expanded=false]').click()
  await view.locator('.home-title').press('Enter')
  await page.locator('article [data-passage]').filter({ hasText: 'Fifth instruction' }).waitFor()
  await page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click()
  await view.locator('.home-title').press('Space')
  const preview = page.getByRole('dialog')
  await preview.locator('.preview-passage').filter({ hasText: 'Fifth instruction' }).waitFor()
  await page.keyboard.press('Enter')
  await page.locator('article [data-passage]').filter({ hasText: 'Fifth instruction' }).waitFor()
  const summary = page.locator('.next-action p')
  assert.match(await summary.nth(3).innerText(), /Fifth instruction/)
  const overview = page
    .getByRole('navigation')
    .getByRole('button', { name: 'Overview', exact: true })
  await overview.click()
  const group = page.locator('.overview-group')
  await group
    .filter({ hasText: 'Needs attention' })
    .locator('.home-row')
    .filter({ hasText: '002' })
    .locator('.home-preview')
    .click()
  await preview.getByRole('button', { name: 'Open record' }).click()
  const attempts = page.locator('.checks .attempt:visible')
  await attempts.nth(1).waitFor()
  assert.equal(await attempts.count(), 2)
  assert.match(await attempts.first().innerText(), /intermittent-reset/)
  await overview.click()
  await group
    .filter({ hasText: 'Next actions' })
    .getByText(/Capture the order/)
    .click()
  await page.locator('article [data-passage]').filter({ hasText: 'Capture the order' }).waitFor()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await attempts.nth(1).waitFor()
  await page.getByRole('button', { name: 'Forward', exact: true }).click()
  await page
    .locator('[data-original] [data-line]')
    .filter({ hasText: 'Capture the order' })
    .first()
    .waitFor()
  assert.equal(await attempts.count(), 0)
})

test('opens each project excerpt and finds visible matches in the record', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-search-'))
  const sample = join(home, 'sample')
  await cp(join(import.meta.dirname, '../../../examples/records/records'), sample, {
    recursive: true,
  })
  const file = join(sample, 'calendar/findings/002-lost-scroll-position/record.md')
  const table = '\n| A | B |\n| --- | --- |\n| eastbound | westbound |\n'
  const code = '\n~~~\nfirststop\n' + 'line\n'.repeat(200) + 'laststop\n~~~\n'
  await writeFile(file, table + code, { flag: 'a' })
  const app = await launchApp({
    env: { ...process.env, HOME: home, KIROKU_DATA_DIR: join(home, 'profile') },
  })
  t.after(async () => {
    await app.close()
    await rm(home, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, sample)
  await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
  await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'en' }))
  await page.getByRole('button', { name: 'Open Existing Collection' }).click()
  const sidebar = page.getByRole('navigation')
  await sidebar.getByRole('button', { name: /Findings/ }).click()
  await page.locator('.rows button').filter({ hasText: '003' }).click()
  await sidebar.getByRole('button', { name: /Records/ }).click()
  const query = page.getByLabel('Search records')
  const excerpts = page.locator('.excerpts button')
  await query.fill('resize')
  const resize = excerpts.filter({ hasText: 'Next action' })
  await resize.click()
  const passage = page.locator('article [data-passage]')
  await passage.filter({ hasText: 'resize' }).waitFor()
  await page.getByRole('button', { name: 'Close project matches' }).click()
  await page.locator('article').evaluate((el) => {
    el.scrollTop = 0
  })
  await resize.click()
  await page.getByRole('button', { name: 'Close project matches' }).waitFor()
  await page.waitForFunction(() => document.querySelector('article').scrollTop > 0)
  await sidebar.getByRole('button', { name: /Findings/ }).click()
  await page.locator('article .prose h1').filter({ hasText: 'train booking' }).waitFor()
  assert.equal(await passage.count(), 0)
  await sidebar.getByRole('button', { name: /Records/ }).click()
  await query.fill('eastbound westbound')
  for (const term of ['eastbound', 'westbound']) {
    await excerpts.filter({ hasText: term }).click()
    await page.locator('td[data-passage]').filter({ hasText: term }).waitFor()
    await page.waitForFunction(
      (word) =>
        CSS.highlights.get('kiroku-project-current')?.values().next().value?.toString() === word,
      term,
    )
  }
  await page.keyboard.press('Meta+f')
  const find = page.getByRole('searchbox', { name: 'Find in record' })
  await find.fill('returning')
  await page.locator('.decisions[open]').waitFor()
  await page.waitForFunction(() => {
    const range = CSS.highlights.get('kiroku-current')?.values().next().value
    return range?.toString() === 'returning' && range.getClientRects().length > 0
  })
  assert.equal(await query.inputValue(), 'eastbound westbound')
  await query.fill('laststop firststop')
  await excerpts.filter({ hasText: 'laststop' }).click()
  assert.equal(await find.inputValue(), 'returning')
  await page.waitForFunction(() => {
    const range = CSS.highlights.get('kiroku-project-current')?.values().next().value
    const article = document.querySelector('article')
    const rect = range?.getBoundingClientRect()
    return (
      range?.toString() === 'laststop' &&
      rect.top >= article.querySelector('header').getBoundingClientRect().bottom &&
      rect.bottom <= article.getBoundingClientRect().bottom
    )
  })
  await query.fill('train')
  await excerpts.filter({ hasText: 'wide window' }).click()
  const project = page.getByRole('search', { name: 'Project search matches' })
  await project.getByText('2 / 3').waitFor()
  await project.getByRole('button', { name: 'Next match' }).click()
  await project.getByText('3 / 3').waitFor()
  assert.equal(await find.inputValue(), 'returning')
})

test('restores a visit but follows an explicit citation again from its heading', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-visits-'))
  const sample = join(home, 'sample')
  let app
  t.after(async () => {
    await app?.close()
    await rm(home, { recursive: true, force: true })
  })
  await cp(join(import.meta.dirname, '../../../examples/records/records'), sample, {
    recursive: true,
  })
  const travel = join(sample, 'calendar/evidence/travel/README.md')
  await writeFile(travel, '\n\nLonger example.\n'.repeat(100), { flag: 'a' })
  app = await launchApp({
    env: { ...process.env, HOME: home, KIROKU_DATA_DIR: join(home, 'profile') },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  await app.evaluate(({ dialog, BrowserWindow }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    BrowserWindow.getAllWindows()[0].setContentSize(1350, 720)
  }, sample)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
  await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'en' }))
  await openAndRecheck(button('Open Existing Collection'))
  const row = (number) => page.locator('.rows button[aria-current]').filter({ hasText: number })
  const article = page.locator('article[data-find-record]')
  const replay = article.locator('.prose button').filter({ hasText: 'booking replay' }).last()
  const heading = page.locator('.document h2[data-cited]').filter({ hasText: 'Booking replay' })
  const entries = page.locator('#reading-history button')
  await row('003').click()
  await replay.scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelector('article').scrollTop > 0)
  const top = await article.evaluate((el) => el.scrollTop)
  await replay.click()
  await heading.waitFor()
  await page.locator('.document').evaluate((el) => {
    el.scrollTop = 600
  })
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /Findings/ })
    .click()
  await row('003').click()
  await article.waitFor()
  await button('Reading history').click()
  assert.equal(await entries.count(), 2)
  assert.equal(await entries.last().locator('small').innerText(), 'Booking replay')
  await entries.last().click()
  await heading.waitFor()
  assert.equal(await page.locator('.document').evaluate((el) => el.scrollTop), 600)
  await button('Record').click()
  assert.equal(await article.evaluate((el) => el.scrollTop), top)
  await replay.click()
  await heading.waitFor()
  assert.ok(
    await heading.evaluate(
      (el) => el.getBoundingClientRect().top >= el.closest('.document').getBoundingClientRect().top,
    ),
  )
  await row('002').click()
  await article.locator('.prose h1').filter({ hasText: 'agenda' }).waitFor()
  await button('Back').click()
  await heading.waitFor()
  await page.locator('.focus-toggle').click()
  await button('Record').click()
  assert.ok((await article.locator('details.record-chapter').count()) > 0)
  assert.equal(await article.locator('details.record-chapter:not([open])').count(), 0)
  await page.locator('.focus-toggle').click()

  await button('Forward').click()
  await article.getByRole('button', { name: 'Verification', exact: true }).click()
  await article.locator('.checks[open]').waitFor()
  await page.locator('.focus-toggle').click()
  await button('Back').click()
  await replay.waitFor()
  await button('Forward').click()
  await article.locator('.prose h1').filter({ hasText: 'agenda' }).waitFor()
  await page.locator('.focus-toggle').click()
  await article.locator('.checks[open]').waitFor()
})

for (const language of ['English', '简体中文']) {
  test(
    `keeps separate evidence headings for repeated visits in ${language}`,
    { timeout: 35000 },
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), 'kiroku-visits-'))
      let app
      t.after(async () => {
        await app?.close()
        await rm(home, { recursive: true, force: true })
      })
      const root = join(home, 'records')
      await cp(join(import.meta.dirname, '../../../examples/records/records'), root, {
        recursive: true,
      })
      app = await launchApp({
        env: { ...process.env, HOME: home, PATH: home, KIROKU_DATA_DIR: join(home, 'profile') },
      })
      await app.evaluate(({ dialog, BrowserWindow }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
        BrowserWindow.getAllWindows()[0].setContentSize(1250, 730)
      }, root)
      const page = await app.firstWindow()
      page.setDefaultTimeout(5000)
      const narrow = language === 'English'
      const button = (name) => page.getByRole('button', { name, exact: true })
      const mark = (name) =>
        page.locator('.evidence-pane h2[data-cited]').filter({ hasText: name }).waitFor()
      const menu = button(/^(Reading history|阅读历史)$/)
      const entries = page.locator('#reading-history button')
      await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
      await button(/Settings|设置/).click()
      await page.getByRole('combobox', { name: /^(Language|语言)$/ }).click()
      await page.getByRole('option', { name: language, exact: true }).click()
      await page.keyboard.press('Escape')
      await button(/Open Existing Collection|打开已有集合/).click()
      await page.locator('.project-query').fill('train')
      const rows = page.locator('.rows button[aria-current]')
      await rows.nth(1).click()
      await page
        .locator('article')
        .getByRole('button', { name: /^(Verification|验证)$/ })
        .click()
      await page.locator('.case-row').last().click()
      const retry = page.locator('.attempt').last().locator('.inspect')
      await retry.click()
      await page.locator('.held-elsewhere button').filter({ hasText: 'Review note' }).click()
      await mark('Review note')
      if (narrow) {
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].setContentSize(605, 730),
        )
        await button('Previous result').click()
      } else {
        await rows.first().hover()
        await page.locator('.record-peek').waitFor()
        await rows.first().focus()
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('ArrowUp')
        await page.keyboard.press('Escape')
        await mark('Review note')
        await rows.first().press('Enter')
      }
      await page
        .locator('article button:visible')
        .filter({ hasText: 'travel notes' })
        .first()
        .click()
      await mark('Booking replay')
      if (narrow) await button('Next result').click()
      else await rows.last().click()
      await page
        .locator('article button:visible')
        .filter({ hasText: 'Preview B, compact retry' })
        .first()
        .click()
      await mark('Compact retry')
      for (const [direction, heading] of [
        [/^(Back|后退)$/, 'Booking replay'],
        [/^(Back|后退)$/, 'Review note'],
        [/^(Forward|前进)$/, 'Booking replay'],
        [/^(Forward|前进)$/, 'Compact retry'],
      ]) {
        await button(direction).click()
        await mark(heading)
      }
      await menu.click()
      assert.deepEqual(await entries.locator('small').allTextContents(), [
        'Compact retry',
        'Booking replay',
        'Review note',
      ])
      assert.equal(await entries.first().getAttribute('aria-current'), 'true')
      await entries.last().click()
      await mark('Review note')
      await button(/^(Record|记录)$/).click()
      await page
        .getByRole('tab', { selected: true })
        .filter({ hasText: 'Preview B, compact retry' })
        .waitFor()
      await menu.click()
      assert.equal(await entries.count(), 3)
      assert.equal(await entries.last().getAttribute('aria-current'), 'true')
      await entries.first().click()
      await mark('Compact retry')
      if (narrow) {
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].setContentSize(1250, 730),
        )
        await menu.click()
        await entries.last().click()
        await page
          .locator('.view-tabs')
          .getByRole('button', { name: 'Evidence', exact: true })
          .click()
        await mark('Review note')
        await checkResumeWork(page, app, root)
      }
    },
  )
}
