// A WebDAV server and a folder on this device are reached from the browser alone: the server through a proxy that
// adds CORS, the folder through a picker that answers a real directory handle from the origin's private file system.
import type { Page } from '@playwright/test'

import { expect, shell, test, within } from '../e2e/fixture'
import { png } from '../e2e/make-media'
import { dav, davFolder, field, go, opensImage, paths, save, storageMenu, storageRow, stored, uploaded } from './rig'

const addDialog = async (page: Page, kind: string, name: string) => {
  await page.getByRole('button', { name: 'Add storage' }).click()
  await field(page, 'Kind').selectOption({ label: kind })
  await field(page, 'Name').fill(name)
}

test('a WebDAV storage with a password takes an upload as the default, and the file opens', async ({ page }) => {
  const server = dav()
  await shell(page)
  await go(page, 'Storage')
  await addDialog(page, 'WebDAV', 'Dav')
  await field(page, 'Address').fill(server.url)
  await field(page, 'Sign-in').selectOption({ label: 'Password' })
  await field(page, 'Username').fill(server.username)
  await field(page, 'Password').fill(server.password)
  await save(page)
  await expect(storageRow(page, 'Dav')).toContainText('WebDAV · Encrypted')
  await storageMenu(page, 'Dav', 'Make default')

  await go(page, 'Files')
  await uploaded(page, 'green.png', png(5, 3, [0, 200, 0]))
  await expect.poll(() => paths(davFolder(), 'objects'), { timeout: 15_000 }).toEqual([expect.stringMatching(/^objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/)])
  await opensImage(page, 'green.png')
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
  await expect.poll(() => pickedObjects(page), { timeout: 15_000 }).toEqual([expect.stringMatching(/^[0-9a-f-]{36}-[0-9a-f]{32}$/)])

  await stored(page)
  await shell(page)
  expect(await statusOf(page, 'Disk')).toBe('ready')
  await go(page, 'Storage')
  await expect(storageRow(page, 'Disk')).toContainText('Folder on this device · Default · Encrypted')
  await expect(storageRow(page, 'Disk')).toContainText('Up to date')
  await go(page, 'Files')
  await opensImage(page, 'blue.png')
})
