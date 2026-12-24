// Storage a person adds is reached by their browser under the built policy, so these journeys run the test build
// against a real S3 server (SeaweedFS) and look inside the bucket from node with the app's own store.
import { expect, fake, newFolder, row, rowMenu, shell, test } from '../e2e/fixture'
import { png } from '../e2e/make-media'
import {
  addS3, bucket, createBucket, field, fillS3, go, nextPass, opensImage, opensText, paths, runTag, save, storageMenu, storageRow, stored, text, uploaded, withThumbnail,
} from './rig'

test.beforeAll(createBucket)

test('every browser this run launches is muted', () => {
  const args = test.info().project.use.launchOptions?.args ?? []
  expect(args).toContain('--mute-audio')
})

test('an encrypted S3 storage made the default takes an upload, and the file opens from it', async ({ page }) => {
  const prefix = `encrypted-${runTag()}`
  await shell(page)
  await go(page, 'Storage')
  await fillS3(page, { name: 'SeaweedFS', prefix })
  await expect(field(page, 'Secret access key')).toHaveAttribute('type', 'password')
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  await dialog.getByRole('button', { name: 'Test' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Connected.', { timeout: 15_000 })
  await save(page)
  await storageMenu(page, 'SeaweedFS', 'Make default')
  await expect(storageRow(page, 'SeaweedFS')).toContainText('S3 · Default · Encrypted')

  await go(page, 'Files')
  await uploaded(page, 'red.png', png(4, 3, [200, 0, 0]))
  await expect.poll(() => paths(bucket(prefix)), { timeout: 15_000 }).toEqual(withThumbnail(/^objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/))
  expect(await fake(page, 'objectUrls')).toEqual([])
  await opensImage(page, 'red.png')
})

test('wrong credentials are refused by Test, and Save keeps nothing', async ({ page }) => {
  await shell(page)
  await go(page, 'Storage')
  await fillS3(page, { name: 'Wrong', prefix: `wrong-${runTag()}`, secret: 'not-the-secret' })
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  await dialog.getByRole('button', { name: 'Test' }).click()
  await expect(dialog.getByRole('status')).toHaveText('The credentials were refused.', { timeout: 15_000 })
  await field(page, 'Name').fill('Still wrong')
  await expect(dialog.getByRole('status')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByRole('status')).toHaveText('The credentials were refused.', { timeout: 15_000 })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(storageRow(page, 'Still wrong')).toHaveCount(0)
  expect(await page.evaluate(() => (globalThis as unknown as { __driveApp: { state: () => { session: { library: { view: () => { backends: Map<string, unknown> } } } } } })
    .__driveApp.state().session.library.view().backends.size)).toBe(0)
})

test('a mirror on S3 catches up, and serves the file once FKN has lost its copy', async ({ page }) => {
  const prefix = `mirror-${runTag()}`
  await shell(page)
  const startup = nextPass(page)
  await uploaded(page, 'notes.txt', 'terms')
  const urls = await fake(page, 'objectUrls')
  expect(urls).toHaveLength(1)

  await go(page, 'Storage')
  await addS3(page, { name: 'Mirror', prefix })
  await expect(storageRow(page, 'Mirror')).toContainText('S3 · Encrypted')
  await startup
  await storageMenu(page, 'Mirror', 'Keep a copy here')
  await expect(storageRow(page, 'Mirror')).toContainText('S3 · Keeps a copy · Encrypted')
  await expect(storageRow(page, 'Mirror')).toContainText('0 of 1 files')
  await expect(storageRow(page, 'Mirror')).toContainText('Up to date', { timeout: 20_000 })
  expect(await paths(bucket(prefix))).toHaveLength(1)

  await stored(page)
  await fake(page, 'dropObject', urls[0]!)
  expect(await fake(page, 'objectUrls')).toEqual([])
  await shell(page)
  await opensText(page, 'notes.txt', 'terms')
})

test('a readable S3 storage keeps each file at its path, follows renames, and tags a second file of one name', async ({ page }) => {
  test.setTimeout(120_000)
  const prefix = `readable-${runTag()}`
  const store = bucket(prefix)
  const keys = () => paths(store)
  await shell(page)
  await go(page, 'Storage')
  await fillS3(page, { name: 'Readable', prefix, encrypted: false })
  await expect(page.getByRole('dialog')).toContainText('File contents, names and folders will be readable on this storage.')
  await save(page)
  await expect(storageRow(page, 'Readable')).toContainText('S3 · Not encrypted')
  await storageMenu(page, 'Readable', 'Make default')

  await go(page, 'Files')
  await newFolder(page, 'Docs')
  await row(page, 'Docs').dblclick()
  await expect(page.getByRole('navigation', { name: 'Folder path' })).toContainText('Docs')
  await uploaded(page, 'a.txt', 'alpha')
  await expect.poll(keys, { timeout: 15_000 }).toEqual(['Docs/a.txt'])
  expect(await text(store, 'Docs/a.txt')).toBe('alpha')

  await rowMenu(page, 'a.txt', 'Rename')
  await page.getByRole('dialog', { name: 'Rename' }).getByRole('textbox', { name: 'Name' }).fill('b.txt')
  await page.getByRole('dialog', { name: 'Rename' }).getByRole('button', { name: 'Rename' }).click()
  await expect.poll(keys, { timeout: 20_000 }).toEqual(['Docs/b.txt'])
  expect(await text(store, 'Docs/b.txt')).toBe('alpha')

  await go(page, 'Files')
  await rowMenu(page, 'Docs', 'Rename')
  await page.getByRole('dialog', { name: 'Rename' }).getByRole('textbox', { name: 'Name' }).fill('Papers')
  await page.getByRole('dialog', { name: 'Rename' }).getByRole('button', { name: 'Rename' }).click()
  await expect.poll(keys, { timeout: 20_000 }).toEqual(['Papers/b.txt'])

  await row(page, 'Papers').dblclick()
  await expect(page.getByRole('navigation', { name: 'Folder path' })).toContainText('Papers')
  await uploaded(page, 'a.txt', 'first')
  await expect.poll(keys, { timeout: 15_000 }).toEqual(['Papers/a.txt', 'Papers/b.txt'])
  await uploaded(page, 'a.txt', 'second')
  await expect.poll(keys, { timeout: 15_000 }).toEqual([expect.stringMatching(/^Papers\/a \([\w-]{8}\)\.txt$/), 'Papers/a.txt', 'Papers/b.txt'])
  const tagged = (await keys())[0]!
  expect(await text(store, tagged)).toBe('second')
  expect(await text(store, 'Papers/a.txt')).toBe('first')
})
