// A library of 20,000 files draws a window of rows, so the page stays fast however many files an account holds.
import { expect, fake, grid, row, shell, test } from './fixture'

test('20,000 files list as one grid with a small window of rows', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', 20_000)
  await page.reload()
  await expect(grid(page)).toHaveAttribute('aria-rowcount', '20001', { timeout: 30_000 })
  expect(await grid(page).locator('[role="rowgroup"] [role="row"]').count()).toBeLessThan(80)

  await grid(page).evaluate(element => {
    element.scrollTop = element.scrollHeight
  }, undefined, { timeout: 10_000 })
  await expect(row(page, 'file-20000.txt')).toBeVisible()
  expect(await grid(page).locator('[role="rowgroup"] [role="row"]').count()).toBeLessThan(80)

  await page.getByRole('searchbox', { name: 'Search' }).fill('file-12345')
  await expect(grid(page)).toHaveAttribute('aria-rowcount', '2')
  await expect(row(page, 'file-12345.txt')).toBeVisible()
})
