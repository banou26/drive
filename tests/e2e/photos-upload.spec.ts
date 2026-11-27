// Uploading from Photos files each picture straight in Photos, and places it in the timeline on the day it was
// taken, which for a camera JPEG is its EXIF date and not the day it was uploaded.
import type { Page } from '@playwright/test'

import { diskFile, expect, fake, row, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'
import { BLUE, drawn, exifJpeg, GREEN, RED, thumbWidth, uploadColours } from './photo-helpers'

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
