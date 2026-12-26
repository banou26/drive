// A folder of this computer that is kept like Drive, on the disk and with the names, the clock and the other programs of the
// system the journey runs on. `folder.spec.ts` has the rest on the browser's private file system.
import type { BrowserContext, Page, TestInfo } from '@playwright/test'

import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'

import { chromium } from '@playwright/test'

import { detectChromePath } from '../../playwright.config'
import { go } from '../e2e-storage/rig'
import { diskFile, expect, rename, row, rowMenu, shell, test as base, upload, uploadRow, within } from './fixture'
import { addFolder, folderRow } from './folder-helpers'

const SLOW = { timeout: 60_000 }

base.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium hands a page a folder')

/** Writes into a new profile what Chrome keeps of a folder that a person allowed "on every visit". */
const allow = (profile: string, origin: string, folder: string) => {
  const now = String((Date.now() + 11_644_473_600_000) * 1000)
  const setting = (value: unknown) => ({ [`${origin},*`]: { last_modified: now, setting: value } })
  mkdirSync(join(profile, 'Default'), { recursive: true })
  writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({ profile: { content_settings: { exceptions: {
    file_system_access_extended_permission: setting(1),
    file_system_access_chooser_data: setting({ 'chosen-objects': [
      { 'display-name': basename(folder), 'is-directory': true, path: folder, readable: true, writable: true },
    ] }),
  } } } }))
}

type Taking = { __take?: (handle: Promise<FileSystemHandle | null>) => void, __folder?: Promise<FileSystemHandle | null> }

/** Makes the picker give the folder on the disk, which a page only gets from a person: here it is dropped on the page. */
const pickFrom = async (context: BrowserContext, folder: string) => {
  await context.addInitScript(() => {
    const page = window as unknown as Taking
    page.__folder = new Promise(resolve => {
      page.__take = resolve
    })
    for (const type of ['dragenter', 'dragover', 'drop'] as const) {
      window.addEventListener(type, event => {
        event.preventDefault()
        event.stopImmediatePropagation()
        const item = event.dataTransfer?.items[0] as DataTransferItem & { getAsFileSystemHandle: () => Promise<FileSystemHandle | null> }
        if (type === 'drop') page.__take?.(item.getAsFileSystemHandle())
      }, true)
    }
    Object.assign(window, { showDirectoryPicker: () => page.__folder })
  })
  return async (page: Page) => {
    const session = await context.newCDPSession(page)
    const data = { items: [], files: [folder], dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await session.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data })
    await session.detach()
    const permission = await within(page.evaluate(async () => {
      const handle = await (window as unknown as Taking).__folder as FileSystemHandle & { queryPermission: (options: { mode: 'readwrite' }) => Promise<string> }
      return handle.queryPermission({ mode: 'readwrite' })
    }), 'the folder')
    expect(permission).toBe('granted')
  }
}

/** The folder of a journey, by its long name: Windows has a short one too, and Chrome compares them as text. */
const folderOf = (info: TestInfo) => {
  const path = info.outputPath('My files')
  mkdirSync(path, { recursive: true })
  return realpathSync.native(path)
}

const test = base.extend({
  context: async ({ baseURL }, use, info) => {
    const profile = info.outputPath('profile')
    allow(profile, baseURL ?? '', folderOf(info))
    const executablePath = detectChromePath()
    const context = await chromium.launchPersistentContext(profile, {
      ...(executablePath ? { executablePath } : { channel: 'chromium' }),
      args: ['--mute-audio'],
      baseURL,
      headless: true,
      locale: 'en-US',
      viewport: { width: 1280, height: 720 },
    })
    await use(context)
    await context.close()
  },
})

const put = (folder: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
}

/** The paths of all files that a person sees in the folder. */
const names = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter(path => !path.startsWith('.'))
    .sort()

/** The text of each of them. */
const look = (folder: string) => Object.fromEntries(names(folder).map(path => [path, readFileSync(join(folder, path), 'utf8')]))

/** Waits until Storage says that these are not synced, and why. */
const expectSkipped = async (page: Page, state: string, files: Record<string, string>) => {
  await go(page, 'Storage')
  await expect(folderRow(page)).toContainText(state, SLOW)
  await folderRow(page).getByRole('button', { name: 'Show' }).click()
  const dialog = page.getByRole('dialog', { name: 'Not synced' })
  await expect(dialog.getByRole('listitem')).toHaveText(Object.entries(files).map(([path, why]) => path + why))
  await dialog.getByRole('button', { name: 'Done' }).click()
  await go(page, 'Files')
}

const upToDate = async (page: Page) => {
  await go(page, 'Storage')
  await expect(folderRow(page)).toContainText('Up to date', SLOW)
  await go(page, 'Files')
}

const start = async (context: BrowserContext, page: Page, folder: string, question: string, inDrive: Record<string, string> = {}) => {
  const drop = await pickFrom(context, folder)
  await shell(page)
  for (const [name, text] of Object.entries(inDrive)) {
    await upload(page, [diskFile(name, text)])
    await expect(uploadRow(page, name)).toContainText('Done')
  }
  await drop(page)
  const dialog = await addFolder(page)
  await expect(dialog).toContainText(question)
  await dialog.getByRole('button', { name: 'Add' }).click()
  await upToDate(page)
}

test('a folder of this computer and Drive get each other\'s changes, also of a name in its case alone', async ({ context, page }, info) => {
  test.setTimeout(300_000)
  const folder = folderOf(info)
  put(folder, { 'notes.txt': 'of the folder', 'trip/old/plan.txt': 'deep' })
  await start(context, page, folder, 'Add 2 files (17 B) from this folder to Drive')

  await upload(page, [diskFile('drive.txt', 'of Drive')])
  await expect(uploadRow(page, 'drive.txt')).toContainText('Done')
  await expect.poll(() => look(folder), SLOW).toEqual({ 'drive.txt': 'of Drive', 'notes.txt': 'of the folder', 'trip/old/plan.txt': 'deep' })

  // Of the other programs here. A file that is deleted while Drive still puts it there comes back.
  await upToDate(page)
  renameSync(join(folder, 'notes.txt'), join(folder, 'Notes.txt'))
  put(folder, { 'new.txt': 'new', 'trip/old/plan.txt': 'changed' })
  rmSync(join(folder, 'drive.txt'))
  await expect(row(page, 'Notes.txt')).toBeVisible(SLOW)
  await expect(row(page, 'new.txt')).toBeVisible(SLOW)
  await expect(row(page, 'drive.txt')).toHaveCount(0, SLOW)
  await expect(row(page, 'notes.txt')).toHaveCount(0)

  // Of Drive: a name that no system takes, and one that differs in its case alone, which stays as it is here.
  await rename(page, 'trip', 'journey')
  await rename(page, 'new.txt', 'NEW.txt')
  await rename(page, 'Notes.txt', 'What? 1:2.txt')
  const after = { 'What_ 1_2.txt': 'of the folder', 'journey/old/plan.txt': 'changed', 'new.txt': 'new' }
  await expect.poll(() => look(folder), SLOW).toEqual(after)
  await upToDate(page)
  expect(look(folder)).toEqual(after)
  for (const name of ['What? 1:2.txt', 'NEW.txt']) await expect(row(page, name)).toBeVisible()

  await rowMenu(page, 'journey', 'Move to trash')
  await expect.poll(() => look(folder), SLOW).toEqual({ 'What_ 1_2.txt': 'of the folder', 'new.txt': 'new' })
})

test('a script that is another one in Drive is set aside once, and not again and again', async ({ context, page }, info) => {
  test.setTimeout(300_000)
  const folder = folderOf(info)
  put(folder, { 'tool.py': 'of the folder' })
  await start(context, page, folder, 'Add 1 file (13 B) from this folder to Drive, and 1 file (8 B) from Drive to this folder?', { 'tool.py': 'of Drive' })
  const both = [[expect.stringMatching(/^tool \(conflict [-\d]+\)\.py$/), 'of the folder'], ['tool.py', 'of Drive']]
  expect(Object.entries(look(folder))).toEqual(both)
  await page.waitForTimeout(10_000)
  expect(Object.entries(look(folder))).toEqual(both)
})

test('a file that cannot be opened is named in Storage, and follows once it can be', async ({ context, page }, info) => {
  test.skip(process.platform === 'win32', 'Windows has other rights')
  test.setTimeout(300_000)
  const folder = folderOf(info)
  put(folder, { 'notes.txt': 'of the folder' })
  await start(context, page, folder, 'Add 1 file (13 B) from this folder to Drive')

  put(folder, { 'new.txt': 'new', 'private.txt': 'letters' })
  chmodSync(join(folder, 'private.txt'), 0)
  await expect(row(page, 'new.txt')).toBeVisible(SLOW)
  await expectSkipped(page, '1 file left', { 'private.txt': 'In use, or cannot be opened.' })
  chmodSync(join(folder, 'private.txt'), 0o644)
  await expect(row(page, 'private.txt')).toBeVisible({ timeout: 120_000 })
  await upToDate(page)
})

test('what has too long a path for Windows is neither deleted in Drive nor in the way of the rest', async ({ context, page }, info) => {
  test.skip(process.platform !== 'win32', 'only Windows has so low a limit')
  test.setTimeout(300_000)
  const folder = folderOf(info)
  /** The name of a file in `dir` whose path has that many characters in all. */
  const named = (dir: string, length: number) => `${'x'.repeat(length - join(folder, dir, '.txt').length)}.txt`
  const [deep, deeper] = [named('trip', 255), named('trip to Lisbon', 270)]
  put(folder, { [`trip/${deep}`]: 'deep', 'trip/a.txt': 'one', 'b.txt': 'two' })
  await start(context, page, folder, 'Add 3 files (10 B) from this folder to Drive')

  renameSync(join(folder, 'trip'), join(folder, 'trip to Lisbon'))
  await expect(row(page, 'trip to Lisbon')).toBeVisible(SLOW)
  await row(page, 'trip to Lisbon').dblclick()
  await upload(page, [diskFile(deeper, 'of Drive'), diskFile('c.txt', 'of Drive')])
  await expect.poll(() => names(folder), SLOW).toEqual(['b.txt', 'trip to Lisbon/a.txt', 'trip to Lisbon/c.txt', `trip to Lisbon/${deep}`])
  for (const name of [deep, deeper, 'a.txt', 'c.txt']) await expect(row(page, name)).toBeVisible()
  const why = 'The path is too long for this computer.'
  await expectSkipped(page, 'Up to date, except 2 items', { [`trip to Lisbon/${deep}`]: why, [`trip to Lisbon/${deeper}`]: why })
  await page.getByRole('link', { name: 'Trash' }).click()
  await expect(page.getByText('Trash is empty')).toBeVisible()

  renameSync(join(folder, 'trip to Lisbon'), join(folder, 'trip'))
  await go(page, 'Files')
  await expect(row(page, 'trip')).toBeVisible(SLOW)
  await row(page, 'trip').dblclick()
  await rename(page, deep, 'd.txt')
  await expect.poll(() => look(folder), SLOW).toMatchObject({ 'trip/a.txt': 'one', 'trip/c.txt': 'of Drive', 'trip/d.txt': 'deep' })
})

/** Opens a file, or makes it, as Outlook does: no other program reads, writes or deletes it until it is let go. */
const openAlone = async (path: string) => {
  const held = spawn('powershell', ['-NoProfile', '-Command', [
    `$file = [IO.File]::Open('${path}', 'OpenOrCreate', 'ReadWrite', 'None')`,
    '$text = [Text.Encoding]::ASCII.GetBytes("letters")',
    '$file.Write($text, 0, $text.Length)',
    '$file.Flush()',
    '"open"',
    '[Console]::In.ReadLine() | Out-Null',
    '$file.Close()',
  ].join('; ')])
  await within(new Promise<void>((resolve, reject) => {
    held.stdout.once('data', () => resolve())
    held.once('exit', code => reject(new Error(`PowerShell ended with ${code}`)))
  }), 'a file opened alone', 60_000)
  return () => within(new Promise<void>(resolve => {
    held.once('exit', () => resolve())
    held.stdin.end('\n')
  }), 'the file let go', 60_000)
}

test('a file that another program has open is left alone, and follows once it is closed', async ({ context, page }, info) => {
  test.skip(process.platform !== 'win32', 'only Windows lets a program keep a file for itself')
  test.setTimeout(300_000)
  const folder = folderOf(info)
  put(folder, { 'mail.pst': 'letters', 'other.txt': 'other' })
  await start(context, page, folder, 'Add 2 files (12 B) from this folder to Drive')

  const letGo = [await openAlone(join(folder, 'mail.pst')), await openAlone(join(folder, 'fresh.pst'))]
  await rowMenu(page, 'mail.pst', 'Move to trash')
  await rowMenu(page, 'other.txt', 'Move to trash')
  await expect.poll(() => names(folder), SLOW).toEqual(['fresh.pst', 'mail.pst'])
  // Longer than Drive waits for a change to end, and than it takes to look again.
  await page.waitForTimeout(35_000)
  expect(names(folder)).toEqual(['fresh.pst', 'mail.pst'])
  await expect(row(page, 'fresh.pst')).toHaveCount(0)
  const why = 'In use, or cannot be opened.'
  await expectSkipped(page, '2 files left', { 'fresh.pst': why, 'mail.pst': why })

  for (const close of letGo) await close()
  await expect(row(page, 'fresh.pst')).toBeVisible({ timeout: 120_000 })
  await expect.poll(() => look(folder), { timeout: 120_000 }).toEqual({ 'fresh.pst': 'letters' })
  await upToDate(page)
})
