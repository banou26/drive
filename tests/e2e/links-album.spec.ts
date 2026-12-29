// An album link opens, with no account, the album's photos by day in the Photos grid and lightbox, with pictures from
// the link's own pack through the media route; nothing outside the album reaches the page, and stopping the link
// leaves none of the objects it named. The Shared section lists folder and album links beside shared files.
import type { BrowserContext, Page } from '@playwright/test'

import { boot, expect, fake, row, rowMenu, shell, test, within } from './fixture'
import { albumFromSelection, createLink, holdWrites, LINK, linkDialog, linkObjects, saved, signedOut } from './link-helpers'
import { png } from './make-media'
import { dayHeader, GREEN, RED, stored, thumbnails, thumbWidth, tile, uploadColours } from './photo-helpers'

const section = (page: Page, label: string) =>
  page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).click()

/** Uploads red, green and blue, puts green and red in the album "Colours", and opens its page. */
const colours = async (page: Page) => {
  await shell(page, '/photos')
  await uploadColours(page)
  for (const name of [GREEN.name, RED.name]) await thumbWidth(page, name)
  await tile(page, GREEN.name).getByRole('checkbox').click()
  await tile(page, RED.name).click()
  await albumFromSelection(page, 'Colours')
  await expect(page.getByText('2 items', { exact: true })).toBeVisible()
}

const shareAlbum = async (page: Page) => {
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  return createLink(page, 'album')
}

test('a new album can be shared while its first write is still pending', async ({ page }) => {
  await shell(page, '/photos')
  await uploadColours(page)
  await stored(page)
  const release = await holdWrites(page)
  await tile(page, GREEN.name).getByRole('checkbox').click()
  await albumFromSelection(page, 'Colours')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = linkDialog(page)
  await dialog.getByRole('button', { name: 'Create link' }).click()
  await expect(dialog.getByRole('button', { name: /^Preparing/ })).toBeDisabled()
  await release()
  const link = dialog.getByRole('textbox', { name: 'Link' })
  await expect(link).toHaveValue(LINK)
  await boot(page, await link.inputValue())
  await expect(page.getByRole('gridcell')).toHaveCount(1)
  await expect(tile(page, GREEN.name)).toBeVisible()
})

test('an album photo opened in another tab steps through the album and closes on it', async ({ page, context }) => {
  await colours(page)
  await stored(page)
  const album = page.url()
  await tile(page, GREEN.name).click()
  await expect(page.getByRole('dialog', { name: GREEN.name })).toContainText('1 of 2')
  const other = await context.newPage()
  await boot(other, page.url())
  const first = other.getByRole('dialog', { name: GREEN.name })
  await expect(first).toContainText('1 of 2')
  await expect(first.getByRole('button', { name: 'Previous' })).toBeDisabled()
  await first.getByRole('button', { name: 'Next', exact: true }).click()
  const last = other.getByRole('dialog', { name: RED.name })
  await expect(last).toContainText('2 of 2')
  await expect(last.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  await other.keyboard.press('Escape')
  await expect(other).toHaveURL(album)
  await expect(other.getByRole('heading', { name: 'Colours', level: 1 })).toBeVisible()
})

test('an album link shows its photos by day with their own pictures, and the lightbox steps, zooms, tells and downloads', async ({ page, context }) => {
  test.setTimeout(120_000)
  await colours(page)
  const link = await shareAlbum(page)
  const other = await signedOut(page, context)
  await boot(other, link)

  await expect(other.getByRole('heading', { name: 'Colours', level: 1 })).toBeVisible()
  await expect(other.getByText(/^2 items · /)).toBeVisible()
  await expect(dayHeader(other, GREEN.day)).toBeVisible()
  await expect(dayHeader(other, RED.day)).toBeVisible()
  await expect(other.getByRole('gridcell')).toHaveCount(2)
  await expect.poll(async () => (await thumbnails(other)).filter(each => each.width > 0).length, { timeout: 20_000 }).toBe(2)
  expect(await other.content()).not.toContain('blue.png')
  expect(await other.getByRole('checkbox').count()).toBe(0)

  await tile(other, GREEN.name).click()
  const green = other.getByRole('dialog', { name: GREEN.name })
  await expect(green).toContainText('1 of 2')
  expect(await within(green.evaluate(element => getComputedStyle(element).backgroundColor), 'background')).toBe('rgb(0, 0, 0)')
  await expect.poll(() => green.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBe(GREEN.width)
  await other.keyboard.press('ArrowRight')
  await expect(other.getByRole('dialog', { name: RED.name })).toContainText('2 of 2')
  await other.keyboard.press('ArrowLeft')
  await expect(green).toContainText('1 of 2')
  await green.getByRole('button', { name: 'Info' }).click()
  const info = green.getByRole('complementary', { name: 'Info' })
  await expect(info).toContainText('Aug 1, 2024')
  await expect(info).toContainText(`${GREEN.width} × 30`)
  const file = await saved(other, () => green.getByRole('button', { name: 'Download' }).click())
  expect(file.name).toBe(GREEN.name)
  expect(file.bytes).toEqual(png(GREEN.width, 30, [0, 160, 0]))
  await green.getByRole('img').dblclick()
  await expect(green.locator('[data-zoomed]')).toHaveCount(1)

  const sources = await within(other.locator('img').evaluateAll(images => images.map(image => image.getAttribute('src') ?? '')), 'sources')
  expect(sources.filter(source => /^(blob|data):/.test(source))).toEqual([])
})

test('stopping an album link: the link opens nothing, the Shared section drops it, the photos still open, no old object stays', async ({ page, context }) => {
  test.setTimeout(120_000)
  await colours(page)
  const link = await shareAlbum(page)
  const old = await linkObjects(page)
  expect(old).toHaveLength(4)
  await linkDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(linkDialog(page).getByRole('button', { name: 'Create link' })).toBeVisible({ timeout: 20_000 })
  await page.keyboard.press('Escape')

  const other = await context.newPage()
  await boot(other, link)
  await expect(other.getByText('This link is no longer available.')).toBeVisible()

  await tile(page, RED.name).click()
  await expect.poll(() => page.getByRole('dialog', { name: RED.name }).getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBe(RED.width)
  await page.keyboard.press('Escape')
  await section(page, 'Shared')
  await expect(page.getByText('Nothing is shared')).toBeVisible()
  const urls = await fake(page, 'objectUrls')
  for (const address of old) expect(urls).not.toContain(address)
})

test('the Shared section lists folder and album links with their counts, and copies the same link the dialog does', async ({ browserName, page, context }) => {
  test.setTimeout(120_000)
  // Firefox's configuration lets a page read what was copied, and WebKit lets none.
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await colours(page)
  const album = await shareAlbum(page)
  await page.keyboard.press('Escape')
  await section(page, 'Files')
  await rowMenu(page, 'Photos', 'Share')
  const folder = await createLink(page, 'folder')
  await page.keyboard.press('Escape')

  await section(page, 'Shared')
  await expect(row(page, 'Colours')).toContainText('2 items')
  await expect(row(page, 'Photos')).toContainText('3 items')
  for (const [name, link] of [['Colours', album], ['Photos', folder]] as const) {
    await rowMenu(page, name, 'Copy link')
    if (browserName !== 'webkit') await expect.poll(() => within(page.evaluate(() => navigator.clipboard.readText()), 'clipboard')).toBe(link)
  }
  await rowMenu(page, 'Colours', 'Open')
  await expect(page.getByRole('heading', { name: 'Colours', level: 1 })).toBeVisible()

  const [, uuid, key] = LINK.exec(album) ?? []
  const other = await signedOut(page, context)
  await boot(other, album)
  const report = await other.getByRole('link', { name: 'Report this link' }).getAttribute('href')
  expect(report).toContain(uuid)
  expect(report).not.toContain(key)
})
