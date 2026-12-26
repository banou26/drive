// Google Drive and OneDrive storage through real cross-origin frames: Playwright routes answer their hosts from mocks, so
// the browser applies its own CORS, cookies and localStorage to what the agents do. What each answer of a service means
// is for the unit tests.
import type { Locator, Page } from '@playwright/test'

import { createHash, randomBytes } from 'node:crypto'

import { field, go, storageMenu, storageRow } from '../e2e-storage/rig'
import { createGoogleService, DRIVE, USERCONTENT } from '../fake/google-service'
import { createOnedriveService, ONEDRIVE_ORIGIN } from '../fake/onedrive-service'
import { diskFile, expect, fake, newFolder, row, rowMenu, shell, test, upload, uploadRow, within } from './fixture'
import { addGoogle, GOOGLE, makeDefault, signInGoogle } from './google-helpers'
import { routeGoogle } from './google-routes'
import { addOnedrive, signInOnedrive } from './onedrive-helpers'
import { routeOnedrive } from './onedrive-routes'
import { digest } from './site-helpers'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

const framesAt = (page: Page, origin: string) => page.frames().filter(frame => frame.url().startsWith(`${origin}/`))

const uploaded = async (page: Page, name: string, bytes: Buffer) => {
  await upload(page, [diskFile(name, bytes)])
  await expect(uploadRow(page, name)).toContainText('Done', { timeout: 60_000 })
}

/** Takes files to a service and back, encrypted and readable, deletes one for good, and is signed out there on the way. */
const goThrough = async (page: Page, { label, origin, service, add, signIn, before }: {
  label: string
  origin: string
  service: { files: () => string[], bytes: (path: string) => Uint8Array[], signOut: () => void, state: { log: string[] } }
  add: (page: Page, name: string, change?: (dialog: Locator) => Promise<void>) => Promise<void>
  signIn: (page: Page, name: string, label?: string) => Promise<void>
  /** Before the file at `path` is read once more. */
  before: (path: string) => void
}) => {
  await shell(page)
  await add(page, label)
  const entry = storageRow(page, label)
  await expect(entry).toContainText(`${label} · Encrypted`)
  await expect(entry).toContainText('Not signed in on this device')
  await storageMenu(page, label, 'Test')
  await expect(entry.getByRole('status')).toHaveText('Sign in first.')
  expect([framesAt(page, origin), service.state.log]).toEqual([[], []])
  await signIn(page, label)
  expect(framesAt(page, origin)).toHaveLength(1)
  await makeDefault(page, label)

  await go(page, 'Files')
  const secret = randomBytes(3 * 1_048_576)
  await uploaded(page, 'secret.bin', secret)
  expect(service.files()).toEqual([expect.stringMatching(/^FKN Drive\/objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/)])
  expect(await digest(page, 'secret.bin')).toBe(sha(secret))
  before(service.files()[0] ?? '')
  expect(await digest(page, 'secret.bin')).toBe(sha(secret))
  await rowMenu(page, 'secret.bin', 'Move to trash')
  await page.getByRole('link', { name: 'Trash' }).click()
  await row(page, 'secret.bin').click()
  await page.getByRole('button', { name: 'Delete forever' }).click()
  await page.getByRole('dialog', { name: 'Delete forever' }).getByRole('button', { name: 'Delete forever' }).click()
  await expect.poll(() => service.files(), { timeout: 15_000 }).toEqual([])

  await add(page, 'Readable', async dialog => {
    await dialog.getByLabel('Folder', { exact: true }).fill('Readable')
    await dialog.getByLabel('Encrypt files', { exact: true }).uncheck()
  })
  await signIn(page, 'Readable')
  await makeDefault(page, 'Readable')
  await go(page, 'Files')
  await newFolder(page, 'Reports')
  await row(page, 'Reports').dblclick()
  const notes = Buffer.from('quarterly notes that anyone can read there\n'.repeat(1_000))
  await uploaded(page, 'notes.txt', notes)
  expect(service.files()).toEqual(['Readable/Reports/notes.txt'])
  expect(Buffer.from(service.bytes('Readable/Reports/notes.txt')[0] ?? []).equals(notes)).toBe(true)

  service.signOut()
  await upload(page, [diskFile('after.txt', 'after')])
  await expect(uploadRow(page, 'after.txt')).toContainText('Failed', { timeout: 30_000 })
  await go(page, 'Storage')
  await expect(storageRow(page, 'Readable')).toContainText('Signed out')
  await signIn(page, 'Readable', 'Sign in again')
  await go(page, 'Files')
  await uploadRow(page, 'after.txt').getByRole('button', { name: 'Retry' }).click()
  await expect(uploadRow(page, 'after.txt')).toContainText('Done', { timeout: 60_000 })
  expect(service.files()).toHaveLength(2)
  expect(await digest(page, 'notes.txt')).toBe(sha(notes))
}

test('files go to Google Drive and come back whole, also through its confirmation page and after a sign-out', async ({ browserName, context, page }) => {
  test.skip(browserName !== 'chromium', 'only Chromium gives a frame the cookies of its service, as FKN does')
  const google = createGoogleService()
  await routeGoogle(context, google)
  await goThrough(page, { label: 'Google Drive', origin: DRIVE, service: google, add: addGoogle, signIn: signInGoogle, before: google.gate })
  expect(google.state.log.filter(line => line === 'POST drive.usercontent.google.com/uc')).toHaveLength(1)
  expect(framesAt(page, USERCONTENT).length).toBeGreaterThan(0)
})

test('a storage first signed in to the wrong account takes the right one after Sign out', async ({ browserName, context, page }) => {
  test.skip(browserName !== 'chromium', 'only Chromium gives a frame the cookies of its service, as FKN does')
  const google = createGoogleService()
  await routeGoogle(context, google)
  const right = google.state.account
  google.state.account = 'somebody-else'
  await shell(page)
  await addGoogle(page)
  await signInGoogle(page)
  await makeDefault(page)
  await storageMenu(page, GOOGLE, 'Sign out')
  await expect(storageRow(page, GOOGLE)).toContainText('Not signed in on this device')
  google.state.account = right
  await signInGoogle(page)
  await go(page, 'Files')
  await uploaded(page, 'mine.txt', Buffer.from('mine'))
  expect(google.files()).toHaveLength(1)
})

test('files go to OneDrive and come back whole, also once its token has expired and after a sign-out', async ({ browserName, context, page }) => {
  test.skip(browserName !== 'chromium', 'only Chromium gives a frame the cookies of its service, as FKN does')
  const onedrive = createOnedriveService()
  await routeOnedrive(context, onedrive)
  const refreshes = () => onedrive.state.log.filter(line => line === 'GET onedrive.live.com/').length
  let known = 0
  await goThrough(page, {
    label: 'OneDrive', origin: ONEDRIVE_ORIGIN, service: onedrive, add: addOnedrive, signIn: signInOnedrive,
    before: () => {
      known = refreshes()
      onedrive.expireTokens()
    },
  })
  expect(refreshes()).toBeGreaterThan(known)
})

test('with the extension the browser\'s own session is not offered for Google Drive and OneDrive, which are added on FKN\'s jar', async ({ page }) => {
  await shell(page)
  await fake(page, 'setExtension', true)
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const own = page.getByRole('dialog', { name: 'Add storage' }).getByLabel('Use my browser\'s own session', { exact: true })
  for (const label of ['OneDrive', 'Google Drive']) {
    await field(page, 'Kind').selectOption({ label: 'Memory Files' })
    await own.check()
    await field(page, 'Kind').selectOption({ label })
    await expect(own).toHaveCount(0)
  }
  await field(page, 'Name').fill('Google Drive')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const jars = await within(page.evaluate(() => {
    const view = (globalThis as unknown as { __driveApp: { state: () => { session: { library: { view: () => { backends: Map<string, { name: string, jar?: string }> } } } } } })
      .__driveApp.state().session.library.view()
    return [...view.backends.values()].map(entry => `${entry.name} ${entry.jar}`)
  }), 'the stored jar')
  expect(jars).toEqual(['Google Drive persistent'])
})
