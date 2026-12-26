// The import page before anything is imported: what it loads and when, what each state of the listing offers, and that a
// selection is never less than it says.
import type { Page } from '@playwright/test'
import type { Library } from './google-photos-helpers'

import { readdirSync } from 'node:fs'

import { expect, shell, uploadRow, within } from './fixture'
import { importBar, importGrid, labels, library, openLibrary, signInTo, test } from './google-photos-helpers'
import { tile } from './photo-helpers'
import { fits } from './site-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium gives a frame the cookies of its service, as FKN does')

const main = (page: Page) => page.getByRole('main')

const button = (page: Page, name: string) => main(page).getByRole('button', { name, exact: true })

/** `count` photos, a day apart. */
const seed = ({ add }: Library, count: number) =>
  Array.from({ length: count }, (_, index) => add({ name: `${index}.png`, taken: new Date(Date.UTC(2024, 5, 20 - index, 12)).toISOString().slice(0, 16) }))

/** The labels of the tiles drawn without a picture. */
const blank = (page: Page) => within(page.getByRole('gridcell').evaluateAll(cells =>
  cells.flatMap(cell => (cell.querySelector('img') ? [] : [cell.getAttribute('aria-label')]))), 'tiles without a picture')

/** Holds every answer of the service to the call `rpc` at `cursor` until `release`. `asked` settles once one is held. */
const hold = ({ photos }: Library, rpc: string, cursor: string) => {
  const held = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  const { handle } = photos
  photos.handle = async request => {
    const body = decodeURIComponent(new TextDecoder().decode(request.body ?? new Uint8Array()))
    if (body.includes(rpc) && body.includes(cursor)) {
      asked.resolve()
      await held.promise
    }
    return handle(request)
  }
  return { asked: asked.promise, release: held.resolve }
}

test('Photos and Files never download the import page, and an address under Photos that is no page goes to Photos', async ({ page }) => {
  const chunks = readdirSync(new URL('../../build-test/assets/', import.meta.url)).filter(name => /^import-page-[\w-]+\.js$/.test(name))
  expect(chunks).toHaveLength(1)
  const requested: string[] = []
  page.on('request', request => requested.push(new URL(request.url()).pathname))
  const asked = () => requested.includes(`/assets/${chunks[0]}`)
  await shell(page, '/files')
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Photos', exact: true }).click()
  await expect(button(page, 'Import from Google Photos')).toBeVisible()
  await page.goto('/photos/elsewhere', { timeout: 15_000 })
  await expect(page).toHaveURL(/\/photos$/)
  expect(asked()).toBe(false)
  await button(page, 'Import from Google Photos').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  expect(asked()).toBe(true)
})

test('the source is made as the page opens, so the first press on Sign in opens its window', async ({ page, context }) => {
  await library(context)
  await shell(page, '/photos')
  await within(page.evaluate(() => {
    type Session = { googlePhotos: () => unknown }
    const { session } = (globalThis as unknown as { __driveApp: { state: () => { session: Session } } }).__driveApp.state()
    const make = session.googlePhotos
    session.googlePhotos = () => {
      Object.assign(globalThis, { __made: true })
      return make()
    }
  }), 'watch the source')
  const made = () => page.evaluate(() => '__made' in globalThis)
  expect(await made()).toBe(false)
  await button(page, 'Import from Google Photos').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  expect(await made()).toBe(true)
  await signInTo(page)
  await expect(main(page)).toContainText('No photos')
  await page.getByRole('link', { name: 'Albums', exact: true }).last().click()
  await expect(main(page)).toContainText('No albums')
})

test('Select all, and its key, wait for the whole library, which loads page after page by itself', async ({ page, context }) => {
  const made = await library(context, { pageSize: 3, gaps: true, overlaps: true })
  seed(made, 8)
  const { release } = hold(made, 'lcxiM', 'page-6')
  await openLibrary(page)
  await expect(main(page)).toContainText('6+ items')
  await expect(button(page, 'Select all')).toBeDisabled()
  await importGrid(page).focus()
  await page.keyboard.press('ControlOrMeta+a')
  await expect(importBar(page)).toHaveCount(0)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(importBar(page)).toContainText('1 selected')
  release()
  await expect(main(page)).toContainText('8 items')
  await importGrid(page).focus()
  await page.keyboard.press('ControlOrMeta+a')
  await expect(importBar(page)).toContainText('8 selected')
  await importBar(page).getByRole('button', { name: 'Clear selection' }).click()
  await button(page, 'Select all').click()
  await expect(importBar(page)).toContainText('8 selected')
})

test('a listing that stops on the way keeps what it has under one line, can be taken as it is, and goes on with Try again, its pictures too', async ({ page, context }) => {
  const made = await library(context, { pageSize: 3 })
  seed(made, 7)
  await openLibrary(page)
  await expect(main(page)).toContainText('7 items')
  const { handle } = made.photos
  let failing = 'page-3'
  made.photos.handle = async request => {
    const body = decodeURIComponent(new TextDecoder().decode(request.body ?? new Uint8Array()))
    return failing !== '' && body.includes('lcxiM') && (failing === 'all' || body.includes(failing)) ? { status: 503, headers: {}, cookies: [], body: null } : handle(request)
  }
  made.photos.state.fileStatus = 503
  await page.reload({ timeout: 15_000 })
  const line = main(page).getByRole('status').filter({ hasText: 'Google Photos cannot be reached.' })
  await expect(line).toBeVisible()
  await expect(main(page)).toContainText('3 items')
  await button(page, 'Select all').click()
  await expect(importBar(page)).toContainText('3 selected')
  expect(await blank(page)).toHaveLength(3)
  failing = ''
  made.photos.state.fileStatus = null
  await line.getByRole('button', { name: 'Try again' }).click()
  await expect(main(page)).toContainText('7 items')
  await expect.poll(() => blank(page)).toEqual([])
  await expect(line).toHaveCount(0)
  await expect(importBar(page)).toContainText('3 selected')

  failing = 'all'
  await page.reload({ timeout: 15_000 })
  await expect(importGrid(page)).toContainText('Google Photos cannot be reached.')
  failing = ''
  await button(page, 'Try again').click()
  await expect(main(page)).toContainText('7 items')
})

test('signed in again, what was listed stays selected and in its place while all of it is listed again, and gets the pictures it missed', async ({ page, context }) => {
  const made = await library(context, { pageSize: 10 })
  seed(made, 40)
  await openLibrary(page)
  await expect(main(page)).toContainText('40 items')
  made.google.signOut()
  await tile(page, '0.png').click()
  await importBar(page).getByRole('button', { name: 'Import' }).click()
  await expect(main(page).getByRole('status').filter({ hasText: 'Signed out of Google Photos.' })).toBeVisible({ timeout: 20_000 })
  await button(page, 'Select all').click()
  const top = () => importGrid(page).evaluate(grid => grid.scrollTop)
  await importGrid(page).evaluate(grid => grid.scrollTo(0, 6_000))

  const { asked, release } = hold(made, 'lcxiM', 'page-10')
  await signInTo(page)
  await asked
  await expect(main(page)).toContainText('40+ items')
  await expect(importBar(page)).toContainText('40 selected')
  expect(await top()).toBe(6_000)
  release()
  await expect(main(page)).toContainText('40 items')
  await expect(importBar(page)).toContainText('40 selected')
  expect(await top()).toBe(6_000)
  await expect.poll(() => blank(page)).toEqual([])
})

test('a click, a shift click and a day select, a double press imports the selection once, and the page returns to what was listed', async ({ page, context }) => {
  const made = await library(context, { pageSize: 3 })
  const { add } = made
  for (const [name, taken] of [['a.png', '2024-06-03T12:00'], ['b.png', '2024-06-02T18:00'], ['c.png', '2024-06-02T12:00'], ['d.png', '2024-06-02T06:00'], ['e.png', '2024-06-01T12:00']] as const) add({ name, taken })
  await openLibrary(page)
  await expect.poll(() => labels(page)).toEqual(['a.png', 'b.png', 'c.png', 'd.png', 'e.png'])
  await tile(page, 'c.png').click()
  await tile(page, 'e.png').click({ modifiers: ['Shift'] })
  await expect(importBar(page)).toContainText('3 selected')
  await tile(page, 'e.png').click()
  await page.getByRole('rowheader').filter({ hasText: 'Jun 2, 2024' }).getByRole('checkbox').click()
  await expect(importBar(page)).toContainText('3 selected')
  await importBar(page).getByRole('button', { name: 'Import' }).dblclick()
  await expect(importBar(page)).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Uploads' }).getByRole('listitem')).toHaveCount(3)
  for (const name of ['b.png', 'c.png', 'd.png']) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
  await expect.poll(() => labels(page)).toEqual(['a.png', 'b.png, Imported', 'c.png, Imported', 'd.png, Imported', 'e.png'])

  made.photos.state.calls = []
  await page.getByRole('searchbox', { name: 'Search' }).fill('b.png')
  await expect(page.getByRole('grid', { name: 'Photos', exact: true })).toBeVisible()
  await page.goBack({ timeout: 10_000 })
  await expect(main(page)).toContainText('5 items')
  expect(made.photos.state.calls).toEqual([])
})

test('Use another account asks Google who to be next, also from an album, and is not offered while an import is unfinished', async ({ page, context }) => {
  const made = await library(context)
  const [first = '', second = ''] = seed(made, 2)
  made.photos.album('Trip', [first, second])
  await openLibrary(page)
  made.photos.state.stalled.add(first)
  await tile(page, '0.png').click()
  await importBar(page).getByRole('button', { name: 'Import' }).click()
  await expect(tile(page, '0.png, Importing')).toBeVisible()
  await expect(button(page, 'More')).toHaveCount(0)
  await uploadRow(page, '0.png').getByRole('button', { name: 'Cancel 0.png' }).click()
  await button(page, 'More').click()
  await page.getByRole('menuitem', { name: 'Use another account' }).click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(page.getByRole('gridcell')).toHaveCount(0)
  await expect(button(page, 'More')).toHaveCount(0)
  const popup = page.waitForEvent('popup', { timeout: 10_000 })
  await button(page, 'Sign in').click()
  await expect((await popup).getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(button(page, 'Signing in')).toBeDisabled()
  await (await popup).getByRole('button', { name: 'Sign in' }).click()
  await expect(main(page)).toContainText('2 items', { timeout: 15_000 })

  await page.getByRole('navigation', { name: 'Filter' }).getByRole('link', { name: 'Albums' }).click()
  await page.getByRole('link', { name: /Trip/ }).click()
  await expect(page.getByRole('heading', { name: 'Trip' })).toBeVisible()
  await button(page, 'More').click()
  await page.getByRole('menuitem', { name: 'Use another account' }).click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(page).toHaveURL(/\/photos\/import$/)
  await page.goBack({ timeout: 10_000 })
  await expect(page).toHaveURL(/\/photos\/import\?view=albums$/)
})

test('at phone width both rows and the bar fit, and the grid stays where it is when the bar comes', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  const made = await library(context, { pageSize: 100 })
  const keys = seed(made, 40)
  made.photos.album('An album with a title much too long for the width of a phone', keys)
  await openLibrary(page)
  await expect(main(page)).toContainText('40 items')
  const top = async () => (await importGrid(page).boundingBox())?.y
  const before = await top()
  await fits(page, main(page).locator('div').filter({ has: page.getByRole('heading', { name: 'Google Photos' }) }).last())
  await button(page, 'Select all').click()
  await expect(importBar(page)).toContainText('40 selected')
  expect(await top()).toBe(before)
  await fits(page, importBar(page))
  await importBar(page).getByRole('button', { name: 'Import' }).click({ trial: true })
  const row = page.getByRole('navigation', { name: 'Filter' })
  await fits(page, main(page).locator('div').filter({ has: row }).last())
})

test('at phone width the mark of a tall picture stays on its tile, and its star shows beside or above it', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const made = await library(context, { pageSize: 100 })
  const shapes = [...Array.from({ length: 12 }, () => [5, 1080, 2400] as const), ...Array.from({ length: 4 }, () => [4, 3000, 4000] as const)]
  made.photos.state.stalled = new Set(shapes.map(([day, width, height], index) =>
    made.add({ name: `${index}.png`, taken: `2024-06-0${day}T12:${50 - index}`, width, height, favorite: index % 2 === 0 || undefined })))
  await openLibrary(page)
  await button(page, 'Select all').click()
  await importBar(page).getByRole('button', { name: 'Import' }).click()
  await expect(page.getByRole('gridcell', { name: /, Importing$/ })).toHaveCount(16)
  expect((await tile(page, '0.png, Importing').boundingBox())?.width).toBeLessThan(56)

  const wrong = () => within(page.getByRole('gridcell').evaluateAll(async cells => {
    await Promise.all(document.getAnimations().map(animation => animation.finished))
    return cells.flatMap((cell, index) => {
      const tile = cell.getBoundingClientRect()
      const mark = [...cell.querySelectorAll('span')].find(span => span.textContent === 'Importing')?.getBoundingClientRect()
      const star = cell.querySelector('[aria-label="Favorite"]')?.getBoundingClientRect()
      const inside = mark && mark.left >= tile.left && mark.right <= tile.right
      const apart = mark && star && (star.right <= mark.left || star.bottom <= mark.top)
      return inside && (index % 2 === 0 ? apart : !star) ? [] : [cell.getAttribute('aria-label')]
    })
  }), 'marks')
  expect(await wrong()).toEqual([])
  await button(page, 'Select all').click()
  await expect(importBar(page)).toContainText('16 selected')
  expect(await wrong()).toEqual([])
})
