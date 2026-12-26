// Drive's picker as another app shows it, with nothing of Drive's own page around it. What is ticked there gets a link only
// at the press of a button, the app gets all of them in one call, and there is a way out of every page it can show.
import type { BrowserContext, Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { readHeifExif } from '../../src/media/heif'
import { barAction, boot, cutFkn, diskFile, expect, fake, newFolder, row, rowMenu, shell, test, upload, uploadRow, within } from './fixture'
import { folderWith, linkDialog, listed, saved, signedOut } from './link-helpers'
import { daysFrom, stored, tile } from './photo-helpers'

type Link = { url: string, title: string }

const openPicker = async (page: Page, query = '') => {
  await page.goto(`/picker/index.html${query}`)
  await expect(page.getByRole('grid')).toBeVisible()
}

const entry = (page: Page, name: string) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) })

const tick = (page: Page, name: string) => entry(page, name).getByRole('checkbox')

const attach = (page: Page) => page.getByRole('button', { name: /attach|preparing/i })

const told = (page: Page) =>
  within(page.evaluate(() => (globalThis as unknown as { __heard: Array<Link[] | 'cancel'> }).__heard), 'what the app was told')

/** Presses the button and answers the links the app gets for it. */
const attached = async (page: Page): Promise<Link[]> => {
  const before = (await told(page)).length
  await attach(page).click()
  await expect.poll(async () => (await told(page)).length, { timeout: 20_000 }).toBe(before + 1)
  return (await told(page)).at(-1) as Link[]
}

/** Holds what the page stores until the function it answers is called. */
const hold = async (page: Page) => {
  await page.evaluate(() => {
    const scope = globalThis as unknown as { __driveFake: { hold: (member: string) => () => void }, __release: () => void }
    scope.__release = scope.__driveFake.hold('files.write')
  })
  return () => page.evaluate(() => (globalThis as unknown as { __release: () => void }).__release())
}

const visit = async (page: Page, { url }: Link) => {
  const { origin, pathname, hash } = new URL(url)
  expect(origin).toBe('https://drive.fkn.app')
  await boot(page, `${pathname}${hash}`)
}

/** notes.txt beside the folder Trip, which holds a.txt, b.txt and the empty folder Later. */
const stock = async (page: Page) => {
  await shell(page)
  await upload(page, [diskFile('notes.txt', 'packing list')])
  await expect(uploadRow(page, 'notes.txt')).toContainText('Done')
  await folderWith(page, 'Trip', [['a.txt', 'first day'], ['b.txt', 'second day']])
  await newFolder(page, 'Later')
  await stored(page)
}

test('a file and a folder ticked there become links, which open for anyone', async ({ page, context }) => {
  await stock(page)
  await openPicker(page)
  await expect(attach(page)).toBeDisabled()
  await tick(page, 'notes.txt').check()
  await page.getByRole('button', { name: 'Files' }).click()
  await tick(page, 'Trip').check()
  await expect(attach(page)).toHaveText('Share and attach 2')
  await expect(page.getByText('Anyone with the link can open it.')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Include places' })).toHaveCount(0)
  expect(await told(page)).toEqual([])

  const [file, folder] = await attached(page) as [Link, Link]
  expect([file.title, folder.title]).toEqual(['notes.txt', 'Trip'])
  const other = await signedOut(page, context)
  await visit(other, file)
  const { name, bytes } = await saved(other, () => other.getByRole('button', { name: 'Download', exact: true }).click())
  expect([name, bytes.toString()]).toEqual(['notes.txt', 'packing list'])
  await visit(other, folder)
  await expect(other.getByRole('heading', { name: 'Trip', level: 1 })).toBeVisible()
  await expect(listed(other)).toHaveText(['Later', 'a.txt', 'b.txt'])
})

test('links the app does not take are offered again, and nothing the app says is shown', async ({ page }) => {
  await stock(page)
  await openPicker(page, '?answer=no')
  await tick(page, 'notes.txt').check()
  const [first] = await attached(page)
  await expect(page.getByRole('alert')).toHaveText('The message cannot take these. Pick fewer.')
  await expect(entry(page, 'notes.txt')).toContainText('Shared')
  await expect(attach(page)).toHaveText('Attach')
  expect(await attached(page)).toEqual([first])

  await openPicker(page, '?answer=words')
  await tick(page, 'notes.txt').check()
  expect(await attached(page)).toEqual([first])
  await expect(page.getByRole('alert')).toHaveText('These could not be attached. Try again.')
})

test('the app gets nothing once the picker is left, also while the links are being made', async ({ page }) => {
  await stock(page)
  await openPicker(page)
  await tick(page, 'notes.txt').check()
  const release = await hold(page)
  await attach(page).click()
  await expect(attach(page)).toHaveText('Preparing')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await release()
  await expect(attach(page)).toHaveText('Attach')
  expect(await told(page)).toEqual(['cancel'])
})

test('the app gets the links once, however often the button is pressed while they are being made', async ({ page }) => {
  await stock(page)
  await openPicker(page)
  await tick(page, 'notes.txt').check()
  const release = await hold(page)
  await attach(page).click()
  await expect(attach(page)).toHaveText('Preparing')
  await attach(page).dispatchEvent('click')
  await release()
  await expect(attach(page)).toHaveText('Attach')
  expect((await told(page)).length).toBe(1)
})

test('it gets none when one of them was stopped in Drive while the others were made', async ({ page, context }) => {
  await stock(page)
  const picker = await context.newPage()
  await openPicker(picker)
  await tick(picker, 'a.txt').check()
  await attached(picker)
  await tick(picker, 'notes.txt').check()
  const release = await hold(picker)
  await attach(picker).click()
  await expect(attach(picker)).toHaveText('Preparing')
  await page.goto('/files')
  await row(page, 'Trip').getByText('Trip', { exact: true }).dblclick()
  await rowMenu(page, 'a.txt', 'Share')
  await linkDialog(page).getByRole('button', { name: 'Stop sharing' }).click()
  await expect(entry(picker, 'a.txt')).not.toContainText('Shared', { timeout: 20_000 })
  await release()
  await expect(picker.getByRole('alert')).toHaveText('These could not be attached. Try again.')
  expect((await told(picker)).length).toBe(1)
})

test('it says that storage is full while the links wait for room', async ({ page }) => {
  await stock(page)
  await openPicker(page)
  await fake(page, 'setQuotaLimit', 1)
  await tick(page, 'notes.txt').check()
  await attach(page).click()
  await expect(page.getByRole('alert')).toHaveText('Storage is full.', { timeout: 20_000 })
  expect(await told(page)).toEqual([])
})

test('the list is one stop for the keyboard, which keeps its place in and out of a folder and after a refusal', async ({ browserName, page }) => {
  // On a Mac, Safari's Tab alone goes to text fields only.
  const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  await stock(page)
  await page.goto('/files')
  await newFolder(page, 'Boat')
  await stored(page)
  await openPicker(page, '?answer=no')
  const list = page.getByRole('grid')
  const on = async (name: string) => {
    await expect(list).toBeFocused()
    await expect(list).toHaveAttribute('aria-activedescendant', await entry(page, name).getAttribute('id') ?? '')
  }
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key)
  }
  await page.getByRole('button', { name: 'Files' }).click()
  await press(tab, tab)
  await on('Boat')
  await press('ArrowDown')
  await on('Trip')
  await press('Enter')
  await expect(entry(page, 'a.txt')).toBeVisible()
  await on('Later')
  await press('End', 'ArrowUp', ' ')
  await on('a.txt')
  await expect(tick(page, 'a.txt')).toBeChecked()
  await press(tab, 'Enter')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(attach(page)).toBeFocused()
  await press(`Shift+${tab}`, `Shift+${tab}`, 'Enter')
  await on('Trip')
})

test('a key held down goes into one folder and ticks one row, and Tab goes on', async ({ page }) => {
  await stock(page)
  await openPicker(page)
  const list = page.getByRole('grid')
  const holdDown = async (key: string) => {
    for (let sent = 0; sent < 2; sent++) await page.keyboard.down(key)
    await page.keyboard.up(key)
  }
  await page.getByRole('button', { name: 'Files' }).click()
  await list.focus()
  await page.keyboard.down('Enter')
  await expect(entry(page, 'Later')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(attach(page)).toBeDisabled()
  await holdDown(' ')
  await expect(tick(page, 'a.txt')).toBeChecked()
  await page.getByRole('button', { name: 'Back' }).focus()
  await holdDown('Tab')
  await expect(list).not.toBeFocused()
})

test('it takes no more than the app does, finds files in every folder, and closes at Escape', async ({ page }) => {
  await stock(page)
  await openPicker(page, '?max=1')
  await tick(page, 'notes.txt').check()
  await expect(tick(page, 'a.txt')).toBeDisabled()
  await expect(entry(page, 'a.txt')).toHaveAttribute('aria-disabled', 'true')
  await expect(entry(page, 'notes.txt')).not.toHaveAttribute('aria-disabled')
  await tick(page, 'notes.txt').uncheck()
  await expect(tick(page, 'a.txt')).toBeEnabled()

  await page.getByRole('button', { name: 'Files' }).click()
  await page.getByRole('button', { name: 'Open Trip' }).click()
  await expect(page.getByRole('row')).toHaveText([/^Later/, /^a\.txt/, /^b\.txt/])
  await expect(entry(page, 'Later')).toContainText('Empty')
  await expect(tick(page, 'Later')).toBeDisabled()
  // It can still be opened.
  await expect(entry(page, 'Later')).not.toHaveAttribute('aria-disabled')
  await page.getByRole('button', { name: 'Back' }).click()
  const search = page.getByRole('searchbox', { name: 'Search' })
  await search.fill('b.t')
  await expect(page.getByRole('row')).toHaveText([/^b\.txt/])
  // This one ends a word that is being composed.
  await search.evaluate(input => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })))
  await expect(search).toHaveValue('b.t')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('row')).toHaveText([/^Trip/, /^notes\.txt/])
  expect(await told(page)).toEqual([])
  await page.keyboard.press('Escape')
  expect(await told(page)).toEqual(['cancel'])
})

test('a search begins at the top of what it finds, wherever the list was', async ({ page }) => {
  await shell(page)
  await fake(page, 'seedPhotos', 60, { days: daysFrom('2026-12-20', 2) })
  await openPicker(page)
  await page.getByRole('grid').press('End')
  await expect(page.getByText('photo-00001.png')).toHaveCount(0)
  await page.getByRole('searchbox', { name: 'Search' }).fill('photo')
  await expect(page.getByText('photo-00001.png')).toBeVisible()
})

test('what another device stores is there once the person is back, and leaves the list where it was', async ({ page }) => {
  await shell(page)
  await fake(page, 'seedPhotos', 60, { days: ['2026-12-20'] })
  await openPicker(page)
  const list = page.getByRole('grid')
  await page.getByRole('row').first().getByRole('checkbox').check()
  await list.evaluate(element => {
    element.scrollTop = 1_500
  })
  await expect(list).toHaveAttribute('aria-rowcount', '60')
  await fake(page, 'seedSynthetic', 'later.bin', 10, '00')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(list).toHaveAttribute('aria-rowcount', '61')
  expect(Math.abs(await list.evaluate(element => element.scrollTop) - 1_500)).toBeLessThanOrEqual(56)
})

const NAME = 'harbour.heic'
const PLACED = readFileSync(new URL('./media/harbour-placed.heic', import.meta.url))

/** Whether the photo that a link hands out says where it was taken. */
const saysWhere = async (context: BrowserContext, link: Link) => {
  const other = await context.newPage()
  await visit(other, link)
  if (link.title !== NAME) await tile(other, NAME).click()
  const { bytes } = await saved(other, () => other.getByRole('button', { name: 'Download', exact: true }).last().click())
  await other.close()
  const { place } = await readHeifExif((offset, length) => Promise.resolve(new Uint8Array(bytes.subarray(offset, offset + length))), bytes.length)
  return place !== undefined
}

test('a photo and an album go without the places they were taken at, unless those are asked for', async ({ page, context }) => {
  await shell(page, '/photos')
  await upload(page, [diskFile(NAME, PLACED)])
  await expect(uploadRow(page, NAME)).toContainText('Done', { timeout: 20_000 })
  await tile(page, NAME).getByRole('checkbox').click()
  await barAction(page, 'Add to album')
  const album = page.getByRole('dialog', { name: 'Add to album' })
  await album.getByRole('textbox', { name: 'New album' }).fill('Harbours')
  await album.getByRole('button', { name: 'Create' }).click()
  await expect(album).toHaveCount(0)
  await stored(page)

  await openPicker(page)
  const places = page.getByRole('checkbox', { name: 'Include places' })
  await tick(page, NAME).check()
  await expect(places).not.toBeChecked()
  const [photo] = await attached(page) as [Link]
  await expect(entry(page, NAME)).toContainText('Shared')
  await expect(entry(page, NAME)).not.toContainText('Includes places')
  await tick(page, NAME).uncheck()
  await page.getByRole('button', { name: 'Albums' }).click()
  await tick(page, 'Harbours').check()
  await places.check()
  const [all] = await attached(page) as [Link]
  await expect(entry(page, 'Harbours')).toContainText('Includes places')
  expect([await saysWhere(context, photo), await saysWhere(context, all)]).toEqual([false, true])
})

// What Google Takeout puts beside a photo says where it was taken too, but nothing asks for that.
test('a place asked for with a photo does not go out with a file ticked in its stead', async ({ page, context }) => {
  await shell(page)
  await upload(page, [diskFile(NAME, PLACED), diskFile('harbour.json', JSON.stringify({ title: NAME, photoTakenTime: { timestamp: '1714946889' }, geoData: { latitude: 12.5824388, longitude: 98.1348416 } }))])
  for (const name of [NAME, 'harbour.json']) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
  await stored(page)
  await openPicker(page)
  const places = page.getByRole('checkbox', { name: 'Include places' })
  await tick(page, NAME).check()
  await places.check()
  await tick(page, NAME).uncheck()
  await tick(page, 'harbour.json').check()
  await expect(places).toHaveCount(0)
  const [link] = await attached(page) as [Link]
  const other = await context.newPage()
  await visit(other, link)
  const { bytes } = await saved(other, () => other.getByRole('button', { name: 'Download', exact: true }).last().click())
  expect(bytes.toString()).toContain(NAME)
  expect(bytes.toString()).not.toContain('12.58')
})

test('files of one name say where they are, and an older link what it opens, in a narrow window too', async ({ page }) => {
  await shell(page)
  await folderWith(page, 'Summer trip', [[NAME, PLACED]])
  await stored(page)
  await page.goto('/files')
  await upload(page, [diskFile(NAME, PLACED)])
  await expect(uploadRow(page, NAME)).toContainText('Done', { timeout: 20_000 })
  await rowMenu(page, 'Summer trip', 'Share')
  await linkDialog(page).getByRole('checkbox', { name: 'Include places' }).check()
  await linkDialog(page).getByRole('button', { name: 'Create link' }).click()
  await expect(linkDialog(page).getByRole('textbox', { name: 'Link' })).toBeVisible({ timeout: 20_000 })
  await page.keyboard.press('Escape')
  await rowMenu(page, 'Summer trip', 'Rename')
  await page.getByRole('dialog').getByRole('textbox').fill('December')
  await page.keyboard.press('Enter')
  await stored(page)

  await page.setViewportSize({ width: 320, height: 560 })
  await openPicker(page)
  await page.getByRole('searchbox', { name: 'Search' }).fill('harbour')
  for (const where of ['Files · ', 'Files / December · ']) await expect(page.getByRole('row').filter({ hasText: `${NAME}${where}` })).toHaveCount(1)
  await page.getByRole('button', { name: 'Files' }).click()
  const facts = entry(page, 'December').getByText('Shared as Summer trip')
  await expect(facts).toHaveText(/^Shared as Summer trip · Includes places · 1 item · /)
  // Only the end may be cut off.
  expect(await facts.evaluate(line => {
    const text = line.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, text.data.indexOf(' · 1 item'))
    const [words, box] = [range.getBoundingClientRect(), line.getBoundingClientRect()]
    // Firefox puts words half a pixel below their line.
    return words.right <= box.right && words.bottom <= box.bottom + 1
  })).toBe(true)
})

test('someone signed out signs in there or leaves, and locked storage is unlocked there, also while links are made', async ({ page }) => {
  await stock(page)
  await fake(page, 'signOut')
  await page.goto('/picker/index.html')
  await expect(page.getByRole('button', { name: 'Sign in with FKN' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Cancel' }).click()
  expect(await told(page)).toEqual(['cancel', 'cancel'])
  await page.getByRole('button', { name: 'Sign in with FKN' }).click()
  await expect(entry(page, 'notes.txt')).toBeVisible()
  await fake(page, 'setLocked', true)
  await page.reload()
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(entry(page, 'notes.txt')).toBeVisible()

  await fake(page, 'setLocked', true)
  await tick(page, 'notes.txt').check()
  await attach(page).click()
  await expect(page.getByRole('alert')).toContainText('Your storage is locked.')
  expect(await told(page)).toEqual([])
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('grid')).toBeFocused()
  await expect.poll(() => told(page), { timeout: 20_000 }).toEqual([[{ title: 'notes.txt', url: expect.any(String) }]])
})

test('while FKN cannot be reached it says so and can be left, and the files come once it can', async ({ page }) => {
  const back = await cutFkn(page)
  await page.goto('/picker/index.html')
  await expect(page.getByText('FKN cannot be reached.')).toBeVisible()
  await expect(page.getByRole('button')).toHaveText(['Cancel'])
  await page.getByRole('button', { name: 'Cancel' }).click()
  expect(await told(page)).toEqual(['cancel'])
  await back()
  await expect(page.getByRole('grid')).toBeVisible()
})

test('a folder deleted in Drive meanwhile is left, and a file that was ticked in it gets no link', async ({ page, context }) => {
  await stock(page)
  const picker = await context.newPage()
  await openPicker(picker)
  for (const name of ['a.txt', 'notes.txt']) await tick(picker, name).check()
  await expect(attach(picker)).toHaveText('Share and attach 2')
  await picker.getByRole('button', { name: 'Files' }).click()
  await picker.getByRole('button', { name: 'Open Trip' }).click()
  await expect(entry(picker, 'a.txt')).toBeVisible()
  await page.goto('/files')
  await rowMenu(page, 'Trip', 'Move to trash')
  await expect(row(page, 'Trip')).toHaveCount(0)
  await stored(page)
  await expect(picker.getByRole('row')).toHaveText([/^notes\.txt/], { timeout: 15_000 })
  await expect(picker.getByRole('button', { name: 'Files' })).toHaveAttribute('aria-current', 'page')
  expect((await attached(picker)).map(({ title }) => title)).toEqual(['notes.txt'])
})
