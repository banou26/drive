// Screenshots of the import page for a design review, in both themes and at desktop and phone width. Runs only on request.
import type { Page } from '@playwright/test'
import type { Library, Shot } from './google-photos-helpers'

import { expect, fake } from './fixture'
import { addGoogle, makeDefault, signInGoogle } from './google-helpers'
import { importBar, importGrid, library, openLibrary, signInTo, test } from './google-photos-helpers'
import { stored, tile } from './photo-helpers'

const OUT = process.env.DRIVE_SHOTS ?? ''

test.skip(OUT === '', 'set DRIVE_SHOTS to a directory to take screenshots')

const SHAPES = [[4000, 3000], [3000, 4000], [1080, 2400], [4000, 3000], [4000, 2250], [3000, 3000]] as const

const fill = ({ add, photos }: Library) => {
  const keys = Array.from({ length: 60 }, (_, index) => {
    const [width, height] = SHAPES[index % SHAPES.length] ?? [400, 300]
    const at = new Date(Date.parse('2026-06-02T18:00:00Z') - Math.floor(index / 9) * 86_400_000 - index * 60_000)
    const video = index % 7 === 3 ? { durationMs: 42_000 + index * 1_000 } : {}
    return add({ name: `IMG_${1_000 + index}.png`, taken: at.toISOString().slice(0, 16), width, height, ...video, ...(index % 8 === 2 ? { favorite: true } : {}) } as Shot)
  })
  photos.album('Summer', keys.slice(0, 14))
  photos.album('Wedding 12/08/2019', keys.slice(10, 30))
  photos.album('A long album title that does not fit on one line of a phone', keys.slice(30, 41))
  photos.album('', keys.slice(41, 45))
}

const pictures = (page: Page, count: number) =>
  expect.poll(() => page.locator('main img').evaluateAll(images => (images as HTMLImageElement[]).filter(image => image.naturalWidth > 0).length), { timeout: 20_000 }).toBeGreaterThanOrEqual(count)

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[1280, 800], [390, 800]] as const) {
    test(`the import page in ${theme} at ${width}`, async ({ page, context }) => {
      test.setTimeout(150_000)
      const made = await library(context, { pageSize: 20 })
      fill(made)
      const { google, photos } = made
      const shoot = (name: string) => page.screenshot({ path: `${OUT}/${name}-${theme}-${width}.png`, animations: 'disabled', timeout: 10_000 })
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/photos', { timeout: 15_000 })
      await expect(page.getByRole('grid', { name: 'Photos' })).toBeVisible({ timeout: 15_000 })
      await shoot('photos-empty')
      await page.getByRole('button', { name: /^(New|Upload)$/ }).click()
      await shoot('menu')
      await page.getByRole('menuitem', { name: 'Import from Google Photos' }).click()
      await expect(page.getByRole('main').getByRole('button', { name: 'Sign in' })).toBeVisible()
      await shoot('signed-out')

      photos.state.onPicture = () => new Promise(() => {})
      await signInTo(page)
      await expect(importGrid(page)).toContainText('Jun 2')
      await shoot('library-loading')
      photos.state.onPicture = null
      await page.reload({ timeout: 15_000 })
      await pictures(page, 4)
      await shoot('library')
      await page.getByRole('button', { name: 'More' }).click()
      await shoot('more')
      await page.keyboard.press('Escape')

      await fake(page, 'hold', 'objects.put')
      for (const name of ['IMG_1000.png', 'IMG_1002.png', 'IMG_1003.png']) await tile(page, name).click()
      await shoot('selection')
      await importBar(page).getByRole('button', { name: 'Import' }).click()
      await expect(tile(page, 'IMG_1000.png, Importing')).toBeVisible()
      const uploads = page.getByRole('region', { name: 'Uploads' })
      await uploads.getByRole('button', { name: 'Collapse' }).click()
      await shoot('importing')
      await page.getByRole('button', { name: 'Select all' }).click()
      await shoot('everything')
      await page.reload({ timeout: 15_000 })
      await expect(tile(page, 'IMG_1000.png, Imported')).toBeVisible({ timeout: 20_000 })
      await pictures(page, 4)
      await uploads.getByRole('button', { name: 'Close' }).click({ timeout: 20_000 })
      await shoot('imported')

      await page.getByRole('link', { name: 'Albums', exact: true }).last().click()
      await pictures(page, 4)
      await shoot('albums')
      await page.getByRole('link', { name: /^A long album title/ }).click()
      await pictures(page, 4)
      await shoot('album')

      google.signOut()
      await page.reload({ timeout: 15_000 })
      await expect(page.getByRole('main').getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 15_000 })
      await shoot('album-signed-out')
      await openLibrary(page)
      await expect(importGrid(page)).toContainText('Jun 2')
      photos.state.statuses = Array(8).fill(503)
      await page.goto('/photos/import', { timeout: 15_000 })
      await expect(page.getByRole('main').getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 15_000 })
      await shoot('failed')

      photos.state.statuses = []
      await addGoogle(page)
      await signInGoogle(page)
      await makeDefault(page)
      await stored(page)
      await page.goto('/photos/import', { timeout: 15_000 })
      await pictures(page, 4)
      google.signOut()
      await tile(page, 'IMG_1001.png').click()
      await importBar(page).getByRole('button', { name: 'Import' }).click()
      await expect(page.getByRole('main').getByRole('button', { name: 'Sign in again' })).toBeVisible({ timeout: 15_000 })
      await shoot('storage-signed-out')
      await signInTo(page, 'Sign in again')
      google.signOut()
      photos.state.statuses = Array(4).fill(401)
      await page.getByRole('link', { name: 'Albums', exact: true }).last().click()
      await expect(page.getByRole('main').getByRole('button', { name: /Sign in|Try again/ })).toBeVisible({ timeout: 15_000 })
      await page.getByRole('link', { name: 'Photos', exact: true }).last().click()
      await expect(page.getByRole('main').getByText('Signed out of Google Photos.')).toBeVisible()
      await shoot('listed-signed-out')
    })
  }
}
