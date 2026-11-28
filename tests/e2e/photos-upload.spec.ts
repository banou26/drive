// Uploading from Photos files each picture straight in Photos, and places it in the timeline on the day it was
// taken, which for a camera JPEG is its EXIF date and not the day it was uploaded.
import type { Page } from '@playwright/test'

import { diskFile, expect, fake, newFolder, row, rowMenu, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'
import { BLUE, drawn, exifJpeg, GREEN, photos, RED, thumbWidth, tile, uploadColours } from './photo-helpers'

const rail = (page: Page, label: string) =>
  page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).click()

test('photos uploaded from Photos land on the day they were taken, get thumbnails, and sit flat in Photos', async ({ page }) => {
  await shell(page, '/photos')
  await uploadColours(page, [['camera.jpg', await exifJpeg(page), new Date('2026-01-02T03:04:05Z')]])
  expect(await drawn(page)).toEqual([
    RED.day, RED.name,
    GREEN.day, GREEN.name,
    BLUE.day, BLUE.name,
    'Jul 14, 2021', 'camera.jpg',
  ])
  expect(await thumbWidth(page, RED.name)).toBe(RED.width)
  expect(await thumbWidth(page, GREEN.name)).toBe(GREEN.width)
  expect(await thumbWidth(page, 'camera.jpg')).toBe(64)

  await rail(page, 'Files')
  await row(page, 'Photos').dblclick()
  for (const name of [RED.name, GREEN.name, BLUE.name, 'camera.jpg']) await expect(row(page, name)).toBeVisible()
  await expect(page.getByRole('row')).toHaveCount(5)
})

test('the same photo uploaded again is already uploaded: no new tile and no new stored object', async ({ page }) => {
  await shell(page, '/photos')
  await uploadColours(page)
  await thumbWidth(page, RED.name)
  const objects = (await fake(page, 'objectUrls')).length

  await upload(page, [diskFile(RED.name, png(RED.width, 30, [200, 0, 0]), RED.when)])
  await expect(uploadRow(page, RED.name).last()).toContainText('Already uploaded', { timeout: 20_000 })
  await expect(page.getByRole('gridcell')).toHaveCount(3)
  expect((await fake(page, 'objectUrls')).length).toBe(objects)
})

test('Photos shows only media inside a root Photos folder, in timeline, favorites and search', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('outside.png', png(24, 24, [180, 40, 40]), RED.when)])
  await expect(uploadRow(page, 'outside.png')).toContainText('Done', { timeout: 20_000 })
  await rowMenu(page, 'outside.png', 'Star')

  await newFolder(page, 'Docs')
  await row(page, 'Docs').dblclick()
  await upload(page, [diskFile('docs.png', png(28, 24, [40, 180, 40]), GREEN.when)])
  await expect(uploadRow(page, 'docs.png')).toContainText('Done', { timeout: 20_000 })

  await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Files', exact: true }).click()
  await newFolder(page, 'Photos')
  await row(page, 'Photos').dblclick()
  await upload(page, [diskFile('gallery.png', png(32, 24, [40, 40, 180]), RED.when)])
  await expect(uploadRow(page, 'gallery.png')).toContainText('Done', { timeout: 20_000 })
  await newFolder(page, '2025')
  await row(page, '2025').dblclick()
  await upload(page, [diskFile('nested.png', png(36, 24, [120, 120, 40]), GREEN.when)])
  await expect(uploadRow(page, 'nested.png')).toContainText('Done', { timeout: 20_000 })

  await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Files', exact: true }).click()
  await newFolder(page, 'photos')
  await row(page, 'photos').dblclick()
  await upload(page, [diskFile('lower.png', png(40, 24, [40, 120, 120]), BLUE.when)])
  await expect(uploadRow(page, 'lower.png')).toContainText('Done', { timeout: 20_000 })

  await rail(page, 'Photos')
  await expect(tile(page, 'gallery.png')).toBeVisible()
  await expect(tile(page, 'nested.png')).toBeVisible()
  await expect(tile(page, 'lower.png')).toBeVisible()
  await expect(page.getByRole('gridcell')).toHaveCount(3)
  await expect(tile(page, 'outside.png')).toHaveCount(0)
  await expect(tile(page, 'docs.png')).toHaveCount(0)

  await page.getByRole('navigation', { name: 'Filter' }).getByRole('link', { name: 'Favorites' }).click()
  await expect(photos(page)).toContainText('Nothing found')
  await expect(tile(page, 'outside.png')).toHaveCount(0)

  await page.getByRole('searchbox', { name: 'Search' }).fill('outside')
  await expect(photos(page)).toContainText('Nothing found')
  await expect(tile(page, 'outside.png')).toHaveCount(0)
})
