// In grid view a file whose content has a thumbnail shows it in place of its icon. The grid draws only
// nearby rows and releases a picture when it scrolls out of that window.
import type { Page } from '@playwright/test'

import { diskFile, expect, fake, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'

const card = (page: Page, name: string) => page.getByRole('gridcell', { name, exact: true })

/** The natural width of the picture in `name`'s card, or 0 while it has none. */
const pictureWidth = (page: Page, name: string) =>
  card(page, name).locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth, undefined, { timeout: 1_000 }).catch(() => 0)

test('a picture\'s card shows its thumbnail in grid view, and a text file keeps its icon', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('red.png', png(40, 30, [200, 0, 0])), diskFile('notes.txt', 'packing list')])
  for (const name of ['red.png', 'notes.txt']) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
  await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Grid view', exact: true }).click()

  await expect.poll(() => pictureWidth(page, 'red.png'), { timeout: 20_000 }).toBe(40)
  await expect(card(page, 'notes.txt')).toBeVisible()
  await expect(card(page, 'notes.txt').locator('img')).toHaveCount(0)
})

/** The first card whose top is below the grid's visible area by at most `within` px, which nobody has scrolled to. */
const justBelow = (page: Page, within: number) =>
  page.getByRole('grid', { name: 'Files' }).evaluate((grid, px) => {
    const bottom = grid.getBoundingClientRect().bottom
    const below = [...grid.querySelectorAll('[role="gridcell"]')].find(cell => {
      const top = cell.getBoundingClientRect().top
      return top > bottom && top < bottom + px
    })
    return below?.getAttribute('aria-label') ?? null
  }, within)

test('a picture loads a little before the grid scrolls to it, and one far behind lets go of its picture', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  await shell(page)
  await fake(page, 'seedPhotos', 120, { days: ['2025-06-02', '2025-06-01'] })
  await shell(page)
  await page.getByRole('button', { name: 'Grid view', exact: true }).click()
  await card(page, 'Photos').dblclick()

  await expect.poll(() => pictureWidth(page, 'photo-00001.png'), { timeout: 20_000 }).toBeGreaterThan(0)
  const ahead = await justBelow(page, 300)
  expect(ahead).not.toBeNull()
  await expect.poll(() => pictureWidth(page, ahead ?? ''), { timeout: 20_000 }).toBeGreaterThan(0)
  const last = card(page, 'photo-00120.png')
  await expect(last).toHaveCount(0)

  await page.getByRole('grid').evaluate(grid => {
    grid.scrollTop = grid.scrollHeight
  })
  await expect.poll(() => pictureWidth(page, 'photo-00120.png'), { timeout: 20_000 }).toBeGreaterThan(0)
  await expect(card(page, 'photo-00001.png').locator('img')).toHaveCount(0, { timeout: 20_000 })
  await expect(card(page, 'photo-00001.png')).toHaveCount(0)
  await page.getByRole('grid').evaluate(grid => {
    grid.scrollTop = 0
  })
  await expect.poll(() => pictureWidth(page, 'photo-00001.png'), { timeout: 20_000 }).toBeGreaterThan(0)
})
