// A folder on this device that is kept like Drive, in a real browser: its private file system stands in for the disk, whose
// handles do the same but for asking a person first.
import type { BrowserContext, Page } from '@playwright/test'

import { go, storageMenu } from '../e2e-storage/rig'
import { enableBackground, openBackground } from './background-helpers'
import { diskFile, expect, fake, row, rowMenu, shell, test, upload, uploadRow, within } from './fixture'
import { addFolder, folderRow } from './folder-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium hands a page a folder')

/** What a person's own programs do in the folder: a text for each path, `null` to remove it. */
const change = (page: Page, files: Record<string, string | null>) =>
  within(page.evaluate(async changes => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('disk', { create: true })
    for (const [path, text] of Object.entries(changes)) {
      let dir = root
      const names = path.split('/')
      const name = names.pop() ?? ''
      for (const each of names) dir = await dir.getDirectoryHandle(each, { create: true })
      if (text === null) {
        await dir.removeEntry(name)
        continue
      }
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable()
      await writable.write(text)
      await writable.close()
    }
  }, files), 'a change in the folder')

/** The folder as a person sees it: the text of each file by its path, none for one that Drive moves at that moment. */
const disk = (page: Page) =>
  within(page.evaluate(async () => {
    type Entries = { entries: () => AsyncIterable<[string, FileSystemDirectoryHandle | FileSystemFileHandle]> }
    const found: Record<string, string> = {}
    const walk = async (dir: FileSystemDirectoryHandle, at: string) => {
      for await (const [name, handle] of (dir as unknown as Entries).entries()) {
        if (name.startsWith('.')) continue
        if (handle.kind === 'directory') await walk(handle, `${at}${name}/`)
        else found[`${at}${name}`] = await handle.getFile().then(file => file.text()).catch(() => '')
      }
    }
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('disk', { create: true }), '')
    return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)))
  }), 'a look at the folder')

const pickDisk = (context: BrowserContext) => context.addInitScript(() => {
  Object.assign(window, { showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('disk', { create: true }) })
})

/** How much this browser keeps about folders, in every library. */
const keptInBrowser = (page: Page) =>
  within(page.evaluate(async () => {
    const settled = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const kept = { folders: 0, agreed: 0 }
    for (const { name } of await indexedDB.databases()) {
      if (!name?.startsWith('drive:')) continue
      const db = await settled(indexedDB.open(name))
      for (const store of ['folders', 'agreed'] as const) kept[store] += await settled(db.transaction(store).objectStore(store).count())
      db.close()
    }
    return kept
  }), 'a look at what the browser keeps')

test('a folder and Drive get each other\'s files, and each change after that, also one made while Drive was closed', async ({ context, page }) => {
  await pickDisk(context)
  await shell(page)
  await change(page, { 'notes.txt': 'of the folder', 'trip/old/plan.txt': 'deep' })
  await upload(page, [diskFile('drive.txt', 'of Drive')])
  await expect(uploadRow(page, 'drive.txt')).toContainText('Done')

  const question = await addFolder(page)
  await expect(question).toContainText('Add 2 files (17 B) from this folder to Drive, and 1 file (8 B) from Drive to this folder?')
  await question.getByRole('button', { name: 'Add' }).click()
  await expect(folderRow(page)).toContainText('Folder on this device · Syncs both ways')
  await expect(folderRow(page)).toContainText('Up to date', { timeout: 20_000 })
  expect(await disk(page)).toEqual({ 'drive.txt': 'of Drive', 'notes.txt': 'of the folder', 'trip/old/plan.txt': 'deep' })

  await go(page, 'Files')
  await expect(row(page, 'trip')).toBeVisible()
  await rowMenu(page, 'drive.txt', 'Move to trash')
  await expect.poll(() => disk(page), { timeout: 20_000 }).toEqual({ 'notes.txt': 'of the folder', 'trip/old/plan.txt': 'deep' })
  await change(page, { 'new.txt': 'new', 'notes.txt': 'changed in the folder' })
  await expect(row(page, 'new.txt')).toBeVisible({ timeout: 40_000 })

  // The folder is known again after a reload, with what was agreed: a file that is gone by then was deleted, not missed.
  await page.goto('/privacy')
  await change(page, { 'new.txt': null })
  await shell(page)
  await expect(row(page, 'new.txt')).toHaveCount(0, { timeout: 20_000 })
  await go(page, 'Storage')
  await expect(folderRow(page)).toContainText('Up to date', { timeout: 20_000 })
  expect(await disk(page)).toEqual({ 'notes.txt': 'changed in the folder', 'trip/old/plan.txt': 'deep' })
})

test('one of two tabs keeps the folder, the other shows how it stands and goes on once the first is closed', async ({ context, page }) => {
  await pickDisk(context)
  await shell(page)
  await change(page, { 'a.txt': 'one' })
  await (await addFolder(page)).getByRole('button', { name: 'Add' }).click()
  await expect(folderRow(page)).toContainText('Up to date', { timeout: 20_000 })
  const other = await context.newPage()
  await shell(other)
  await go(other, 'Storage')
  await expect(folderRow(other)).toContainText('Up to date', { timeout: 20_000 })
  await page.close()
  await change(other, { 'b.txt': 'two' })
  await go(other, 'Files')
  await expect(row(other, 'b.txt')).toBeVisible({ timeout: 40_000 })
})

test('the background page syncs a file added after the last tab closes, and Stop returns the folder to Drive', async ({ context, page }) => {
  test.setTimeout(90_000)
  await pickDisk(context)
  await enableBackground(context)
  await shell(page)
  await change(page, { 'a.txt': 'one' })
  await (await addFolder(page)).getByRole('button', { name: 'Add' }).click()
  await expect(folderRow(page)).toContainText('Up to date', { timeout: 20_000 })
  await expect(page.getByRole('switch', { name: 'Sync and upload with this tab closed' })).toBeChecked()
  const hidden = await openBackground(context)
  const owner = (tab: Page) => tab.evaluate(async () => {
    const { held } = await navigator.locks.query()
    const folder = held?.filter(lock => lock.name?.startsWith('drive:folder:')) ?? []
    return folder.length === 1 ? folder[0]?.clientId : null
  })
  const first = await owner(page)
  expect(first).toBeTruthy()
  await page.close()
  await change(hidden, { 'b.txt': 'two' })
  await expect.poll(async () => (await fake(hidden, 'objectUrls')).length, { timeout: 40_000 }).toBe(2)
  const second = await owner(hidden)
  expect(second).toBeTruthy()
  expect(second).not.toEqual(first)
  const again = await context.newPage()
  await shell(again)
  await expect(row(again, 'b.txt')).toHaveCount(1)
  expect(await owner(again)).toBe(second)
  await hidden.close()
  await change(again, { 'c.txt': 'three' })
  await expect(row(again, 'c.txt')).toBeVisible({ timeout: 40_000 })
  expect(await disk(again)).toEqual({ 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three' })
})

test('a folder that is emptied at once is asked about, and one that is removed stays as it is', async ({ context, page }) => {
  await pickDisk(context)
  await shell(page)
  const files = { 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three', 'd.txt': 'four' }
  await change(page, files)
  await (await addFolder(page)).getByRole('button', { name: 'Add' }).click()
  await expect(folderRow(page)).toContainText('Up to date', { timeout: 20_000 })
  await change(page, Object.fromEntries(Object.keys(files).map(path => [path, null])))
  await expect(folderRow(page)).toContainText('This is not the folder from before.', { timeout: 40_000 })
  await folderRow(page).getByRole('button', { name: 'Use this one' }).click()
  await expect.poll(() => disk(page), { timeout: 20_000 }).toEqual(files)
  await expect(folderRow(page)).toContainText('Up to date', { timeout: 20_000 })

  await storageMenu(page, 'My files', 'Remove')
  const confirm = page.getByRole('dialog', { name: 'Remove folder' })
  await expect(confirm).toContainText('This folder will no longer be synced. All files stay, here and in Drive.')
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await expect(folderRow(page)).toHaveCount(0)
  expect(await disk(page)).toEqual(files)
  expect(await keptInBrowser(page)).toEqual({ folders: 0, agreed: 0 })
  await go(page, 'Files')
  for (const name of Object.keys(files)) await expect(row(page, name)).toBeVisible()
})
