// Importing from Google Photos through the real agents: a person signs in through a window, picks from their own library
// or an album of it, and finds the photos in Photos, on the day Google Photos shows, each once, whatever comes between.
import type { Page } from '@playwright/test'
import type { Session } from '../../src/app/session'
import type { Library } from './google-photos-helpers'

import { go } from '../e2e-storage/rig'
import { expect, shell, uploadRow, within } from './fixture'
import { addGoogle, GOOGLE, makeDefault, signInGoogle } from './google-helpers'
import { framesAt, importBar, importGrid, labels, library, openLibrary, signInTo, test } from './google-photos-helpers'
import { dayHeader, photos as photosGrid, stored, tile } from './photo-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium gives a frame the cookies of its service, as FKN does')

// Not where the photos were taken, so nothing but their own zone puts one on its day.
test.use({ timezoneId: 'UTC' })

const seed = ({ add }: Library) => ({
  sea: add({ name: 'sea.png', taken: '2024-06-03T00:30', zone: 540, favorite: true, durationMs: 42_000 }),
  hill: add({ name: 'hill.png', taken: '2024-06-02T09:00', zone: 540 }),
  town: add({ name: 'town.png', taken: '2024-05-30T12:00', zone: 540 }),
  lake: add({ name: 'lake.png', taken: '2023-01-15T12:00', zone: 540 }),
})

const NAMES = ['sea.png', 'hill.png', 'town.png', 'lake.png']

const downloads = ({ photos }: Library) => photos.state.calls.filter(call => call === 'pLFTfd').length

const pick = async (page: Page, ...names: string[]) => {
  for (const name of names) await tile(page, name).click()
}

const press = (page: Page) => importBar(page).getByRole('button', { name: 'Import' }).click()

const done = async (page: Page, ...names: string[]) => {
  for (const name of names) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 30_000 })
}

test('signed in through the window, the library shows by day, and what is picked lands in Photos on its day', async ({ page, context }) => {
  seed(await library(context))
  await page.goto('/files', { timeout: 15_000 })
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Import from Google Photos' }).click()
  await expect(page).toHaveURL(/\/photos\/import$/)
  await signInTo(page)
  await expect.poll(() => labels(page)).toEqual(NAMES)
  await pick(page, 'sea.png', 'town.png')
  await expect(importBar(page)).toContainText('2 selected')
  await press(page)
  await expect(importBar(page)).toHaveCount(0)
  await done(page, 'sea.png', 'town.png')
  await expect.poll(() => labels(page)).toEqual(['sea.png, Imported', 'hill.png', 'town.png, Imported', 'lake.png'])

  await page.getByRole('button', { name: 'Back to Photos' }).click()
  await expect(photosGrid(page).getByRole('gridcell')).toHaveCount(2)
  await expect(dayHeader(page, 'Jun 3, 2024')).toBeVisible()
  await expect(dayHeader(page, 'May 30, 2024')).toBeVisible()
  await expect(tile(page, 'sea.png').getByLabel('Favorite')).toBeVisible()
})

test('an album of photos partly in Photos becomes a Drive album of all of them, and only the others are downloaded', async ({ page, context }) => {
  const made = await library(context)
  const { sea, town, lake } = seed(made)
  made.photos.album('Trip 6/2024', [sea, town, lake])
  await openLibrary(page)
  await expect(dayHeader(page, 'Jun 3, 2024')).toBeVisible()
  await expect(tile(page, 'sea.png')).toContainText('0:42')
  await pick(page, 'sea.png')
  await press(page)
  await done(page, 'sea.png')
  await expect(tile(page, 'sea.png, Imported')).toHaveText('Imported')
  expect(downloads(made)).toBe(1)

  await page.getByRole('navigation', { name: 'Filter' }).getByRole('link', { name: 'Albums' }).click()
  const album = page.getByRole('list', { name: 'Albums' }).getByRole('link', { name: /Trip 6_2024/ })
  await album.click()
  await expect(page.getByRole('heading', { name: 'Trip 6_2024' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to Albums' }).click()
  await album.click()
  await expect.poll(() => labels(page)).toEqual(['sea.png, Imported', 'town.png', 'lake.png'])
  await expect(page.getByRole('rowheader')).toHaveCount(0)
  await page.getByRole('button', { name: 'Select all' }).click()
  await press(page)
  await done(page, 'town.png', 'lake.png')
  expect(downloads(made)).toBe(3)

  await go(page, 'Albums')
  await page.getByRole('list', { name: 'Albums' }).getByRole('link', { name: /Trip 6_2024/ }).click()
  await expect.poll(() => labels(page)).toEqual(['lake.png', 'town.png', 'sea.png'])
})

test('an album whose photos are all in Photos is made with nothing downloaded, and the library offers nothing more to import', async ({ page, context }) => {
  const made = await library(context)
  const { sea, town } = seed(made)
  made.photos.album('Trip', [sea, town])
  await openLibrary(page)
  await pick(page, 'sea.png', 'town.png')
  await press(page)
  await done(page, 'sea.png', 'town.png')
  await pick(page, 'sea.png, Imported')
  await expect(importBar(page)).toHaveText('1 selectedImport')
  await expect(importBar(page).getByRole('button', { name: 'Import' })).toBeDisabled()

  await page.goto('/photos/import?view=albums', { timeout: 15_000 })
  await page.getByRole('link', { name: /Trip/ }).click()
  await page.getByRole('button', { name: 'Select all' }).click()
  await press(page)
  await expect(importBar(page)).toHaveCount(0)
  expect(downloads(made)).toBe(2)
  await go(page, 'Albums')
  await expect(page.getByRole('list', { name: 'Albums' })).toContainText('2 items')
})

test('an import goes on after a reload in the middle of it, and brings every photo once', async ({ page, context }) => {
  const made = await library(context)
  const { hill, town } = seed(made)
  made.photos.state.stalled = new Set([hill, town])
  await openLibrary(page)
  await page.getByRole('button', { name: 'Select all' }).click()
  await press(page)
  await done(page, 'sea.png', 'lake.png')
  await expect.poll(() => labels(page)).toEqual(['sea.png, Imported', 'hill.png, Importing', 'town.png, Importing', 'lake.png, Imported'])

  made.photos.state.stalled.clear()
  await page.reload({ timeout: 15_000 })
  await done(page, 'hill.png', 'town.png')
  await expect.poll(() => labels(page)).toEqual(NAMES.map(name => `${name}, Imported`))
  await go(page, 'Photos')
  await expect.poll(() => labels(page)).toEqual(NAMES)
})

test('a photo picked in a second tab waits for the first tab to import it, and is fetched there once that one is closed', async ({ page, context }) => {
  const made = await library(context)
  const { town, lake } = seed(made)
  made.photos.state.stalled = new Set([town, lake])
  await openLibrary(page)
  await page.getByRole('button', { name: 'Select all' }).click()
  await press(page)
  await done(page, 'sea.png', 'hill.png')

  const other = await context.newPage()
  await other.goto('/photos/import', { timeout: 15_000 })
  await expect.poll(() => labels(other)).toEqual(['sea.png, Imported', 'hill.png, Imported', 'town.png', 'lake.png'])
  await pick(other, 'town.png', 'lake.png')
  await press(other)
  await expect(tile(other, 'lake.png, Importing')).toBeVisible()
  await expect(uploadRow(other, 'town.png')).toContainText('Waiting')
  expect(downloads(made)).toBe(4)

  made.photos.state.stalled.clear()
  await page.close()
  await done(other, 'town.png', 'lake.png')
  await expect.poll(() => labels(other)).toEqual(NAMES.map(name => `${name}, Imported`))
  expect(downloads(made)).toBe(6)
})

test('signed out in the middle of an import, what is listed stays under one line, and a sign-in finishes it', async ({ page, context }) => {
  const made = await library(context)
  const { sea } = seed(made)
  await openLibrary(page)
  await expect.poll(() => labels(page)).toEqual(NAMES)
  made.photos.state.stalled.add(sea)
  await pick(page, 'sea.png')
  await press(page)
  await expect(tile(page, 'sea.png, Importing')).toBeVisible()
  made.google.signOut()
  await pick(page, 'hill.png', 'town.png')
  await press(page)
  const line = page.getByRole('main').getByRole('status').filter({ hasText: 'Signed out of Google Photos.' })
  await expect(line).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('main').getByRole('gridcell')).toHaveCount(4)
  await go(page, 'Photos')
  await page.evaluate(() => {
    const alone = () => [...document.querySelectorAll('main button')].some(button => button.textContent === 'Sign in') && !document.querySelector('main [role="gridcell"]')
    new MutationObserver(() => alone() && Object.assign(globalThis, { __flashed: true })).observe(document.body, { childList: true, subtree: true })
  })
  await page.goBack({ timeout: 10_000 })
  await expect(line).toBeVisible()
  await expect(page.getByRole('main').getByRole('gridcell')).toHaveCount(4)
  expect(await page.evaluate(() => '__flashed' in globalThis)).toBe(false)

  made.photos.state.stalled.clear()
  await signInTo(page)
  await expect(line).toHaveCount(0)
  await done(page, 'sea.png', 'hill.png', 'town.png')
  await expect.poll(() => labels(page)).toEqual(['sea.png, Imported', 'hill.png, Imported', 'town.png, Imported', 'lake.png'])
  expect(framesAt(page)).toHaveLength(1)
  await expect(importGrid(page)).toBeVisible()
})

test('a photo whose import failed is marked as nothing, and picked again it is imported', async ({ page, context }) => {
  const made = await library(context)
  seed(made)
  await openLibrary(page)
  made.photos.state.fileStatus = 404
  await pick(page, 'sea.png')
  await press(page)
  await expect(uploadRow(page, 'sea.png')).toContainText('Failed', { timeout: 20_000 })
  await expect.poll(() => labels(page)).toEqual(NAMES)
  // Nothing is on its way any more, so the photo may be another account's.
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible()
  made.photos.state.fileStatus = null
  await pick(page, 'sea.png')
  await press(page)
  await expect(uploadRow(page, 'sea.png')).toContainText('Done', { timeout: 20_000 })
  await expect(page.getByRole('region', { name: 'Uploads' }).getByText('1 of 1', { exact: true })).toBeVisible()
  await expect.poll(() => labels(page)).toEqual(['sea.png, Imported', ...NAMES.slice(1)])
})

test('with the default storage signed out nothing is queued, which is said on any page, and signing in there on the spot lets the selection through', async ({ page, context }) => {
  const made = await library(context)
  seed(made)
  await shell(page)
  await addGoogle(page)
  await signInGoogle(page)
  await makeDefault(page)
  await stored(page)
  await openLibrary(page)
  await page.reload({ timeout: 15_000 })
  await expect.poll(() => labels(page)).toEqual(NAMES)
  made.google.signOut()
  const answered = Promise.withResolvers<void>()
  made.google.state.before = () => answered.promise
  await pick(page, 'sea.png', 'hill.png')
  await press(page)
  await go(page, 'Photos')
  answered.resolve()
  await expect(page.getByRole('alert')).toHaveText(`${GOOGLE}: Signed out`, { timeout: 15_000 })

  await page.goBack({ timeout: 10_000 })
  await pick(page, 'sea.png', 'hill.png')
  await press(page)
  const line = page.getByRole('main').getByRole('status')
  await expect(line).toHaveText(`${GOOGLE}: Signed outSign in again`, { timeout: 15_000 })
  await expect(importBar(page)).toContainText('2 selected')
  await expect(page.getByRole('region', { name: 'Uploads' })).toHaveCount(0)
  expect(downloads(made)).toBe(0)

  await signInTo(page, 'Sign in again')
  await expect(line).toHaveCount(0, { timeout: 15_000 })
  await press(page)
  await done(page, 'sea.png', 'hill.png')
  // The two photos, and the small pictures of both in one pack.
  await expect.poll(() => made.google.files()).toHaveLength(3)
})

test('with a folder as the default storage nothing is queued until it is chosen, and losing its access only holds an import back', async ({ page, context }) => {
  seed(await library(context))
  await openLibrary(page)
  type Storage = { add: (config: object) => Promise<string>, setPrimary: (id: string) => Promise<void>, linkFolder: (id: string, folder: FileSystemDirectoryHandle) => Promise<void> }
  type App = { state: () => { session: { storage: Storage } } }
  const id = await within(page.evaluate(async () => {
    const { storage } = (globalThis as unknown as { __driveApp: App }).__driveApp.state().session
    const added = await storage.add({ kind: 'local', name: 'Shelf', encrypted: false, mirror: false })
    await storage.setPrimary(added)
    return added
  }), 'add a folder')
  await pick(page, 'sea.png', 'hill.png')
  await press(page)
  const line = page.getByRole('main').getByRole('status')
  await expect(line).toHaveText('Shelf: No folder chosen on this deviceStorage')
  expect(await page.getByRole('alert').count()).toBe(0)
  await expect(page.getByRole('region', { name: 'Uploads' })).toHaveCount(0)

  // As after a restart of the browser, which asks again for a folder it was given access to.
  await within(page.evaluate(async folderId => {
    let access: PermissionState = 'prompt'
    Object.assign(FileSystemHandle.prototype, { queryPermission: async () => access, requestPermission: async () => (access = 'granted') })
    Object.assign(globalThis, { __lose: () => (access = 'prompt') })
    const { storage } = (globalThis as unknown as { __driveApp: App }).__driveApp.state().session
    await storage.linkFolder(folderId, await navigator.storage.getDirectory())
  }, id), 'choose the folder')
  await press(page)
  await expect(line).toHaveText('ShelfAllow access')
  await line.getByRole('button', { name: 'Allow access' }).click()
  await expect(line).toHaveCount(0)
  await press(page)
  await done(page, 'sea.png', 'hill.png')

  // Lost again with photos waiting, long after the page asked.
  const rest = NAMES.filter(name => name !== 'sea.png' && name !== 'hill.png')
  await within(page.evaluate(async names => {
    const realm = globalThis as unknown as { __driveApp: { state: () => { session: Session } }, __lose: () => void }
    const { uploads, googlePhotos } = realm.__driveApp.state().session
    const found = []
    for (let cursor: string | null = null, first = true; first || cursor !== null; first = false) {
      const { photos, next } = await googlePhotos()!.page(cursor)
      found.push(...photos)
      cursor = next
    }
    realm.__lose()
    await uploads.add(found.filter(({ name }) => names.includes(name)).map(({ key, name, size, takenAt }) => (
      { origin: { source: 'google-photos' as const, key }, name, size, modifiedAt: takenAt, path: ['Photos'] }
    )), null)
  }, rest), 'import the others')
  const panel = page.getByRole('region', { name: 'Uploads' })
  await expect(panel.getByText('Shelf is not ready.', { exact: true })).toBeVisible()
  await expect(panel.getByText('failed')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Storage', exact: true }).click()
  await page.getByRole('listitem', { name: 'Shelf', exact: true }).getByRole('button', { name: 'Allow access' }).click()
  await done(page, ...rest)
  await expect(panel.getByText('Shelf is not ready.', { exact: true })).toHaveCount(0)
})

test('by keyboard the grid goes on after Clear selection and after an import', async ({ page, context }) => {
  seed(await library(context))
  await openLibrary(page)
  await expect.poll(() => labels(page)).toEqual(NAMES)
  const grid = page.getByRole('main').getByRole('grid')
  for (const name of ['Clear selection', 'Import']) {
    await pick(page, 'sea.png')
    await importBar(page).getByRole('button', { name }).focus()
    await page.keyboard.press('Enter')
    await expect(importBar(page)).toHaveCount(0)
    await expect(grid).toBeFocused()
  }
  await done(page, 'sea.png')
})
