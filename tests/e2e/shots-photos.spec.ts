// Screenshots of the Photos screens for a design review, in both themes and at desktop and phone width. Runs only on request.
import type { Page } from '@playwright/test'

import { expect, fake, shell, test, within } from './fixture'
import { daysFrom, tile } from './photo-helpers'

const OUT = process.env.DRIVE_SHOTS ?? ''

test.skip(OUT === '', 'set DRIVE_SHOTS to a directory to take screenshots')

const shoot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled', timeout: 10_000 })

const go = async (page: Page, label: string) => {
  const menu = page.getByRole('button', { name: 'Menu' })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).last().click()
}

const loaded = (page: Page, count = 4) =>
  expect.poll(() => page.locator('[role="gridcell"] img').evaluateAll(images =>
    (images as HTMLImageElement[]).filter(image => image.naturalWidth > 0).length), { timeout: 20_000 }).toBeGreaterThanOrEqual(count)

const album = async (page: Page, names: string[], title: string) => {
  for (const [index, name] of names.entries()) {
    if (index === 0) await tile(page, name).getByRole('checkbox').click()
    else await tile(page, name).click()
  }
  await page.getByRole('button', { name: 'Add to album' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add to album' })
  await dialog.getByRole('textbox', { name: 'New album' }).fill(title)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toHaveCount(0)
}

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[1280, 800], [390, 800]] as const) {
    test(`photos screens in ${theme} at ${width}`, async ({ page }) => {
      test.setTimeout(150_000)
      const tag = `${theme}-${width}`
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      await shell(page, '/?site=photos')
      const today = await within(page.evaluate(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)), 'today')
      await fake(page, 'seedPhotos', 600, { days: [...daysFrom(today, 4), ...daysFrom('2025-10-18', 220).filter((_, index) => index % 3 === 0)], originals: 6 })
      await shell(page, '/photos')
      await loaded(page)
      await shoot(page, `photos-timeline-${tag}`)

      await album(page, ['photo-00002.png', 'photo-00003.png', 'photo-00004.png'], 'Kyoto weekend')
      await album(page, ['photo-00006.png', 'photo-00007.png'], 'Family')
      await tile(page, 'photo-00001.png').getByRole('checkbox').click()
      await tile(page, 'photo-00003.png').click()
      await tile(page, 'photo-00005.png').click()
      await shoot(page, `photos-selection-${tag}`)
      await page.getByRole('button', { name: 'Add to album' }).click()
      await expect(page.getByRole('dialog', { name: 'Add to album' })).toBeVisible()
      await shoot(page, `photos-add-to-album-${tag}`)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Clear selection' }).click()

      const slider = page.getByRole('slider', { name: 'Timeline' })
      const box = await slider.boundingBox()
      await slider.hover({ position: { x: 20, y: (box?.height ?? 400) * 0.6 } })
      await expect(page.getByRole('status')).toBeVisible()
      await shoot(page, `photos-scrubber-${tag}`)
      await page.mouse.move(10, 300)

      await tile(page, 'photo-00001.png').click()
      const lightbox = page.getByRole('dialog', { name: 'photo-00001.png' })
      await expect.poll(() => lightbox.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0)
      await lightbox.getByRole('button', { name: 'Info' }).click()
      await expect(lightbox.getByRole('complementary', { name: 'Info' })).toBeVisible()
      await shoot(page, `photos-lightbox-info-${tag}`)
      await page.keyboard.press('Escape')

      await go(page, 'Albums')
      await expect.poll(() => page.getByRole('list', { name: 'Albums' }).locator('img').evaluateAll(images =>
        (images as HTMLImageElement[]).filter(image => image.naturalWidth > 0).length), { timeout: 20_000 }).toBe(2)
      await shoot(page, `albums-${tag}`)
      await page.getByRole('link', { name: /Kyoto weekend/ }).click()
      await loaded(page, 3)
      await shoot(page, `album-page-${tag}`)

      const menu = page.getByRole('button', { name: 'Menu' })
      if (await menu.isVisible()) await menu.click()
      await expect(page.getByRole('navigation', { name: 'Sections' }).last()).toBeVisible()
      await shoot(page, `photos-site-rail-${tag}`)
    })
  }
}
