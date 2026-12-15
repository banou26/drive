// Screenshots of folder and album links for a design review: the Share dialog, the Shared section and both share
// pages, in both themes and at desktop and phone width. Runs only on request.
import type { Page } from '@playwright/test'

import { barAction, boot, expect, fake, grid, row, rowMenu, shell, test, within } from './fixture'
import { crumb, folderWith, linkDialog, listed } from './link-helpers'
import { png } from './make-media'
import { daysFrom, tile } from './photo-helpers'

const OUT = process.env.DRIVE_SHOTS ?? ''

test.skip(OUT === '', 'set DRIVE_SHOTS to a directory to take screenshots')

const shoot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled', timeout: 10_000 })

const go = async (page: Page, label: string) => {
  const menu = page.getByRole('button', { name: 'Menu' })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).last().click()
}

const loaded = (page: Page, count: number) =>
  expect.poll(() => page.locator('[role="gridcell"] img').evaluateAll(images =>
    (images as HTMLImageElement[]).filter(image => image.naturalWidth > 0).length), { timeout: 20_000 }).toBeGreaterThanOrEqual(count)

const copied = async (page: Page) => {
  await linkDialog(page).getByRole('button', { name: 'Copy' }).click({ timeout: 20_000 })
  return within(page.evaluate(() => navigator.clipboard.readText()), 'clipboard')
}

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[1280, 800], [390, 800]] as const) {
    test(`folder and album links in ${theme} at ${width}`, async ({ page, context }) => {
      test.setTimeout(180_000)
      const tag = `${theme}-${width}`
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      await shell(page)
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
      await fake(page, 'seedPhotos', 40, { days: daysFrom('2025-10-18', 6), originals: 6 })
      await shell(page)

      await folderWith(page, 'Kyoto trip', [['itinerary.txt', 'Day 1: Fushimi Inari\nDay 2: Arashiyama'], ['budget.csv', 'item,cost\nrail pass,280']])
      await folderWith(page, 'Day 1', [
        ['torii.png', png(960, 640, [190, 60, 40])],
        ['lanterns.png', png(640, 960, [230, 170, 60])],
        ['tea house.png', png(800, 800, [60, 110, 80])],
      ])
      await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()
      if (width === 390) {
        await page.getByRole('button', { name: 'Parent folders' }).click()
        await page.getByRole('menuitem', { name: 'Files', exact: true }).click()
      } else await crumb(page, 'Files').click()
      await rowMenu(page, 'Kyoto trip', 'Share')
      await expect(linkDialog(page).getByRole('button', { name: 'Create link' })).toBeVisible()
      await shoot(page, `link-dialog-new-${tag}`)
      await linkDialog(page).getByRole('button', { name: 'Create link' }).click()
      const folder = await copied(page)
      await shoot(page, `link-dialog-shared-${tag}`)
      await page.keyboard.press('Escape')

      await go(page, 'Photos')
      await tile(page, 'photo-00001.png').getByRole('checkbox').click()
      for (const index of [2, 3, 5, 8, 9, 12, 15, 16, 20]) await tile(page, `photo-${String(index).padStart(5, '0')}.png`).click()
      await barAction(page, 'Add to album')
      const add = page.getByRole('dialog', { name: 'Add to album' })
      await add.getByRole('textbox', { name: 'New album' }).fill('Autumn walks')
      await add.getByRole('button', { name: 'Create' }).click()
      await expect(add).toHaveCount(0)
      await go(page, 'Albums')
      await page.getByRole('link', { name: /Autumn walks/ }).click()
      await expect(page.getByText('10 items', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Share', exact: true }).click()
      await linkDialog(page).getByRole('button', { name: 'Create link' }).click()
      const album = await copied(page)
      await page.keyboard.press('Escape')

      await go(page, 'Shared')
      await expect(page.getByRole('grid').getByRole('row').filter({ hasText: 'Autumn walks' })).toContainText('10 items')
      await shoot(page, `shared-links-${tag}`)

      const other = await context.newPage()
      await other.setViewportSize({ width, height })
      await other.emulateMedia({ colorScheme: theme })
      await boot(other, folder)
      await listed(other).filter({ hasText: 'Day 1' }).click()
      await expect(listed(other)).toHaveText(['lanterns.png', 'tea house.png', 'torii.png'])
      await shoot(other, `link-folder-page-${tag}`)

      await boot(other, album)
      await loaded(other, 6)
      await shoot(other, `link-album-page-${tag}`)
      await tile(other, 'photo-00001.png').click()
      const lightbox = other.getByRole('dialog', { name: 'photo-00001.png' })
      await expect.poll(() => lightbox.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0)
      await shoot(other, `link-album-lightbox-${tag}`)
      await lightbox.getByRole('button', { name: 'Info' }).click()
      await expect(lightbox.getByRole('complementary', { name: 'Info' })).toBeVisible()
      await shoot(other, `link-album-info-${tag}`)
      await other.close()

      if (width === 390) {
        const bar = page.getByRole('toolbar', { name: 'Selection' })
        await go(page, 'Files')
        await row(page, 'Photos').dblclick()
        await grid(page).getByText('photo-00001.png', { exact: true }).click()
        await grid(page).getByText('photo-00002.png', { exact: true }).click({ modifiers: ['ControlOrMeta'] })
        await bar.getByRole('button', { name: 'Actions' }).click()
        await expect(page.getByRole('menu', { name: 'Actions' })).toBeVisible()
        await shoot(page, `selection-files-actions-${tag}`)
        await page.keyboard.press('Escape')
        await bar.getByRole('button', { name: 'Clear selection' }).click()
        await go(page, 'Photos')
        await tile(page, 'photo-00001.png').getByRole('checkbox').click()
        await tile(page, 'photo-00003.png').click()
        await bar.getByRole('button', { name: 'Actions' }).click()
        await expect(page.getByRole('menu', { name: 'Actions' })).toBeVisible()
        await shoot(page, `selection-photos-actions-${tag}`)
        await page.keyboard.press('Escape')
        await bar.getByRole('button', { name: 'Clear selection' }).click()
      }

      await go(page, 'Shared')
      await fake(page, 'failNext', 'objects.put', 'quota')
      await rowMenu(page, 'Kyoto trip', 'Stop sharing')
      await expect(row(page, 'Kyoto trip').getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 20_000 })
      await shoot(page, `shared-try-again-${tag}`)
    })
  }
}
