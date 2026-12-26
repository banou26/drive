// A share link opens one file with no account, carries its key only in the fragment, and stopping it stores the file
// again so the old link opens nothing. The share page never starts the app, so it creates no library.
import type { BrowserContext, Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { boot, diskFile, expect, fake, row, rowMenu, shell, test, upload, uploadRow } from './fixture'
import { copyLink } from './link-helpers'
import { png } from './make-media'

const LINK = /^http:\/\/127\.0\.0\.1:\d+\/s\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})#([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]+$/

const IMAGE = png(8, 6, [10, 120, 200])

/** Where the stored objects are, those `link` opens first. A picture has its thumbnail beside it, which a link never opens. */
const objects = async (page: Page, link: string) => {
  const uuid = LINK.exec(link)?.[1] ?? 'no uuid'
  const urls = await fake(page, 'objectUrls')
  return { linked: urls.filter(url => url.includes(uuid)), others: urls.filter(url => !url.includes(uuid)) }
}

const shareDialog = (page: Page) => page.getByRole('dialog', { name: 'Share' })

/** Uploads `name` and creates its link from the row menu, leaving the Share dialog open. Answers the link. */
const shared = async (page: Page, name: string, content: Buffer) => {
  await upload(page, [diskFile(name, content)])
  await expect(uploadRow(page, name)).toContainText('Done')
  await rowMenu(page, name, 'Share')
  await expect(shareDialog(page)).toContainText('Anyone with the link can open this file.')
  await shareDialog(page).getByRole('button', { name: 'Create link' }).click()
  return copyLink(shareDialog(page))
}

const opensImage = async (page: Page, name: string) => {
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect.poll(() => page.getByRole('img', { name }).evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 }).toBe(8)
}

test('Copy works on a click and selects the whole link if the browser later refuses it', async ({ page }) => {
  await shell(page)
  const link = await shared(page, 'sky.png', IMAGE)
  expect(link).toMatch(LINK)

  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied', 'NotAllowedError'))
  })
  const dialog = shareDialog(page)
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Copy the selected link manually.')
  const field = dialog.getByRole('textbox', { name: 'Link' })
  await expect(field).toBeFocused()
  expect(await field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, link.length])
})

test('a link opens the file with no account, downloads it, and its report link carries no key', async ({ page, context }) => {
  await shell(page)
  const link = await shared(page, 'sky.png', IMAGE)
  const [, uuid, key] = LINK.exec(link) ?? []
  expect(uuid).toBeDefined()
  await fake(page, 'signOut')

  const other = await context.newPage()
  await boot(other, link)
  await opensImage(other, 'sky.png')
  await expect(other).toHaveTitle('sky.png - Drive')
  const report = await other.getByRole('link', { name: 'Report this file' }).getAttribute('href')
  expect(report).toContain(uuid)
  expect(report).not.toContain(key)
  const saved = other.waitForEvent('download', { timeout: 15_000 })
  await other.getByRole('button', { name: 'Download', exact: true }).click()
  const file = await saved
  expect(file.suggestedFilename()).toBe('sky.png')
  expect(readFileSync(await file.path())).toEqual(IMAGE)
})

test('the share page never starts the app, so no library is created', async ({ page, context }) => {
  const link = `/s/${crypto.randomUUID()}#${'A'.repeat(43)}.${Buffer.from('gone.txt').toString('base64url')}`
  await page.goto(link, { timeout: 15_000 })
  await expect(page.getByText('This file is no longer available.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Report this file' })).toHaveCount(0)
  const other = await context.newPage()
  await other.goto(link, { timeout: 15_000 })
  await expect(other.getByText('This file is no longer available.')).toBeVisible()
  expect(await fake(other, 'filePaths')).toEqual([])
})

test('stopping a share stores the file again, and the old link opens nothing', async ({ page, context }) => {
  await shell(page)
  const link = await shared(page, 'sky.png', IMAGE)
  const { linked, others: [thumbnail] } = await objects(page, link)
  expect(linked).toHaveLength(1)
  await shareDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(shareDialog(page).getByRole('button', { name: 'Create link' })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => objects(page, link)).toEqual({ linked: [], others: expect.arrayContaining([thumbnail]) })
  expect(await fake(page, 'objectUrls')).toHaveLength(2)
  await page.keyboard.press('Escape')

  const other = await context.newPage()
  await boot(other, link)
  await expect(other.getByText('This file is no longer available.')).toBeVisible()

  await row(page, 'sky.png').dblclick()
  await expect.poll(() => page.getByRole('dialog', { name: 'sky.png' }).getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(8)
  await page.keyboard.press('Escape')
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Shared' }).click()
  await expect(page.getByText('Nothing is shared')).toBeVisible()
})

test('deleting a shared file for good closes its link, though another file has the same bytes', async ({ page, context }) => {
  await shell(page)
  const link = await shared(page, 'sky.png', IMAGE)
  const before = await objects(page, link)
  expect(before.linked).toHaveLength(1)
  await page.keyboard.press('Escape')
  await upload(page, [diskFile('same.png', IMAGE)])
  await expect(uploadRow(page, 'same.png')).toContainText('Done')
  expect(await objects(page, link)).toEqual(before)
  await rowMenu(page, 'sky.png', 'Move to trash')
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Trash' }).click()
  await page.getByRole('button', { name: 'Empty trash' }).click()
  await page.getByRole('dialog', { name: 'Empty trash' }).getByRole('button', { name: 'Empty trash' }).click()
  await expect.poll(async () => (await objects(page, link)).linked, { timeout: 15_000 }).toEqual([])

  const other = await context.newPage()
  await boot(other, link)
  await expect(other.getByText('This file is no longer available.')).toBeVisible()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Files' }).click()
  await row(page, 'same.png').dblclick()
  await expect.poll(() => page.getByRole('dialog', { name: 'same.png' }).getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(8)
})

test('the Shared section lists a shared file until its link is stopped from the row menu', async ({ page }) => {
  await shell(page)
  await shared(page, 'sky.png', IMAGE)
  await page.keyboard.press('Escape')
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Shared' }).click()
  await expect(page).toHaveTitle('Shared - Drive')
  await rowMenu(page, 'sky.png', 'Stop sharing')
  await expect(page.getByText('Nothing is shared')).toBeVisible({ timeout: 15_000 })
})

test('with too little room, stopping fails and the old link keeps working', async ({ page, context }) => {
  await shell(page)
  const link = await shared(page, 'sky.png', Buffer.concat([IMAGE, Buffer.alloc(20_000)]))
  await fake(page, 'setQuotaLimit', 25_000)
  await shareDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(shareDialog(page).getByRole('alert')).toHaveText('Not enough storage to stop sharing.')
  await expect(shareDialog(page).getByRole('button', { name: 'Stop sharing' })).toBeEnabled()

  const other = await context.newPage()
  await boot(other, link)
  await opensImage(other, 'sky.png')
})

test('a link without a key, with a short key, or with a path that is not a uuid is not valid', async ({ page }) => {
  const id = crypto.randomUUID()
  for (const path of [`/s/${id}`, `/s/not-a-uuid#${'A'.repeat(43)}`, `/s/${id}#short`]) {
    await page.goto(path, { timeout: 15_000 })
    await expect(page.getByText('This link is not valid.')).toBeVisible()
  }
})
