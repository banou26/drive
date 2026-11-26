// Picking photos acts on exactly what was picked, in the timeline's order, and an album only ever names photos: changing
// or deleting it never touches the photos themselves.
import type { Page } from '@playwright/test'

import { expect, shell, test, within } from './fixture'
import { BLUE, dayHeader, GREEN, photos, RED, seeded, thumbWidth, tile, uploadColours } from './photo-helpers'

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })

const go = (page: Page, label: string) =>
  page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).click()

const albums = (page: Page) => page.getByRole('list', { name: 'Albums' })

const cover = (page: Page, name: string) =>
  albums(page).getByRole('listitem').filter({ hasText: name }).locator('img')

const coverWidth = async (page: Page, name: string) => {
  await expect.poll(() => cover(page, name).evaluate((image: HTMLImageElement) => image.naturalWidth).catch(() => 0), { timeout: 20_000 }).toBeGreaterThan(0)
  return cover(page, name).evaluate((image: HTMLImageElement) => image.naturalWidth)
}

const names = (page: Page) => page.getByRole('gridcell').evaluateAll(cells => cells.map(cell => cell.getAttribute('aria-label')))

test('a check, a shift click range and a day\'s check select; Favorite then the filter; Move to trash', async ({ page }) => {
  await seeded(page, 12, { days: ['2025-06-03', '2025-06-02', '2025-06-01'] })
  await tile(page, 'photo-00002.png').getByRole('checkbox').click()
  await expect(bar(page)).toContainText('1 selected')
  await tile(page, 'photo-00004.png').click({ modifiers: ['Shift'] })
  await expect(bar(page)).toContainText('3 selected')
  await dayHeader(page, 'Jun 1, 2025').getByRole('checkbox').click()
  await expect(bar(page)).toContainText('7 selected')
  await dayHeader(page, 'Jun 1, 2025').getByRole('checkbox').click()
  await expect(bar(page)).toContainText('3 selected')
  await dayHeader(page, 'Jun 1, 2025').getByRole('checkbox').click()
  await within(photos(page).evaluate(element => {
    element.scrollTop = 0
  }), 'scroll to the top')
  await tile(page, 'photo-00001.png').click()
  await tile(page, 'photo-00001.png').click()
  await expect(bar(page)).toContainText('7 selected')

  await bar(page).getByRole('button', { name: 'Favorite' }).click()
  await expect(bar(page).getByRole('button', { name: 'Unfavorite' })).toBeVisible()
  await bar(page).getByRole('button', { name: 'Clear selection' }).click()
  await expect(tile(page, 'photo-00003.png').getByLabel('Favorite')).toBeVisible()
  await page.getByRole('navigation', { name: 'Filter' }).getByRole('link', { name: 'Favorites' }).click()
  await expect(page).toHaveURL(/\/photos\?filter=favorites$/)
  await expect.poll(() => names(page)).toEqual(['photo-00002.png', 'photo-00003.png', 'photo-00004.png', 'photo-00009.png', 'photo-00010.png', 'photo-00011.png', 'photo-00012.png'])

  await expect(page.getByRole('gridcell')).toHaveCount(7)
  // The grid's key handler arms after paint, and a driver presses faster than that, so the whole attempt is retried.
  await expect(async () => {
    await photos(page).focus({ timeout: 2_000 })
    await page.keyboard.press('ControlOrMeta+a')
    await expect(bar(page)).toContainText('7 selected', { timeout: 2_000 })
  }).toPass({ timeout: 15_000 })
  await bar(page).getByRole('button', { name: 'Move to trash' }).click()
  await expect(photos(page)).toContainText('Nothing found')
  await page.getByRole('navigation', { name: 'Filter' }).getByRole('link', { name: 'All' }).click()
  await expect.poll(() => names(page)).toEqual(['photo-00001.png', 'photo-00005.png', 'photo-00006.png', 'photo-00007.png', 'photo-00008.png'])
})

test('albums: add with a new album, cover and count, the album page, cover, removal, rename and delete', async ({ page }) => {
  test.setTimeout(90_000)
  await shell(page, '/photos')
  await uploadColours(page)
  for (const colour of [RED, GREEN, BLUE]) expect(await thumbWidth(page, colour.name)).toBe(colour.width)

  await tile(page, RED.name).getByRole('checkbox').click()
  await tile(page, GREEN.name).click()
  await bar(page).getByRole('button', { name: 'Add to album' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add to album' })
  await dialog.getByRole('textbox', { name: 'New album' }).fill('Trip')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(bar(page)).toHaveCount(0)

  await go(page, 'Albums')
  await expect(albums(page).getByRole('listitem')).toHaveCount(1)
  await expect(albums(page)).toContainText('Trip')
  await expect(albums(page)).toContainText('2 items')
  expect(await coverWidth(page, 'Trip')).toBe(GREEN.width)

  await albums(page).getByRole('link', { name: /Trip/ }).click()
  await expect(page).toHaveURL(/\/albums\/[^/]+$/)
  await expect(page.getByRole('heading', { name: 'Trip' })).toBeVisible()
  await expect.poll(() => names(page)).toEqual([GREEN.name, RED.name])
  await tile(page, RED.name).getByRole('checkbox').click()
  await bar(page).getByRole('button', { name: 'Set as cover' }).click()
  await page.getByRole('link', { name: 'Albums' }).first().click()
  expect(await coverWidth(page, 'Trip')).toBe(RED.width)

  await go(page, 'Photos')
  await tile(page, RED.name).getByRole('checkbox').click()
  await bar(page).getByRole('button', { name: 'Move to trash' }).click()
  await expect(tile(page, RED.name)).toHaveCount(0)
  await go(page, 'Albums')
  await expect(albums(page)).toContainText('1 item')
  expect(await coverWidth(page, 'Trip')).toBe(GREEN.width)

  await albums(page).getByRole('link', { name: /Trip/ }).click()
  await tile(page, GREEN.name).getByRole('checkbox').click()
  await bar(page).getByRole('button', { name: 'Remove from album' }).click()
  await expect(page.getByText('This album is empty')).toBeVisible()
  await expect(page.getByText('0 items')).toBeVisible()

  await page.getByRole('link', { name: 'Albums' }).first().click()
  await page.getByRole('button', { name: 'More for Trip' }).click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const rename = page.getByRole('dialog', { name: 'Rename album' })
  await rename.getByRole('textbox', { name: 'Name' }).fill('Holiday')
  await rename.getByRole('button', { name: 'Rename' }).click()
  await expect(albums(page)).toContainText('Holiday')
  await expect(cover(page, 'Holiday')).toHaveCount(0)

  await page.getByRole('button', { name: 'More for Holiday' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete album' })
  await expect(confirm).toContainText('The album will be deleted. Its photos are kept.')
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('No albums yet')).toBeVisible()
  await go(page, 'Photos')
  await expect.poll(() => names(page)).toEqual([GREEN.name, BLUE.name])
})
