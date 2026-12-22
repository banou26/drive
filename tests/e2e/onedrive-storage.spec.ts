// OneDrive storage through real cross-origin frames: Playwright routes answer OneDrive's hosts from the OneDrive mock,
// so the browser applies its own CORS, cookies and localStorage. Files must reach OneDrive whole and come back whole
// from the same frame with no separate reader frame, survive token expiry via silent refresh, and recover from sign-out.
import type { Page } from '@playwright/test'
import type { OnedriveService } from '../fake/onedrive-service'

import { createHash, randomBytes } from 'node:crypto'

import { field, go, storageMenu, storageRow } from '../e2e-storage/rig'
import { createOnedriveService, ONEDRIVE_ORIGIN } from '../fake/onedrive-service'
import { diskFile, expect, fake, newFolder, row, rowMenu, shell, test, upload, uploadRow, within } from './fixture'
import { addOnedrive, makeDefault, ONEDRIVE_NAME, signInOnedrive } from './onedrive-helpers'
import { routeOnedrive } from './onedrive-routes'
import { digest, fits } from './site-helpers'

const MIB = 1_048_576
const READABLE = 'OneDrive readable'

let onedrive: OnedriveService

test.beforeEach(async ({ context }) => {
  onedrive = createOnedriveService()
  await routeOnedrive(context, onedrive)
})

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

const framesAt = (page: Page, origin: string) => page.frames().filter(frame => frame.url().startsWith(`${origin}/`))

const connected = async (page: Page) => {
  await addOnedrive(page)
  await signInOnedrive(page)
  await makeDefault(page)
}

const readable = async (page: Page) => {
  await addOnedrive(page, READABLE, async dialog => {
    await dialog.getByLabel('Folder', { exact: true }).fill('Readable')
    await dialog.getByLabel('Encrypt files', { exact: true }).uncheck()
  })
  await signInOnedrive(page, READABLE)
  await makeDefault(page, READABLE)
}

const uploaded = async (page: Page, name: string, bytes: Buffer) => {
  await upload(page, [diskFile(name, bytes)])
  await expect(uploadRow(page, name)).toContainText('Done', { timeout: 60_000 })
}

test('OneDrive is added in the dialog, waits for a sign-in, and the window it opens signs it in', async ({ page }) => {
  await shell(page)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  await expect(field(page, 'Kind').locator('option')).toContainText(['OneDrive'])
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await addOnedrive(page)
  const entry = storageRow(page, ONEDRIVE_NAME)
  await expect(entry).toContainText('OneDrive · Encrypted')
  await expect(entry).toContainText('Not signed in on this device')
  expect([framesAt(page, ONEDRIVE_ORIGIN), onedrive.state.log]).toEqual([[], []])
  await storageMenu(page, ONEDRIVE_NAME, 'Test')
  await expect(entry.getByRole('status')).toHaveText('Sign in first.')
  await signInOnedrive(page)
  await expect(entry).toContainText('OneDrive · Encrypted')
  expect(framesAt(page, ONEDRIVE_ORIGIN)).toHaveLength(1)
})

test('with the extension the browser\'s own session is not offered for OneDrive, which is added on FKN\'s jar', async ({ page }) => {
  await shell(page)
  await fake(page, 'setExtension', true)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  const own = dialog.getByLabel('Use my browser\'s own session', { exact: true })
  await field(page, 'Kind').selectOption({ label: 'Memory Files' })
  await own.check()
  await field(page, 'Kind').selectOption({ label: 'OneDrive' })
  await expect(own).toHaveCount(0)
  await field(page, 'Name').fill(ONEDRIVE_NAME)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await fake(page, 'setExtension', false)
  const jars = await within(page.evaluate(() => {
    const view = (globalThis as unknown as { __driveApp: { state: () => { session: { library: { view: () => { backends: Map<string, { name: string, jar?: string }> } } } } } })
      .__driveApp.state().session.library.view()
    return [...view.backends.values()].map(entry => `${entry.name} ${entry.jar}`)
  }), 'the stored jar')
  expect(jars).toEqual([`${ONEDRIVE_NAME} persistent`])
  await expect(storageRow(page, ONEDRIVE_NAME)).toContainText('Not signed in on this device')
})

test('an encrypted file and a readable one in a folder reach OneDrive and come back whole through the single frame', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  const secret = randomBytes(3 * MIB)
  await uploaded(page, 'secret.bin', secret)
  expect(onedrive.files()).toHaveLength(1)
  expect(onedrive.files()[0]).toMatch(/^FKN Drive\/objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/)
  expect(await digest(page, 'secret.bin')).toBe(sha(secret))

  await readable(page)
  await go(page, 'Files')
  await newFolder(page, 'Reports')
  await row(page, 'Reports').dblclick()
  const notes = Buffer.from('quarterly notes, readable in OneDrive\n'.repeat(1_000))
  await uploaded(page, 'notes.txt', notes)
  expect(onedrive.files()).toContain('Readable/Reports/notes.txt')
  expect(Buffer.from(onedrive.bytes('Readable/Reports/notes.txt')[0] ?? []).equals(notes)).toBe(true)
  expect(await digest(page, 'notes.txt')).toBe(sha(notes))
  expect(onedrive.state.ranges.length).toBeGreaterThan(0)
  expect(framesAt(page, ONEDRIVE_ORIGIN)).toHaveLength(2)
})

test('an expired OAuth token silently refreshes in the hidden frame without disrupting uploads or reads', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'before-expire.bin', Buffer.from('before-expire'))
  const before = onedrive.state.log.filter(line => line === 'GET onedrive.live.com/').length
  onedrive.expireTokens()
  const refreshed = Buffer.from('after-silent-refresh')
  await uploaded(page, 'after-expire.bin', refreshed)
  expect(await digest(page, 'after-expire.bin')).toBe(sha(refreshed))
  expect(onedrive.state.log.filter(line => line === 'GET onedrive.live.com/').length).toBeGreaterThan(before)
})

test('each file put at one path is kept in OneDrive, the first under its name and the others beside it', async ({ page }) => {
  await shell(page)
  await readable(page)
  const written = await within(page.evaluate(async name => {
    type Backend = { put: (data: { size: number, stream: ReadableStream<Uint8Array> }, options: { place: { path: string } }) => Promise<unknown> }
    type Session = { library: { view: () => { backends: Map<string, { id: string, name: string }> } }, backends: () => Map<string, Backend> }
    const session = (globalThis as unknown as { __driveApp: { state: () => { session: Session } } }).__driveApp.state().session
    const id = [...session.library.view().backends.values()].find(entry => entry.name === name)?.id ?? ''
    const backend = session.backends().get(id)
    for (const text of ['first', 'second', 'third time']) {
      const bytes = new TextEncoder().encode(text)
      await backend?.put({ size: bytes.byteLength, stream: new Blob([bytes]).stream() }, { place: { path: 'notes/o.txt' } })
    }
    return true
  }, READABLE), 'three puts', 30_000)
  expect(written).toBe(true)
  const beside = expect.stringMatching(/^Readable\/notes\/o \([0-9a-f]{8}\)\.txt$/)
  expect(onedrive.files()).toEqual([beside, beside, 'Readable/notes/o.txt'])
  const texts = onedrive.files().map(path => Buffer.from(onedrive.bytes(path)[0] ?? []).toString())
  expect([texts.slice(0, 2).sort(), texts[2]]).toEqual([['second', 'third time'], 'first'])
})

test('a file deleted for good is removed permanently from OneDrive', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'gone.txt', Buffer.from('to be deleted'))
  await uploaded(page, 'kept.txt', Buffer.from('to be kept'))
  expect(onedrive.files()).toHaveLength(2)
  await rowMenu(page, 'gone.txt', 'Move to trash')
  await page.getByRole('link', { name: 'Trash' }).click()
  await row(page, 'gone.txt').click()
  await page.getByRole('button', { name: 'Delete forever' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete forever' })
  await confirm.getByRole('button', { name: 'Delete forever' }).click()
  await expect(confirm).toHaveCount(0)
  await expect.poll(() => onedrive.files().length, { timeout: 15_000 }).toBe(1)
  expect(await digest(page, 'kept.txt')).toBe(sha(Buffer.from('to be kept')))
})

test('a sign-out at OneDrive shows Sign in again, and signing in brings the storage back', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'before.txt', Buffer.from('before'))
  onedrive.signOut()
  await upload(page, [diskFile('after.txt', Buffer.from('after'))])
  await expect(uploadRow(page, 'after.txt')).toContainText('Failed', { timeout: 30_000 })
  await go(page, 'Storage')
  await expect(storageRow(page, ONEDRIVE_NAME)).toContainText('Signed out')
  await signInOnedrive(page, ONEDRIVE_NAME, 'Sign in again')
  await go(page, 'Files')
  await uploadRow(page, 'after.txt').getByRole('button', { name: 'Retry' }).click()
  await expect(uploadRow(page, 'after.txt')).toContainText('Done', { timeout: 60_000 })
  expect(onedrive.files()).toHaveLength(2)
  expect(await digest(page, 'before.txt')).toBe(sha(Buffer.from('before')))
})

test('at phone width the OneDrive row, its sign-in and the Add dialog fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await shell(page)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  await dialog.getByLabel('Kind', { exact: true }).selectOption({ label: 'OneDrive' })
  await dialog.getByLabel('Name', { exact: true }).fill('OneDrive storage with a long name for a phone')
  await fits(page, dialog)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await addOnedrive(page)
  await expect(storageRow(page, ONEDRIVE_NAME).getByRole('button', { name: 'Sign in' })).toBeVisible()
  await fits(page, storageRow(page, ONEDRIVE_NAME))
  await signInOnedrive(page)
  await makeDefault(page)
  await expect(storageRow(page, ONEDRIVE_NAME)).toContainText('Up to date')
  await fits(page, storageRow(page, ONEDRIVE_NAME))
  onedrive.signOut()
  await go(page, 'Files')
  await upload(page, [diskFile('phone.txt', Buffer.from('phone'))])
  await expect(uploadRow(page, 'phone.txt')).toContainText('Failed', { timeout: 30_000 })
  await go(page, 'Storage')
  await expect(storageRow(page, ONEDRIVE_NAME).getByRole('button', { name: 'Sign in again' })).toBeVisible()
  await fits(page, storageRow(page, ONEDRIVE_NAME))
})
