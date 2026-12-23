// Storage inside another service's web app, through a real frame and a real sign-in window, against the memory service
// the e2e server keeps under /__site/. The service's page can be signed out, reloaded or slow at any moment, and a file
// must still arrive whole, never under its name, and never be lost when the storage is removed.
import { createHash, randomBytes } from 'node:crypto'

import { go, opensImage, storageMenu, storageRow, uploaded } from '../e2e-storage/rig'
import { diskFile, expect, fake, row, shell, test, upload, uploadRow, within } from './fixture'
import { png } from './make-media'
import { addSite, connected, control, digest, fits, serviceState, signIn, SITE } from './site-helpers'

const MIB = 1_048_576

test.beforeEach(async ({ page }) => {
  await control(page, 'reset')
})

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

test('a storage added in the dialog asks for a sign-in, and the window it opens signs it in', async ({ page }) => {
  await shell(page)
  await fake(page, 'setExtension', true)
  await addSite(page, 'Own session', async dialog => {
    await dialog.getByLabel('Use my browser\'s own session', { exact: true }).check()
  })
  await fake(page, 'setExtension', false)
  const jar = await within(page.evaluate(() => {
    const view = (globalThis as unknown as { __driveApp: { state: () => { session: { library: { view: () => { backends: Map<string, { name: string, jar?: string }> } } } } } })
      .__driveApp.state().session.library.view()
    return [...view.backends.values()].map(entry => `${entry.name} ${entry.jar}`)
  }), 'the stored jar')
  expect(jar).toEqual(['Own session native'])

  await addSite(page)
  await page.getByRole('button', { name: 'Add storage' }).click()
  await expect(page.getByRole('dialog').getByLabel('Use my browser\'s own session')).toHaveCount(0)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  const memory = storageRow(page, SITE)
  await expect(memory).toContainText('Memory Files · Encrypted')
  await expect(memory).toContainText('Not signed in on this device')
  expect(page.frames().filter(frame => frame.url().includes('/__site/'))).toEqual([])
  await storageMenu(page, SITE, 'Test')
  await expect(memory.getByRole('status')).toHaveText('Sign in first.')
  await signIn(page)
  await expect(memory).toContainText('Memory Files · Encrypted')
})

test('a sign-in that does not go through says why on the row, and the next click signs in', async ({ page }) => {
  await shell(page)
  await addSite(page)
  const entry = storageRow(page, SITE)
  const lines = [
    ['blocked', 'The sign-in window was blocked. Allow pop-ups and try again.'],
    ['unsupported', 'Sign-in is not available in this browser.'],
    ['failed', 'Sign-in failed. Try again.'],
    ['reject', 'Sign-in failed. Try again.'],
    ['closed', 'Sign-in did not finish.'],
    ['not-ready', 'Still loading. Try again.'],
  ] as const
  for (const [outcome, line] of lines) {
    await fake(page, 'nextSignIn', outcome)
    await entry.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(entry.getByRole('status'), outcome).toHaveText(line)
    await expect(entry).toContainText('Not signed in on this device')
  }
  const outside = await within(page.evaluate(() => {
    type Session = { library: { view: () => { backends: Map<string, { id: string }> } }, storage: { signIn: (id: string) => Promise<string> } }
    const session = (globalThis as unknown as { __driveApp: { state: () => { session: Session } } }).__driveApp.state().session
    return session.storage.signIn([...session.library.view().backends.values()][0]?.id ?? '')
  }), 'a sign-in outside a click')
  expect(outside).toBe('blocked')
  await signIn(page)
  await expect(entry.getByRole('status')).toHaveCount(0)
})

test('a 20 MiB file goes to the service in three writes, as one object that does not carry its name', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await upload(page, [diskFile('quarterly-archive.bin', randomBytes(20 * MIB))])
  await expect(uploadRow(page, 'quarterly-archive.bin')).toContainText('Done', { timeout: 60_000 })
  const state = await serviceState(page)
  expect(state.files).toHaveLength(1)
  expect(state.files[0]).toMatch(/^FKN Drive\/objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/)
  expect(state.files.some(path => path.includes('quarterly'))).toBe(false)
  expect(state.writes).toBe(3)
})

test('an image opens from the service, and a file too large to preview is read only as far as its head', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'red.png', png(4, 3, [200, 0, 0]))
  await uploaded(page, 'server.log', Buffer.alloc(3 * MIB, 'line of the log\n'))
  await opensImage(page, 'red.png')

  const before = (await serviceState(page)).reads.length
  await row(page, 'server.log').dblclick()
  await expect(page.getByRole('dialog', { name: 'server.log' })).toContainText('No preview for this file.')
  const reads = (await serviceState(page)).reads.slice(before)
  const served = reads.reduce((sum, read) => sum + read.served, 0)
  expect(reads.length).toBeGreaterThan(0)
  expect(served).toBeGreaterThan(0)
  expect(served).toBeLessThan(3 * MIB)
})

test('after a reload the storage is ready without a sign-in, and its file opens', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'red.png', png(4, 3, [200, 0, 0]))
  await page.reload({ timeout: 15_000 })
  await expect(page.getByRole('grid')).toBeVisible({ timeout: 15_000 })
  await opensImage(page, 'red.png')
  await go(page, 'Storage')
  await expect(storageRow(page, SITE)).toContainText('Up to date')
  await expect(storageRow(page, SITE).getByRole('button', { name: /^Sign/ })).toHaveCount(0)
})

test('a sign-out in the middle of an upload stops it, keeps everything in the service, and a retry after signing in completes', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'kept.txt', 'kept')
  const kept = (await serviceState(page)).files
  await control(page, 'hold')
  await upload(page, [diskFile('stopped.bin', randomBytes(10 * MIB))])
  await expect.poll(async () => (await serviceState(page)).writing, { timeout: 15_000 }).toBe(1)
  await control(page, 'sign-out')
  await control(page, 'release')
  await expect(uploadRow(page, 'stopped.bin')).toContainText('Failed', { timeout: 30_000 })
  await expect(row(page, 'stopped.bin')).toHaveCount(0)
  expect((await serviceState(page)).files).toEqual(kept)

  await go(page, 'Storage')
  await expect(storageRow(page, SITE)).toContainText('Signed out')
  await signIn(page, 'Sign in again')
  await go(page, 'Files')
  await uploadRow(page, 'stopped.bin').getByRole('button', { name: 'Retry' }).click()
  await expect(uploadRow(page, 'stopped.bin')).toContainText('Done', { timeout: 60_000 })
  await expect(row(page, 'stopped.bin')).toBeVisible()
  expect((await serviceState(page)).files).toHaveLength(2)
})

test('a new document in the service\'s frame in the middle of an upload leaves the file whole', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  const bytes = randomBytes(20 * MIB)
  await control(page, 'hold')
  await upload(page, [diskFile('moved.bin', bytes)])
  await expect.poll(async () => (await serviceState(page)).writing, { timeout: 15_000 }).toBe(1)
  await fake(page, 'reloadSiteFrame')
  await control(page, 'release')
  await expect(uploadRow(page, 'moved.bin')).toContainText('Done', { timeout: 60_000 })
  expect(await digest(page, 'moved.bin')).toBe(sha(bytes))
})

test('a service that keeps a copy and answers an error does not get one more each time Drive is opened', async ({ page }) => {
  let tries = 0
  await page.route('**/__site/api/uploads/*/commit', async route => {
    await route.fetch()
    await route.fulfill({ status: 409 })
    tries++
  })
  await shell(page)
  await uploaded(page, 'a.txt', 'one')
  await addSite(page, SITE, dialog => dialog.getByLabel('Encrypt files', { exact: true }).uncheck())
  await signIn(page)
  await storageMenu(page, SITE, 'Keep a copy here')
  await expect.poll(() => tries, { timeout: 20_000 }).toBe(1)
  for (const visit of [2, 3]) {
    await page.reload({ timeout: 15_000 })
    await expect.poll(() => tries, { timeout: 20_000 }).toBe(visit)
  }
  expect((await serviceState(page)).files).toEqual([expect.stringMatching(/^FKN Drive\/a \(f[0-9a-f]{7}\)\.txt$/), 'FKN Drive/a.txt'])
})

test('a storage holding the only copy of a file is not removed, and is once FKN has caught up', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'red.png', png(4, 3, [200, 0, 0]))
  await uploaded(page, 'green.png', png(5, 3, [0, 200, 0]))
  expect(await fake(page, 'objectUrls')).toEqual([])

  await page.evaluate(() => {
    const driveFake = (globalThis as unknown as { __driveFake: { hold: (member: string) => () => void } }).__driveFake
    Object.assign(globalThis, { __release: driveFake.hold('objects.put') })
  })
  await go(page, 'Storage')
  await storageMenu(page, 'FKN Storage', 'Keep a copy here')
  await expect(storageRow(page, 'FKN Storage')).toContainText('0 of 2 files')
  await storageMenu(page, 'FKN Storage', 'Make default')
  await storageMenu(page, SITE, 'Remove')
  const confirm = page.getByRole('dialog', { name: 'Remove storage' })
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await expect(confirm.getByRole('alert')).toHaveText('2 files exist only on this storage.')
  await confirm.getByRole('button', { name: 'Cancel' }).click()

  await page.evaluate(() => (globalThis as unknown as { __release: () => void }).__release())
  await expect(storageRow(page, 'FKN Storage')).toContainText('Up to date', { timeout: 20_000 })
  await storageMenu(page, SITE, 'Remove')
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(storageRow(page, SITE)).toHaveCount(0)
  await go(page, 'Files')
  await opensImage(page, 'red.png')
  await opensImage(page, 'green.png')
})

test('at phone width the row, its sign-in and the Add dialog fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await shell(page)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  await dialog.getByLabel('Kind', { exact: true }).selectOption({ label: 'Memory Files' })
  await dialog.getByLabel('Name', { exact: true }).fill('Memory storage with a long name for a phone')
  await dialog.getByLabel('Encrypt files', { exact: true }).uncheck()
  await fits(page, dialog)
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  await addSite(page)
  await expect(storageRow(page, SITE).getByRole('button', { name: 'Sign in' })).toBeVisible()
  await fits(page, storageRow(page, SITE))
  await signIn(page)
  await storageMenu(page, SITE, 'Make default')
  await expect(storageRow(page, SITE)).toContainText('Up to date')
  await fits(page, storageRow(page, SITE))
})
