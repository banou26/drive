// What the storage journeys share: the servers `npm run test:e2e:storage` started, the app's own raw stores to look
// inside them from node, and the Storage screen's controls.
import type { Page } from '@playwright/test'
import type { RawStore } from '../../src/backends/raw'
import type { S3Config } from '../../src/domain/types'

import { createS3Store } from '../../src/backends/raw/s3'
import { EMPTY_SHA256, signRequest } from '../../src/backends/raw/sigv4'
import { createWebDavStore } from '../../src/backends/raw/webdav'
import { readAll } from '../../src/crypto/bytes'
import { diskFile, expect, row, upload, uploadRow, within } from '../e2e/fixture'

const required = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: run npm run test:e2e:storage`)
  return JSON.parse(value) as Record<string, string>
}

export const BUCKET = 'drive-e2e'

export const seaweed = () => {
  const server = required('DRIVE_SEAWEED')
  return { endpoint: server.endpoint!, accessKeyId: server.accessKeyId!, secretAccessKey: server.secretAccessKey! }
}

export const dav = () => {
  const server = required('DRIVE_DAV')
  return { url: server.url!, username: server.username!, password: server.password! }
}

const s3Config = (prefix: string): S3Config & { encrypted: boolean } =>
  ({ kind: 's3', name: 'look', region: 'us-east-1', bucket: BUCKET, prefix, pathStyle: true, encrypted: true, ...seaweed() })

export const createBucket = async () => {
  const signed = await signRequest(s3Config(''), { method: 'PUT', key: '', payload: EMPTY_SHA256, now: Date.now() })
  const response = await fetch(signed.url, { method: 'PUT', headers: signed.headers })
  if (!response.ok && response.status !== 409) throw new Error(`CreateBucket answered ${response.status}`)
}

/** The bucket under `prefix`, read with the app's own store. */
export const bucket = (prefix: string): RawStore => createS3Store(s3Config(prefix))

/** What lies on the WebDAV server, or in `folder` there, a path that ends in `/`. */
export const davFolder = (folder = ''): RawStore => {
  const { url, username, password } = dav()
  return createWebDavStore({ kind: 'webdav', name: 'look', url: `${url}${folder}`, auth: { username, password } })
}

export const paths = async (store: RawStore, under = '') => (await store.list(under)).map(entry => entry.path).sort()

export const text = async (store: RawStore, path: string) => {
  const size = await store.size(path)
  return size === null ? null : new TextDecoder().decode(await readAll(store.read(path, 0, size)))
}

/** The names of an encrypted picture and of its thumbnail, which do not tell which is which. */
export const withThumbnail = (name: RegExp) => [expect.stringMatching(name), expect.stringMatching(name)]

export const runTag = () => crypto.randomUUID().slice(0, 8)

/** Follows a rail link inside the app, through the drawer on a narrow screen. */
export const go = async (page: Page, label: string) => {
  const menu = page.getByRole('button', { name: 'Menu' })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).last().click()
  if (label === 'Storage') await expect(page.getByRole('heading', { name: 'Storage', level: 1 })).toBeVisible()
}

export const storageRow = (page: Page, name: string) => page.getByRole('listitem', { name, exact: true })

export const storageMenu = async (page: Page, name: string, item: string) => {
  await storageRow(page, name).getByRole('button', { name: 'More' }).click()
  await page.getByRole('menu', { name }).getByRole('menuitem', { name: item, exact: true }).click()
}

export const field = (page: Page, label: string) => page.getByRole('dialog').getByLabel(label, { exact: true })

export type S3Fields = { name: string, prefix: string, secret?: string, encrypted?: boolean }

/** Opens the Add dialog and fills it for the SeaweedFS bucket under `prefix`. */
export const fillS3 = async (page: Page, { name, prefix, secret, encrypted = true }: S3Fields) => {
  const server = seaweed()
  await page.getByRole('button', { name: 'Add storage' }).click()
  await expect(page.getByRole('dialog', { name: 'Add storage' })).toBeVisible()
  await field(page, 'Name').fill(name)
  await field(page, 'Endpoint').fill(server.endpoint)
  await field(page, 'Region').fill('us-east-1')
  await field(page, 'Bucket').fill(BUCKET)
  await field(page, 'Access key ID').fill(server.accessKeyId)
  await field(page, 'Secret access key').fill(secret ?? server.secretAccessKey)
  await field(page, 'Folder (optional)').fill(prefix)
  await field(page, 'Path-style addresses').check()
  if (!encrypted) await field(page, 'Encrypt files').uncheck()
}

export const save = async (page: Page) => {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
}

export const addS3 = async (page: Page, fields: S3Fields) => {
  await fillS3(page, fields)
  await save(page)
  await expect(storageRow(page, fields.name)).toBeVisible()
}

export const uploaded = async (page: Page, name: string, content: string | Buffer) => {
  await upload(page, [diskFile(name, content)])
  await expect(uploadRow(page, name).last()).toContainText('Done', { timeout: 15_000 })
  await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()
}

const opened = async (page: Page, name: string) => {
  const viewer = page.getByRole('dialog', { name })
  await expect(async () => {
    await row(page, name).dblclick()
    await expect(viewer).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 15_000 })
  return viewer
}

/** Opens the text `name` in the viewer. A journey that counts what is stored takes texts: a picture gets a small one beside it. */
export const opensText = async (page: Page, name: string, said: string) => {
  await expect((await opened(page, name)).locator('pre')).toHaveText(said, { timeout: 15_000 })
  await page.keyboard.press('Escape')
}

/** Opens `name` in the viewer and waits for the image to decode. */
export const opensImage = async (page: Page, name: string) => {
  const image = (await opened(page, name)).getByRole('img', { name })
  await expect.poll(() => within(image.evaluate((element: HTMLImageElement) => element.naturalWidth), 'naturalWidth'), { timeout: 15_000 }).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
}

/** Waits until every change made here is stored, so a reload loses nothing. */
export const stored = (page: Page) =>
  expect.poll(() => within(page.evaluate(() => (globalThis as unknown as { __driveApp: { state: () => { session: { library: { pending: () => boolean } } } } })
    .__driveApp.state().session.library.pending()), 'library.pending'), { timeout: 15_000 }).toBe(false)

type Reconciling = { subscribe: (listener: () => void) => () => void, view: () => { running: boolean } }

/** Settles when the reconciler next finishes a pass. Start it before that pass begins. */
export const nextPass = (page: Page) =>
  within(page.evaluate(() => new Promise<void>(resolve => {
    const { reconciler } = (globalThis as unknown as { __driveApp: { state: () => { session: { reconciler: Reconciling } } } }).__driveApp.state().session
    const stop = reconciler.subscribe(() => {
      if (reconciler.view().running) return
      stop()
      resolve()
    })
  })), 'the next reconcile pass')
