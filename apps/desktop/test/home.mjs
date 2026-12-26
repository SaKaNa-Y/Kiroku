import assert from 'node:assert/strict'

export async function checkHome(page) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Home').click()
  const home = page.locator('.home-view:visible')
  const search = home.getByRole('searchbox')
  await search.fill('002')
  await home.locator('.home-row').getByText(/002/).waitFor()
  await button('Next actions').click()
  assert.equal(await search.inputValue(), '')
  await search.fill('resize')
  await home.getByText(/resize and scroll/).waitFor()
  assert.equal(await home.locator('.home-row').count(), 1)
  await button('Needs attention').click()
  assert.equal(await search.inputValue(), '002')
  await page.locator('.home-directory .project-row').click()
  await button('Records 6').waitFor()
  await button('Archived 2').waitFor()
  await page
    .locator('.overview-group')
    .getByText(/resize and scroll/)
    .waitFor()
  assert.equal(await page.locator('.overview-group').count(), 3)
  await button('Records 6').click()
  await page.locator('.rows button').first().waitFor()
}
