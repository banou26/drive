// Chromium cannot decode HEIC, so an iPhone photo gets its picture from libheif, loaded from this origin only once a HEIC
// needs it: its thumbnail, the lightbox and a link's viewer, with the original bytes still what Download saves.
import type { BrowserContext, Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { boot, diskFile, expect, row, rowMenu, shell, test, upload, uploadRow, within } from './fixture'
import { createLink, folderWith, linkDialog, listed, saved, signedOut } from './link-helpers'
import { png } from './make-media'
import { dayHeader, thumbWidth, tile } from './photo-helpers'

const HARBOUR = readFileSync(new URL('./media/harbour.heic', import.meta.url))
const TURNED = readFileSync(new URL('./media/harbour-turned.heic', import.meta.url))
const SAND = png(30, 20, [200, 180, 120])

const DECODER = /\/heif\/libheif\.js$/
const WORKER = /\/assets\/media-worker-[\w-]+\.js$/

/** Every address the context asks for from here on. */
const requests = (context: BrowserContext) => {
  const urls: string[] = []
  context.on('request', request => void urls.push(request.url()))
  return urls
}

const lightbox = (page: Page, name: string) => page.getByRole('dialog', { name })

const natural = (page: Page, name: string) =>
  lightbox(page, name).getByRole('img', { name }).evaluate((image: HTMLImageElement) => image.naturalWidth).catch(() => 0)

const sources = (page: Page) =>
  within(page.locator('img').evaluateAll(images => images.map(image => image.getAttribute('src') ?? '')), 'image sources')

test('a HEIC uploaded from Photos lands flat in Photos, under its day, with a thumbnail, and opens in the lightbox', async ({ browserName, page, context }) => {
  test.setTimeout(90_000)
  const urls = requests(context)
  await shell(page, '/photos')
  await upload(page, [diskFile('sand.png', SAND)])
  await expect(uploadRow(page, 'sand.png')).toContainText('Done', { timeout: 20_000 })
  await thumbWidth(page, 'sand.png')
  await tile(page, 'sand.png').click()
  await expect.poll(() => natural(page, 'sand.png'), { timeout: 10_000 }).toBe(30)
  await page.keyboard.press('Escape')
  expect(urls.filter(url => DECODER.test(url))).toEqual([])

  await upload(page, [diskFile('harbour.heic', HARBOUR), diskFile('turned.heic', TURNED)])
  for (const name of ['harbour.heic', 'turned.heic']) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
  await expect(dayHeader(page, 'May 6, 2022')).toBeVisible()
  expect(await thumbWidth(page, 'harbour.heic')).toBe(64)
  expect(await thumbWidth(page, 'turned.heic')).toBe(48)
  const decoder = urls.filter(url => DECODER.test(url))
  // Firefox does not tell what a worker asks for, and Safari's engine decodes HEIC itself.
  if (browserName === 'chromium') expect(decoder.length).toBeGreaterThan(0)
  expect(decoder.every(url => new URL(url).origin === new URL(page.url()).origin)).toBe(true)
  expect((await sources(page)).filter(src => /^(blob|data):/.test(src))).toEqual([])

  await tile(page, 'harbour.heic').click()
  const box = lightbox(page, 'harbour.heic')
  await expect.poll(() => natural(page, 'harbour.heic'), { timeout: 20_000 }).toBe(64)
  expect((await sources(page)).filter(src => /^(blob|data):/.test(src))).toEqual([])
  const image = box.getByRole('img', { name: 'harbour.heic' })
  const fit = await within(image.evaluate(element => getComputedStyle(element).transform), 'transform')
  await image.dblclick()
  await expect(box.locator('[data-zoomed]')).toBeVisible()
  expect(await within(image.evaluate(element => getComputedStyle(element).transform), 'transform')).not.toBe(fit)
  await box.getByRole('button', { name: 'Info' }).click()
  const info = box.getByRole('complementary', { name: 'Info' })
  await expect(info.locator('[data-info="size"]')).toHaveText(/ · 64 × 48$/)
  await expect(info.locator('[data-info="camera"]')).toHaveText('Apple iPhone 15')
  const file = await saved(page, () => box.getByRole('button', { name: 'Download' }).click())
  expect(file.name).toBe('harbour.heic')
  expect(file.bytes).toEqual(HARBOUR)

  await page.keyboard.press('Escape')
  await tile(page, 'turned.heic').click()
  await expect.poll(() => natural(page, 'turned.heic'), { timeout: 20_000 }).toBe(48)
  await page.keyboard.press('Escape')

  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Files', exact: true }).click()
  await row(page, 'Photos').dblclick()
  for (const name of ['sand.png', 'harbour.heic', 'turned.heic']) await expect(row(page, name)).toBeVisible()
  await expect(page.getByRole('row')).toHaveCount(4)
})

test('a HEIC in a folder link opens for anyone, and a link with none loads neither the media worker nor the decoder', async ({ browserName, page, context }) => {
  test.setTimeout(120_000)
  await shell(page)
  await folderWith(page, 'Harbour', [['harbour.heic', HARBOUR]])
  await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Files', exact: true }).click()
  await folderWith(page, 'Beach', [['sand.png', SAND]])
  await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Files', exact: true }).click()
  const links: Record<string, string> = {}
  for (const name of ['Harbour', 'Beach']) {
    await rowMenu(page, name, 'Share')
    links[name] = await createLink(page, 'folder')
    await page.keyboard.press('Escape')
    await expect(linkDialog(page)).toBeHidden()
  }

  const other = await signedOut(page, context)
  const urls = requests(context)
  await boot(other, links.Beach ?? '')
  await listed(other).filter({ hasText: 'sand.png' }).click()
  await expect.poll(() => natural(other, 'sand.png'), { timeout: 10_000 }).toBe(30)
  expect(urls.filter(url => WORKER.test(url) || DECODER.test(url))).toEqual([])

  await boot(other, links.Harbour ?? '')
  await listed(other).filter({ hasText: 'harbour.heic' }).click()
  await expect.poll(() => natural(other, 'harbour.heic'), { timeout: 20_000 }).toBe(64)
  if (browserName === 'chromium') expect(urls.some(url => WORKER.test(url)) && urls.some(url => DECODER.test(url))).toBe(true)
  const file = await saved(other, () => lightbox(other, 'harbour.heic').getByRole('button', { name: 'Download' }).click())
  expect(file.bytes).toEqual(HARBOUR)
})

test('the bytes decide: a .heic that is not HEIF has no preview, and a cut HEIC cannot be opened', async ({ browserName, page }) => {
  await shell(page)
  await upload(page, [diskFile('notes.heic', 'just some words'), diskFile('cut.heic', HARBOUR.subarray(0, 700))])
  for (const name of ['notes.heic', 'cut.heic']) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })

  await row(page, 'notes.heic').dblclick()
  await expect(lightbox(page, 'notes.heic')).toContainText('No preview for this file.')
  test.skip(browserName === 'webkit' && process.platform === 'darwin', 'macOS shows what is left of a cut HEIC')
  await page.keyboard.press('Escape')
  await row(page, 'cut.heic').dblclick()
  await expect(lightbox(page, 'cut.heic')).toContainText('This file cannot be opened.', { timeout: 20_000 })
  await expect(lightbox(page, 'cut.heic').getByRole('button', { name: 'Download' }).first()).toBeVisible()
})
