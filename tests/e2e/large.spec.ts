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

test('the card grid keeps a small window and keyboard navigation reaches the first and last file', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', 1_200)
  await shell(page)
  const cards = grid(page).getByRole('gridcell')
  await page.getByRole('button', { name: 'Grid view' }).click()
  const first = grid(page).getByRole('gridcell', { name: 'file-00001.txt', exact: true })
  const last = grid(page).getByRole('gridcell', { name: 'file-01200.txt', exact: true })
  await expect(first).toBeVisible()
  expect(await cards.count()).toBeLessThan(120)
  await grid(page).focus()
  await page.keyboard.press('End')
  await expect(last).toBeInViewport()
  await expect(last).toHaveAttribute('aria-selected', 'true')
  await expect(first).toHaveCount(0)
  await page.keyboard.press('Shift+Home')
  await expect(first).toBeInViewport()
  await expect(page.getByRole('toolbar', { name: 'Selection' })).toContainText('1200 selected')
  await page.setViewportSize({ width: 390, height: 730 })
  await page.keyboard.press('End')
  await expect(last).toBeInViewport()
  expect(await cards.count()).toBeLessThan(120)
})
