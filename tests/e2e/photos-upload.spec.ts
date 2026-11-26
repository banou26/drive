// Uploading from Photos files each picture under Photos and its year, and places it in the timeline on the day it
// was taken, which for a camera JPEG is its EXIF date and not the day it was uploaded.
import type { Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { diskFile, expect, fake, row, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'
import { BLUE, drawn, exifJpeg, GREEN, RED, thumbWidth, tile, uploadColours } from './photo-helpers'

const CLIP = readFileSync(new URL('./media/clip.mkv', import.meta.url))

const rail = (page: Page, label: string) =>
  page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).click()

test('photos uploaded from Photos land on the day they were taken, get thumbnails, and sit in Photos/<year>', async ({ page }) => {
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
  await expect(row(page, '2025')).toBeVisible()
  await expect(row(page, '2024')).toBeVisible()
  await expect(row(page, '2023')).toBeVisible()
  await row(page, '2026').dblclick()
  await expect(row(page, 'camera.jpg')).toBeVisible()
  await expect(page.getByRole('row')).toHaveCount(2)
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

test('a video shows as a tile with the film mark and plays in the player', async ({ page }) => {
  await shell(page, '/photos')
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done')
  const clip = tile(page, 'clip.mkv')
  await expect(clip.locator('svg.lucide-film')).toBeVisible()
  await clip.click()
  const video = page.getByRole('dialog', { name: 'clip.mkv' }).locator('[data-player] video')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.2)
})
