// Where a photo was taken goes with a link only when the person ticks "Include places". Without it neither the link's page
// nor the photo it hands out says so, which only the bytes a visitor downloads can show.
import type { BrowserContext, Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { readHeifExif } from '../../src/media/heif'
import { boot, diskFile, expect, fake, rowMenu, shell, test, upload, uploadRow, within } from './fixture'
import { createLink, linkDialog, saved } from './link-helpers'
import { tile } from './photo-helpers'

const NAME = 'harbour.heic'
const PLACED = readFileSync(new URL('./media/harbour-placed.heic', import.meta.url))
const WHERE = /12\.58\d*, 98\.13/

const placeIn = async (bytes: Buffer) =>
  (await readHeifExif((offset, length) => Promise.resolve(new Uint8Array(bytes.subarray(offset, offset + length))), bytes.length)).place

const uploaded = async (page: Page, files: Array<[string, string | Buffer]>) => {
  await upload(page, files.map(([name, content]) => diskFile(name, content)))
  for (const [name] of files) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
}

/** What Info says of the photo on the page of an album link, and the photo as it is downloaded there. */
const received = async (context: BrowserContext, link: string) => {
  const other = await context.newPage()
  await boot(other, link)
  await tile(other, NAME).click()
  const viewer = other.getByRole('dialog', { name: NAME })
  await viewer.getByRole('button', { name: 'Info' }).click()
  const info = viewer.getByRole('complementary', { name: 'Info' })
  await expect(info).toContainText('Apple iPhone 15')
  const told = await info.innerText()
  const { bytes } = await saved(other, () => viewer.getByRole('button', { name: 'Download' }).click())
  await other.close()
  return { told, bytes }
}

/** An album link as Drive made it before "Include places": its list holds the place, and nothing says that was chosen. */
const older = (page: Page, link: string) =>
  within(page.evaluate(async address => {
    type Fkn = {
      open: (replica: object, key: string) => Promise<{ size: number, read: (start: number, end: number) => ReadableStream }>
      put: (data: Blob) => Promise<{ replica: { locator: string }, key: string }>
    }
    type App = { state: () => { session: { backends: () => Map<string, Fkn> } } }
    const fkn = (globalThis as unknown as { __driveApp: App }).__driveApp.state().session.backends().get('fkn')!
    const url = new URL(address)
    const [key = '', ...name] = url.hash.slice(1).split('.')
    const list = await fkn.open({ locator: `https://cdn.fkn.app/${url.pathname.slice(3)}` }, key)
    const { places, ...manifest } = await new Response(list.read(0, list.size)).json() as { places: true }
    const stored = await fkn.put(new Blob([JSON.stringify(manifest)]))
    return places && `${url.origin}/s/${stored.replica.locator.split('/').pop()}#${[stored.key, ...name].join('.')}`
  }, link), 'older link')

test('an album link says where its photos were taken only when asked to, on its page and in the photos', async ({ page, context }) => {
  test.setTimeout(120_000)
  await shell(page, '/photos')
  await uploaded(page, [[NAME, PLACED]])
  await tile(page, NAME).getByRole('checkbox').click()
  await page.getByRole('button', { name: 'Add to album' }).click()
  const album = page.getByRole('dialog', { name: 'Add to album' })
  await album.getByRole('textbox', { name: 'New album' }).fill('Harbours')
  await album.getByRole('button', { name: 'Create' }).click()
  await expect(album).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Albums', exact: true }).click()
  await page.getByRole('link', { name: /Harbours/ }).click()
  await page.getByRole('button', { name: 'Share', exact: true }).click()

  const places = linkDialog(page).getByRole('checkbox', { name: 'Include places' })
  await expect(places).not.toBeChecked()
  const without = await received(context, await createLink(page, context, 'album'))
  expect(without.told).not.toMatch(WHERE)
  expect(without.bytes).toHaveLength(PLACED.length)
  expect(await placeIn(without.bytes)).toBeUndefined()
  await expect(places).toHaveCount(0)
  await expect(linkDialog(page)).toContainText('1 item')
  await expect(linkDialog(page)).not.toContainText('Includes places')

  await linkDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await places.check({ timeout: 20_000 })
  const link = await createLink(page, context, 'album')
  const included = await received(context, link)
  expect(included.told).toMatch(WHERE)
  expect(included.bytes).toEqual(PLACED)
  await expect(linkDialog(page)).toContainText('Includes places')
  expect((await received(context, await older(page, link))).told).not.toMatch(WHERE)

  await linkDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(places).not.toBeChecked({ timeout: 20_000 })
})

test('a link to one photo opens a copy without the place, which goes with the link, and a text file has nothing to choose', async ({ page, context }) => {
  test.setTimeout(90_000)
  await shell(page)
  await uploaded(page, [[NAME, PLACED], ['notes.txt', 'notes']])
  await rowMenu(page, 'notes.txt', 'Share')
  await expect(linkDialog(page).getByRole('button', { name: 'Create link' })).toBeVisible()
  await expect(linkDialog(page).getByRole('checkbox')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await rowMenu(page, NAME, 'Share')
  await expect(linkDialog(page).getByRole('checkbox', { name: 'Include places' })).not.toBeChecked()
  const before = await fake(page, 'objectUrls')
  await linkDialog(page).getByRole('button', { name: 'Create link' }).click()
  const link = await linkDialog(page).getByRole('textbox', { name: 'Link' }).inputValue()
  expect(await fake(page, 'objectUrls')).toHaveLength(before.length + 1)

  const other = await context.newPage()
  await boot(other, link)
  await expect(other.getByRole('heading', { name: NAME, level: 1 })).toBeVisible()
  const { bytes } = await saved(other, () => other.getByRole('button', { name: 'Download', exact: true }).click())
  expect(bytes).toHaveLength(PLACED.length)
  expect(await placeIn(bytes)).toBeUndefined()
  await expect(linkDialog(page)).not.toContainText('Includes places')

  await linkDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(linkDialog(page).getByRole('button', { name: 'Create link' })).toBeVisible()
  expect(await fake(page, 'objectUrls')).toEqual(before)
  await other.reload()
  await expect(other.getByText('This file is no longer available.')).toBeVisible()

  await linkDialog(page).getByRole('checkbox', { name: 'Include places' }).check()
  await linkDialog(page).getByRole('button', { name: 'Create link' }).click()
  await expect(linkDialog(page)).toContainText('Includes places')
})
