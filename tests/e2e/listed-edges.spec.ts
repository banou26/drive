// Files that lie in a folder on this device, which has no trash, through what a person clicks and types.
import type { Page } from '@playwright/test'

import { field, go, save } from '../e2e-storage/rig'
import { barAction, expect, grid, newFolder, row, rowMenu, shell, test, within } from './fixture'

test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium hands a page a folder')

/** What lies in the folder that the picker answers, by path. A file can go while it is read, and is not there then. */
const onDisk = (page: Page) => within(page.evaluate(async () => {
  const found: Record<string, string> = {}
  const walk = async (folder: FileSystemDirectoryHandle, at: string) => {
    for await (const [name, handle] of (folder as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      const reading = handle.kind === 'directory'
        ? walk(handle as FileSystemDirectoryHandle, `${at}${name}/`)
        : (handle as FileSystemFileHandle).getFile().then(file => file.text()).then(text => void (found[`${at}${name}`] = text))
      await reading.catch(() => {})
    }
  }
  await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true }), '')
  return found
}), 'read the picked folder')

/** Saves `files` in that folder, as another app does. */
const saved = (page: Page, files: Record<string, string>) => within(page.evaluate(async entries => {
  const picked = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true })
  for (const [at, text] of entries) {
    let folder = picked
    const names = at.split('/')
    for (const name of names.slice(0, -1)) folder = await folder.getDirectoryHandle(name, { create: true })
    const writable = await (await folder.getFileHandle(names.at(-1)!, { create: true })).createWritable()
    await writable.write(text)
    await writable.close()
  }
}, Object.entries(files)), 'write to the picked folder')

const scanned = (page: Page) => within(page.evaluate(() =>
  (globalThis as unknown as { __driveApp: { state: () => { session: { crawl: { refresh: () => Promise<void> } } } } }).__driveApp.state().session.crawl.refresh()), 'a scan')

const listed = async (page: Page, files: Record<string, string>) => {
  await page.context().addInitScript(() => {
    Object.assign(window, {
      showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true }),
    })
  })
  await shell(page)
  await saved(page, files)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  await field(page, 'Kind').selectOption({ label: 'Folder on this device' })
  await field(page, 'Name').fill('Disk')
  await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click()
  await expect(page.getByRole('dialog')).toContainText('picked')
  await save(page)
  await go(page, 'Files')
}

test('a file that is not counted in the question before a folder is deleted for good is not deleted', async ({ page }) => {
  await listed(page, { 'trip/a.txt': 'a', 'trip/b.txt': 'b', 'note.txt': 'n' })
  await rowMenu(page, 'trip', 'Delete forever')
  const confirm = page.getByRole('dialog', { name: 'Delete forever' })
  await expect(confirm).toContainText('2 items will be deleted for good.')
  await saved(page, { 'trip/the only photo.jpg': 'just copied here' })
  await scanned(page)
  const said = await confirm.textContent()
  await confirm.getByRole('button', { name: 'Delete forever' }).click()
  await expect(confirm).toHaveCount(0)
  await expect.poll(async () => Object.keys(await onDisk(page)).filter(at => /^trip\/[ab]/.test(at))).toEqual([])
  if (said?.includes('2 items')) expect(await onDisk(page)).toEqual({ 'note.txt': 'n', 'trip/the only photo.jpg': 'just copied here' })
})

test('a file that was given another name with the keyboard is still the one the keyboard is on', async ({ page }) => {
  await listed(page, { 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' })
  await row(page, 'b.txt').click()
  await grid(page).press('F2')
  const dialog = page.getByRole('dialog', { name: 'Rename' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('b2.txt')
  await dialog.getByRole('textbox', { name: 'Name' }).press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(row(page, 'b2.txt')).toBeVisible()
  await grid(page).press('Delete')
  await expect(page.getByRole('dialog', { name: 'Delete forever' })).toContainText('1 item will be deleted for good.')
  await expect(page.getByRole('status').filter({ hasText: '0 items' })).toHaveCount(0)
})

test('what goes wrong with a new name is told, also when the dialog is closed meanwhile', async ({ page }) => {
  await listed(page, Object.fromEntries(Array.from({ length: 30 }, (_, at) => [`trip/${at}.txt`, `${at}`])))
  await expect(row(page, 'trip')).toBeVisible()
  await saved(page, { 'trip/29.txt': 'saved again after it was listed' })
  await rowMenu(page, 'trip', 'Rename')
  const dialog = page.getByRole('dialog', { name: 'Rename' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('tour')
  await dialog.getByRole('button', { name: 'Rename' }).click()
  await page.keyboard.press('Escape')
  const left = async () => Object.keys(await onDisk(page)).filter(at => at.startsWith('trip/'))
  await expect.poll(left, { timeout: 20_000 }).toEqual(['trip/29.txt'])
  await expect(page.getByRole('alert')).toHaveCount(1)
})

test('what could not be deleted is told, also on another page', async ({ page }) => {
  await listed(page, Object.fromEntries(Array.from({ length: 30 }, (_, at) => [`trip/${at}.txt`, `${at}`])))
  await expect(row(page, 'trip')).toBeVisible()
  await saved(page, { 'trip/29.txt': 'saved again after it was listed' })
  await rowMenu(page, 'trip', 'Delete forever')
  await page.getByRole('dialog', { name: 'Delete forever' }).getByRole('button', { name: 'Delete forever' }).click()
  await go(page, 'Storage')
  await expect(page.getByRole('alert')).toHaveCount(1, { timeout: 20_000 })
  expect(await onDisk(page)).toEqual({ 'trip/29.txt': 'saved again after it was listed' })
})

test('of a selection that could only be moved in part, what did move is told, and can be undone', async ({ page }) => {
  await listed(page, { 'b.txt': 'b' })
  await newFolder(page, 'Mine')
  await newFolder(page, 'Other')
  await within(page.evaluate(async () => {
    await (await (await navigator.storage.getDirectory()).getDirectoryHandle('picked')).removeEntry('b.txt')
  }), 'remove the file from the picked folder')
  await row(page, 'Other').click()
  await row(page, 'b.txt').click({ modifiers: ['ControlOrMeta'] })
  await barAction(page, 'Move')
  const move = page.getByRole('dialog', { name: 'Move to' })
  await move.getByRole('radio', { name: 'Mine' }).click()
  await move.getByRole('button', { name: 'Move', exact: true }).click()
  const told = page.getByRole('alert')
  await expect(told).toContainText('"b.txt" has changed or is gone. 1 item moved to Mine')
  await expect(row(page, 'Other')).toHaveCount(0)
  await told.getByRole('button', { name: 'Undo' }).click()
  await expect(row(page, 'Other')).toBeVisible()
})
