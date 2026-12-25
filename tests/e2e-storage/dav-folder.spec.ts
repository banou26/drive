// A WebDAV server and a folder on this device are reached from the browser alone: the server through a proxy that
// adds CORS, the folder through a picker that answers a real directory handle from the origin's private file system.
import type { Page } from '@playwright/test'

import { createHash, randomBytes } from 'node:crypto'

import { diskFile, expect, grid, rename, row, rowMenu, shell, test, upload, uploadRow, within } from '../e2e/fixture'
import { png } from '../e2e/make-media'
import { digest } from '../e2e/site-helpers'
import { dav, davFolder, field, go, opensImage, paths, runTag, save, storageMenu, storageRow, stored, text, uploaded, withThumbnail } from './rig'

const addDialog = async (page: Page, kind: string, name: string) => {
  await page.getByRole('button', { name: 'Add storage' }).click()
  await field(page, 'Kind').selectOption({ label: kind })
  await field(page, 'Name').fill(name)
}

const addDav = async (page: Page, folder = '') => {
  const server = dav()
  await go(page, 'Storage')
  await addDialog(page, 'WebDAV', 'Dav')
  await field(page, 'Address').fill(`${server.url}${folder}`)
  await field(page, 'Sign-in').selectOption({ label: 'Password' })
  await field(page, 'Username').fill(server.username)
  await field(page, 'Password').fill(server.password)
  await save(page)
}

test('a WebDAV storage with a password takes an upload as the default, and the file opens', async ({ page }) => {
  await shell(page)
  await addDav(page)
  await expect(storageRow(page, 'Dav')).toContainText('WebDAV · Encrypted')
  await storageMenu(page, 'Dav', 'Make default')

  await go(page, 'Files')
  await uploaded(page, 'green.png', png(5, 3, [0, 200, 0]))
  await expect.poll(() => paths(davFolder(), 'objects'), { timeout: 15_000 }).toEqual(withThumbnail(/^objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/))
  await opensImage(page, 'green.png')
})

/** How many files wait on the disk to be sent. */
const onDisk = (page: Page) =>
  within(page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('drive-spool')
    return (await Array.fromAsync((folder as unknown as { keys: () => AsyncIterable<string> }).keys())).length
  }), 'the files on the disk')

test('a film goes to a WebDAV storage through the disk, and is whole when it is read back', async ({ page }) => {
  await shell(page)
  await addDav(page)
  await storageMenu(page, 'Dav', 'Make default')
  const waiting: number[] = []
  await page.route(`${dav().url}**`, async route => {
    if (route.request().method() === 'PUT') waiting.push(await onDisk(page))
    await route.continue()
  })

  await go(page, 'Files')
  const film = randomBytes(33 * 1_048_576)
  await uploaded(page, 'film.mkv', film)
  expect([waiting, await onDisk(page)]).toEqual([[1], 0])
  expect(await digest(page, 'film.mkv')).toBe(createHash('sha256').update(film).digest('hex'))
})

test('a film on its way to a WebDAV storage says how much of it has left, and ends when it is stopped or refused', async ({ page, problems }) => {
  await shell(page)
  await addDav(page)
  await storageMenu(page, 'Dav', 'Make default')
  await go(page, 'Files')
  const line = await page.context().newCDPSession(page)
  await line.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 4 * 1_048_576 })
  const film = (name: string) => diskFile(name, randomBytes(16 * 1_048_576))
  const says = (name: string, state: RegExp) =>
    expect.poll(() => uploadRow(page, name).textContent(), { intervals: [100], timeout: 15_000 }).toMatch(state)

  await upload(page, [film('one.mkv')])
  for (const state of [/\D[1-4]\d%$/, /\D[5-9]\d%$/, /Done$/]) await says('one.mkv', state)

  await upload(page, [film('two.mkv')])
  await says('two.mkv', /\D[1-9]\d%$/)
  const isCut = page.waitForEvent('requestfailed', { predicate: request => request.method() === 'PUT', timeout: 5_000 })
  await uploadRow(page, 'two.mkv').getByRole('button', { name: 'Cancel' }).click()
  await isCut
  await says('two.mkv', /Cancelled$/)

  await page.route(`${dav().url}**`, route => (route.request().method() === 'PUT' ? route.abort() : route.continue()))
  await upload(page, [diskFile('three.txt', 'three')])
  await says('three.txt', /Failed/)
  expect(problems.splice(0)).toEqual(Array(3).fill('console: Failed to load resource: net::ERR_FAILED'))
})

test('files that were on a WebDAV server before are renamed, copied, moved and deleted for good there', async ({ page }) => {
  const folder = `own-${runTag()}/`
  for (const [path, said] of [['letter.txt', 'Dear Ada'], ['trip/plan.txt', 'Go north'], ['trip/day 1/map.txt', 'A map']] as const) {
    await davFolder().put(`${folder}${path}`, new Blob([said]))
  }
  const server = davFolder(folder)
  await shell(page)
  await addDav(page, folder)
  await go(page, 'Files')

  await expect(await rename(page, 'letter.txt', 'note.txt')).toHaveCount(0)
  await rowMenu(page, 'note.txt', 'Make a copy')
  await expect(row(page, 'note (copy).txt')).toBeVisible()
  await expect(await rename(page, 'trip', 'journey')).toHaveCount(0)
  await row(page, 'note.txt').getByText('note.txt').dragTo(row(page, 'journey'))
  await expect(row(page, 'note.txt')).toHaveCount(0)
  await expect.poll(() => paths(server)).toEqual(['journey/day 1/map.txt', 'journey/note.txt', 'journey/plan.txt', 'note (copy).txt'])
  expect([await text(server, 'journey/note.txt'), await text(server, 'note (copy).txt')]).toEqual(['Dear Ada', 'Dear Ada'])

  await row(page, 'note (copy).txt').click()
  await grid(page).press('Delete')
  const confirm = page.getByRole('dialog', { name: 'Delete forever' })
  await expect(confirm).toContainText('1 item will be deleted for good.')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(row(page, 'note (copy).txt')).toBeVisible()
  await rowMenu(page, 'journey', 'Delete forever')
  await expect(confirm).toContainText('3 items will be deleted for good.')
  await confirm.getByRole('button', { name: 'Delete forever' }).click()
  await expect(row(page, 'journey')).toHaveCount(0)
  await expect.poll(() => paths(server)).toEqual(['note (copy).txt'])
})

const pickedObjects = (page: Page) =>
  within(page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const picked = await root.getDirectoryHandle('picked')
    const objects = await picked.getDirectoryHandle('objects').catch(() => null)
    const names: string[] = []
    if (objects) for await (const name of (objects as unknown as { keys: () => AsyncIterable<string> }).keys()) names.push(name)
    return names
  }), 'list the picked folder')

const statusOf = (page: Page, name: string) =>
  within(page.evaluate(async storageName => {
    const session = (globalThis as unknown as { __driveApp: { state: () => { session: {
      library: { view: () => { backends: Map<string, { name: string }> } }
      storage: { status: (id: string) => Promise<string> }
    } } } }).__driveApp.state().session
    const id = [...session.library.view().backends].find(([, entry]) => entry.name === storageName)?.[0] ?? ''
    return session.storage.status(id)
  }, name), 'storage status')

test('a folder on this device takes an upload as the default, and is still ready after a reload', async ({ page, context }) => {
  await context.addInitScript(() => {
    Object.assign(window, {
      showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true }),
    })
  })
  await shell(page)
  await go(page, 'Storage')
  await addDialog(page, 'Folder on this device', 'Disk')
  await page.getByRole('dialog').getByRole('button', { name: 'Choose folder' }).click()
  await expect(page.getByRole('dialog')).toContainText('picked')
  await save(page)
  await expect(storageRow(page, 'Disk')).toContainText('Folder on this device · Encrypted')
  await storageMenu(page, 'Disk', 'Make default')

  await go(page, 'Files')
  await uploaded(page, 'blue.png', png(6, 3, [0, 0, 200]))
  await expect.poll(() => pickedObjects(page), { timeout: 15_000 }).toEqual(withThumbnail(/^[0-9a-f-]{36}-[0-9a-f]{32}$/))

  await stored(page)
  await shell(page)
  expect(await statusOf(page, 'Disk')).toBe('ready')
  await go(page, 'Storage')
  await expect(storageRow(page, 'Disk')).toContainText('Folder on this device · Default · Encrypted')
  await expect(storageRow(page, 'Disk')).toContainText('Up to date')
  await go(page, 'Files')
  await opensImage(page, 'blue.png')
})
