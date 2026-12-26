// Opened from Photos the viewer is a dark lightbox that steps in the timeline's order, says what is known about the
// photo, and zooms without the arrows changing photo under the zoom.
import type { Page } from '@playwright/test'

import { expect, row, shell, test, within } from './fixture'
import { exifJpeg, GREEN, RED, thumbWidth, tile, uploadColours } from './photo-helpers'

const lightbox = (page: Page, name: string) => page.getByRole('dialog', { name })

const transform = (page: Page, name: string) =>
  within(lightbox(page, name).getByRole('img', { name }).evaluate(image => getComputedStyle(image).transform), 'transform')

const loaded = (page: Page, name: string) =>
  expect.poll(() => lightbox(page, name).getByRole('img', { name }).evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0)

test('the lightbox: dark, the timeline\'s order, Info, Show in folder, zoom held by the arrows and reset by a new photo', async ({ page }) => {
  test.setTimeout(90_000)
  await shell(page, '/photos')
  await uploadColours(page, [['camera.jpg', await exifJpeg(page), new Date('2026-01-02T03:04:05Z')]])
  await thumbWidth(page, GREEN.name)

  await tile(page, GREEN.name).click()
  await expect(lightbox(page, GREEN.name)).toBeVisible()
  expect(await within(lightbox(page, GREEN.name).evaluate(dialog => getComputedStyle(dialog).backgroundColor), 'background')).toBe('rgb(0, 0, 0)')
  await page.keyboard.press('ArrowRight')
  await expect(lightbox(page, 'blue.png')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(lightbox(page, 'camera.jpg')).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expect(lightbox(page, RED.name)).toContainText('1 of 4')

  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  const camera = lightbox(page, 'camera.jpg')
  await camera.getByRole('button', { name: 'Info' }).click()
  const info = camera.getByRole('complementary', { name: 'Info' })
  await expect(info.locator('[data-info="date"]')).toHaveText(/^Wed, Jul 14, 2021(,| at) 10:30$/)
  await expect(info.locator('[data-info="size"]')).toHaveText(/^\d+(\.\d)? K?B · 64 × 48$/)
  await expect(info.locator('[data-info="camera"]')).toHaveText('Google Pixel 8')
  await expect(info.locator('[data-info="place"]')).toHaveText('35.6812, 139.7671')
  await info.getByRole('link', { name: 'Show in folder' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/files\/[^/?]+$/)
  await expect(row(page, 'camera.jpg')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Folder path' })).toHaveText(/^Files\s*Photos$/)

  await page.goBack()
  await expect(page).toHaveURL(/\/photos$/)
  await tile(page, RED.name).click()
  await loaded(page, RED.name)
  const fit = await transform(page, RED.name)
  const image = lightbox(page, RED.name).getByRole('img', { name: RED.name })
  await image.dblclick()
  await expect.poll(() => transform(page, RED.name)).not.toBe(fit)
  await page.keyboard.press('ArrowRight')
  await expect(lightbox(page, RED.name)).toBeVisible()
  await expect(lightbox(page, RED.name)).toContainText('1 of 4')
  await lightbox(page, RED.name).getByRole('button', { name: 'Next' }).click()
  await loaded(page, GREEN.name)
  expect(await transform(page, GREEN.name)).toBe(fit)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
