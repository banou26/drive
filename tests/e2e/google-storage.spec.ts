// Google Drive storage through real cross-origin frames: Playwright routes answer Google's hosts from the Google mock,
// so the browser applies its own CORS and cookies to what the agent and the reader do. Files must reach Google whole and
// come back whole, through the confirmation page and a sign-out, with exactly one file left per path.
import type { Page } from '@playwright/test'
import type { GoogleService } from '../fake/google-service'

import { createHash, randomBytes } from 'node:crypto'

import { field, go, storageMenu, storageRow } from '../e2e-storage/rig'
import { createGoogleService, DRIVE, USERCONTENT } from '../fake/google-service'
import { diskFile, expect, fake, newFolder, row, rowMenu, shell, test, upload, uploadRow, within } from './fixture'
import { addGoogle, GOOGLE, makeDefault, signInGoogle } from './google-helpers'
import { routeGoogle } from './google-routes'
import { digest, fits } from './site-helpers'

const MIB = 1_048_576
const READABLE = 'Google readable'

let google: GoogleService

test.beforeEach(async ({ context }) => {
  google = createGoogleService()
  await routeGoogle(context, google)
})

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

const framesAt = (page: Page, origin: string) => page.frames().filter(frame => frame.url().startsWith(`${origin}/`))

const connected = async (page: Page) => {
  await addGoogle(page)
  await signInGoogle(page)
  await makeDefault(page)
}

const readable = async (page: Page) => {
  await addGoogle(page, READABLE, async dialog => {
    await dialog.getByLabel('Folder', { exact: true }).fill('Readable')
    await dialog.getByLabel('Encrypt files', { exact: true }).uncheck()
  })
  await signInGoogle(page, READABLE)
  await makeDefault(page, READABLE)
}

const uploaded = async (page: Page, name: string, bytes: Buffer) => {
  await upload(page, [diskFile(name, bytes)])
  await expect(uploadRow(page, name)).toContainText('Done', { timeout: 60_000 })
}

test('Google Drive is added in the dialog, waits for a sign-in, and the window it opens signs it in', async ({ page }) => {
  await shell(page)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  await expect(field(page, 'Kind').locator('option')).toContainText(['Google Drive'])
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await addGoogle(page)
  const entry = storageRow(page, GOOGLE)
  await expect(entry).toContainText('Google Drive · Encrypted')
  await expect(entry).toContainText('Not signed in on this device')
  expect([framesAt(page, DRIVE), google.state.log]).toEqual([[], []])
  await storageMenu(page, GOOGLE, 'Test')
  await expect(entry.getByRole('status')).toHaveText('Sign in first.')
  await signInGoogle(page)
  await expect(entry).toContainText('Google Drive · Encrypted')
  expect(framesAt(page, DRIVE)).toHaveLength(1)
})

test('with the extension the browser\'s own session is offered for the memory service only, and Google Drive is added on FKN\'s jar', async ({ page }) => {
  await shell(page)
  await fake(page, 'setExtension', true)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  const own = dialog.getByLabel('Use my browser\'s own session', { exact: true })
  await field(page, 'Kind').selectOption({ label: 'Memory Files' })
  await own.check()
  await field(page, 'Kind').selectOption({ label: 'Google Drive' })
  await expect(own).toHaveCount(0)
  await field(page, 'Name').fill(GOOGLE)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await fake(page, 'setExtension', false)
  const jars = await within(page.evaluate(() => {
    const view = (globalThis as unknown as { __driveApp: { state: () => { session: { library: { view: () => { backends: Map<string, { name: string, jar?: string }> } } } } } })
      .__driveApp.state().session.library.view()
    return [...view.backends.values()].map(entry => `${entry.name} ${entry.jar}`)
  }), 'the stored jar')
  expect(jars).toEqual([`${GOOGLE} persistent`])
  await expect(storageRow(page, GOOGLE)).toContainText('Not signed in on this device')
})

test('an encrypted file and a readable one in a folder reach Google Drive and come back whole through the reader', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  const secret = randomBytes(3 * MIB)
  await uploaded(page, 'secret.bin', secret)
  expect(google.files()).toHaveLength(1)
  expect(google.files()[0]).toMatch(/^FKN Drive\/objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/)
  expect(await digest(page, 'secret.bin')).toBe(sha(secret))

  await readable(page)
  await go(page, 'Files')
  await newFolder(page, 'Reports')
  await row(page, 'Reports').dblclick()
  const notes = Buffer.from('quarterly notes, readable in Google Drive\n'.repeat(1_000))
  await uploaded(page, 'notes.txt', notes)
  expect(google.files()).toContain('Readable/Reports/notes.txt')
  expect(Buffer.from(google.bytes('Readable/Reports/notes.txt')[0] ?? []).equals(notes)).toBe(true)
  expect(await digest(page, 'notes.txt')).toBe(sha(notes))
  expect(google.state.ranges.length).toBeGreaterThan(0)
  expect(framesAt(page, USERCONTENT).length).toBeGreaterThan(0)
})

test('each file put at one path is kept in Google Drive, the first under its name and the others beside it', async ({ page }) => {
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
  expect(google.files()).toEqual([beside, beside, 'Readable/notes/o.txt'])
  const texts = google.files().map(path => Buffer.from(google.bytes(path)[0] ?? []).toString())
  expect([texts.slice(0, 2).sort(), texts[2]]).toEqual([['second', 'third time'], 'first'])
})

test('a file deleted for good is removed from Google Drive', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'gone.txt', Buffer.from('to be deleted'))
  await uploaded(page, 'kept.txt', Buffer.from('to be kept'))
  expect(google.files()).toHaveLength(2)
  await rowMenu(page, 'gone.txt', 'Move to trash')
  await page.getByRole('link', { name: 'Trash' }).click()
  await row(page, 'gone.txt').click()
  await page.getByRole('button', { name: 'Delete forever' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete forever' })
  await confirm.getByRole('button', { name: 'Delete forever' }).click()
  await expect(confirm).toHaveCount(0)
  await expect.poll(() => google.files().length, { timeout: 15_000 }).toBe(1)
  expect(await digest(page, 'kept.txt')).toBe(sha(Buffer.from('to be kept')))
})

test('a file behind Google\'s confirmation page still downloads', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  const bytes = randomBytes(2 * MIB)
  await uploaded(page, 'scanned.bin', bytes)
  google.gate(google.files()[0] ?? '')
  expect(await digest(page, 'scanned.bin')).toBe(sha(bytes))
  expect(google.state.log.filter(line => line === 'POST drive.usercontent.google.com/uc')).toHaveLength(1)
})

test('a sign-out at Google shows Sign in again, and signing in brings the storage back', async ({ page }) => {
  await shell(page)
  await connected(page)
  await go(page, 'Files')
  await uploaded(page, 'before.txt', Buffer.from('before'))
  google.signOut()
  await upload(page, [diskFile('after.txt', Buffer.from('after'))])
  await expect(uploadRow(page, 'after.txt')).toContainText('Failed', { timeout: 30_000 })
  await go(page, 'Storage')
  await expect(storageRow(page, GOOGLE)).toContainText('Signed out')
  await signInGoogle(page, GOOGLE, 'Sign in again')
  await go(page, 'Files')
  await uploadRow(page, 'after.txt').getByRole('button', { name: 'Retry' }).click()
  await expect(uploadRow(page, 'after.txt')).toContainText('Done', { timeout: 60_000 })
  expect(google.files()).toHaveLength(2)
  expect(await digest(page, 'before.txt')).toBe(sha(Buffer.from('before')))
})

test('at phone width the Google Drive row, its sign-in and the Add dialog fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await shell(page)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  await dialog.getByLabel('Kind', { exact: true }).selectOption({ label: 'Google Drive' })
  await dialog.getByLabel('Name', { exact: true }).fill('Google Drive storage with a long name for a phone')
  await fits(page, dialog)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await addGoogle(page)
  await expect(storageRow(page, GOOGLE).getByRole('button', { name: 'Sign in' })).toBeVisible()
  await fits(page, storageRow(page, GOOGLE))
  await signInGoogle(page)
  await makeDefault(page)
  await expect(storageRow(page, GOOGLE)).toContainText('Up to date')
  await fits(page, storageRow(page, GOOGLE))
  google.signOut()
  await go(page, 'Files')
  await upload(page, [diskFile('phone.txt', Buffer.from('phone'))])
  await expect(uploadRow(page, 'phone.txt')).toContainText('Failed', { timeout: 30_000 })
  await go(page, 'Storage')
  await expect(storageRow(page, GOOGLE).getByRole('button', { name: 'Sign in again' })).toBeVisible()
  await fits(page, storageRow(page, GOOGLE))
})
