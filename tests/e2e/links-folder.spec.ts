// A folder link opens, with no account, the files of that folder as they were when it was made and nothing else of
// the library; where the visitor is lives in the query beside the key in the fragment, and stopping the link leaves
// none of the objects it named. The share page never starts the app.
import type { Page } from '@playwright/test'

import { boot, diskFile, expect, fake, row, rowMenu, shell, test, upload, uploadRow, zipNames } from './fixture'
import { createLink, crumb, folderWith, linkDialog, linkObjects, listed, saved, signedOut } from './link-helpers'
import { png } from './make-media'

const A = png(8, 6, [10, 120, 200])
const B = png(10, 4, [200, 40, 10])
const NOTES = 'packing list'

const toFiles = (page: Page) => crumb(page, 'Files').click()

/** Trip holds notes.txt and Day 1 (two pictures, and a file moved to the trash); Private beside it holds secret.txt. */
const buildTrip = async (page: Page) => {
  await shell(page)
  await folderWith(page, 'Trip', [['notes.txt', NOTES]])
  await folderWith(page, 'Day 1', [['a.png', A], ['b.png', B], ['gone.txt', 'trashed']])
  await rowMenu(page, 'gone.txt', 'Move to trash')
  await expect(row(page, 'gone.txt')).toHaveCount(0)
  await toFiles(page)
  await folderWith(page, 'Private', [['secret.txt', 'private']])
  await toFiles(page)
}

const shareFolder = async (page: Page, name: string) => {
  await rowMenu(page, name, 'Share')
  return createLink(page, 'folder')
}

test('a folder link shows the folder as it was, keeps its place across a reload, and downloads exactly its files', async ({ page, context }) => {
  test.setTimeout(120_000)
  await buildTrip(page)
  const link = await shareFolder(page, 'Trip')
  await expect(linkDialog(page)).toContainText(/3 items · \w{3} \d{1,2}, \d{4}/)
  const other = await signedOut(page, context)
  await boot(other, link)

  await expect(other.getByRole('heading', { name: 'Trip', level: 1 })).toBeVisible()
  await expect(other.getByText(/^3 items · /)).toBeVisible()
  await expect(other).toHaveTitle('Trip - Drive')
  await expect(listed(other)).toHaveText(['Day 1', 'notes.txt'])
  for (const hidden of ['Private', 'secret.txt', 'gone.txt']) expect(await other.content()).not.toContain(hidden)

  await listed(other).filter({ hasText: 'Day 1' }).click()
  await expect(other.getByRole('navigation', { name: 'Folder path' }).getByRole('button')).toHaveText(['Trip', 'Day 1'])
  await expect(listed(other)).toHaveText(['a.png', 'b.png'])
  expect(other.url()).toBe(link)
  await other.goBack()
  await expect(listed(other)).toHaveText(['Day 1', 'notes.txt'])
  await other.goForward()
  await expect(listed(other)).toHaveText(['a.png', 'b.png'])
  // Playwright's own reload is a new visit in Firefox, which has no place yet.
  await Promise.all([other.waitForEvent('load'), other.evaluate(() => location.reload())])
  await expect(listed(other)).toHaveText(['a.png', 'b.png'])
  expect(other.url()).toBe(link)

  await listed(other).filter({ hasText: 'a.png' }).click()
  const viewer = other.getByRole('dialog', { name: 'a.png' })
  await expect(viewer).toContainText('1 of 2')
  await expect.poll(() => viewer.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBe(8)
  expect(other.url()).toBe(link)
  const one = await saved(other, () => viewer.getByRole('button', { name: 'Download' }).click())
  expect(one.name).toBe('a.png')
  expect(one.bytes).toEqual(A)
  await viewer.getByRole('button', { name: 'Next' }).click()
  await expect(other.getByRole('dialog', { name: 'b.png' })).toContainText('2 of 2')
  await other.goBack()
  await expect(other.getByRole('dialog')).toHaveCount(0)
  await expect(listed(other)).toHaveText(['a.png', 'b.png'])
  await other.goBack()
  await expect(listed(other)).toHaveText(['Day 1', 'notes.txt'])
  expect(other.url()).toBe(link)

  const fresh = await context.newPage()
  await boot(fresh, link)
  await expect(listed(fresh)).toHaveText(['Day 1', 'notes.txt'])
  await fresh.close()

  const all = await saved(other, () => other.getByRole('button', { name: 'Download all' }).click())
  expect(all.name).toBe('Trip.zip')
  expect(zipNames(all.bytes).sort()).toEqual(['Trip/Day 1/a.png', 'Trip/Day 1/b.png', 'Trip/notes.txt'])
})

test('the link viewer shows markup as text and runs none of it', async ({ page, context }) => {
  await shell(page)
  const html = '<!doctype html><title>page</title><b id="bold">hi</b><img src="x" onerror="window.__ran = 1"><script>window.__ran = 2</script>'
  await folderWith(page, 'Pages', [['page.html', html]])
  await toFiles(page)
  const link = await shareFolder(page, 'Pages')
  const other = await signedOut(page, context)
  await boot(other, link)
  await listed(other).filter({ hasText: 'page.html' }).click()
  const viewer = other.getByRole('dialog', { name: 'page.html' })
  await expect(viewer.locator('pre')).toHaveText(html)
  expect(await other.locator('#bold').count()).toBe(0)
  expect(await viewer.locator('iframe, object, embed').count()).toBe(0)
  expect(await other.evaluate(() => (window as unknown as { __ran?: number }).__ran)).toBeUndefined()
})

test('stopping a folder link: the link opens nothing, the Shared section drops it, the files still open, no old object stays', async ({ page, context }) => {
  await shell(page)
  await folderWith(page, 'Trip', [['a.png', A], ['notes.txt', NOTES]])
  await toFiles(page)
  const link = await shareFolder(page, 'Trip')
  const old = await linkObjects(page)
  expect(old).toHaveLength(4)
  await linkDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(linkDialog(page).getByRole('button', { name: 'Create link' })).toBeVisible({ timeout: 20_000 })
  await page.keyboard.press('Escape')

  const other = await context.newPage()
  await boot(other, link)
  await expect(other.getByText('This link is no longer available.')).toBeVisible()
  await expect(other.getByRole('link', { name: 'Report this link' })).toHaveCount(0)

  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Shared' }).click()
  await expect(page.getByText('Nothing is shared')).toBeVisible()
  const urls = await fake(page, 'objectUrls')
  for (const address of old) expect(urls).not.toContain(address)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Files' }).click()
  await row(page, 'Trip').dblclick()
  await row(page, 'a.png').dblclick()
  await expect.poll(() => page.getByRole('dialog', { name: 'a.png' }).getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBe(8)
})

test('a stop that fails half way leaves the link ending with Try again, which finishes it', async ({ page }) => {
  await shell(page)
  await folderWith(page, 'Trip', [['a.png', A], ['notes.txt', NOTES]])
  await toFiles(page)
  await shareFolder(page, 'Trip')
  // Drive goes on with the end of a link by itself once there is room, so there is none until the last step.
  await fake(page, 'setObjectCap', 0)
  await linkDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(linkDialog(page).getByRole('alert')).toHaveText('This account holds the maximum number of files.', { timeout: 20_000 })
  await expect(linkDialog(page).getByRole('button', { name: 'Try again' })).toBeEnabled()
  await page.keyboard.press('Escape')

  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Shared' }).click()
  await expect(row(page, 'Trip')).toContainText('Stopping')
  await fake(page, 'setObjectCap', 10_000)
  await row(page, 'Trip').getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('Nothing is shared')).toBeVisible({ timeout: 20_000 })
})

test('the share page never starts the app, so a missing link creates no library', async ({ page, context }) => {
  const link = `/s/${crypto.randomUUID()}#${'A'.repeat(43)}.${Buffer.from('Trip').toString('base64url')}.d`
  await page.goto(link, { timeout: 15_000 })
  await expect(page.getByText('This link is no longer available.')).toBeVisible()
  const other = await context.newPage()
  await other.goto(link, { timeout: 15_000 })
  await expect(other.getByText('This link is no longer available.')).toBeVisible()
  expect(await fake(other, 'filePaths')).toEqual([])
})

test('an unknown kind, and a folder link to an ordinary file, are not valid', async ({ page, context }) => {
  await page.goto(`/s/${crypto.randomUUID()}#${'A'.repeat(43)}.${Buffer.from('Trip').toString('base64url')}.x`, { timeout: 15_000 })
  await expect(page.getByText('This link is not valid.')).toBeVisible()

  await shell(page)
  await upload(page, [diskFile('a.png', A)])
  await expect(uploadRow(page, 'a.png')).toContainText('Done')
  await rowMenu(page, 'a.png', 'Share')
  await linkDialog(page).getByRole('button', { name: 'Create link' }).click()
  const file = await linkDialog(page).getByRole('textbox', { name: 'Link' }).inputValue()
  const other = await signedOut(page, context)
  await boot(other, `${file}.d`)
  await expect(other.getByText('This link is not valid.')).toBeVisible()
  await expect(other.getByRole('link', { name: 'Report this link' })).toHaveCount(0)
})

test('a file deleted for good after the link was made is still listed, and opening it says it is gone', async ({ page, context }) => {
  await shell(page)
  await folderWith(page, 'Trip', [['a.png', A], ['b.png', B]])
  await toFiles(page)
  const link = await shareFolder(page, 'Trip')
  await page.keyboard.press('Escape')
  await row(page, 'Trip').dblclick()
  await rowMenu(page, 'b.png', 'Move to trash')
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Trash' }).click()
  const stored = (await fake(page, 'objectUrls')).length
  await page.getByRole('button', { name: 'Empty trash' }).click()
  await page.getByRole('dialog', { name: 'Empty trash' }).getByRole('button', { name: 'Empty trash' }).click()
  await expect(row(page, 'b.png')).toHaveCount(0)
  await expect.poll(() => fake(page, 'objectUrls').then(urls => urls.length)).toBe(stored - 1)

  const other = await signedOut(page, context)
  await boot(other, link)
  await expect(listed(other)).toHaveText(['a.png', 'b.png'])
  await listed(other).filter({ hasText: 'b.png' }).click()
  await expect(other.getByRole('dialog', { name: 'b.png' })).toContainText('This file is no longer available.')
})

test('the privacy page says what a folder or album link holds', async ({ page }) => {
  await page.goto('/privacy', { timeout: 15_000 })
  await expect(page.getByText(
    'A link to a folder or an album opens a list of its files as they were when the link was made, with the key of each one.',
  )).toBeVisible()
})
