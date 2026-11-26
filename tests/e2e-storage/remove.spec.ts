// Removing a storage, or the copies on it, never loses a file: a storage holding the only copy of a file stays, and
// copies are dropped only where another storage holds the file.
import { expect, fake, shell, test } from '../e2e/fixture'
import { png } from '../e2e/make-media'
import { addS3, createBucket, go, opensImage, paths, bucket, runTag, storageMenu, storageRow, uploaded } from './rig'

test.beforeAll(createBucket)

test('a storage holding the only copy of a file is not removed, and is once FKN has caught up', async ({ page }) => {
  await shell(page)
  await go(page, 'Storage')
  await addS3(page, { name: 'Solo', prefix: `solo-${runTag()}` })
  await storageMenu(page, 'Solo', 'Make default')
  await go(page, 'Files')
  await uploaded(page, 'red.png', png(4, 3, [200, 0, 0]))
  expect(await fake(page, 'objectUrls')).toEqual([])

  await page.evaluate(() => {
    const driveFake = (globalThis as unknown as { __driveFake: { hold: (member: string) => () => void } }).__driveFake
    Object.assign(globalThis, { __release: driveFake.hold('objects.put') })
  })
  await go(page, 'Storage')
  await storageMenu(page, 'FKN Storage', 'Keep a copy here')
  await expect(storageRow(page, 'FKN Storage')).toContainText('0 of 1 files')
  await storageMenu(page, 'FKN Storage', 'Make default')
  await storageMenu(page, 'Solo', 'Remove')
  const confirm = page.getByRole('dialog', { name: 'Remove storage' })
  await expect(confirm).toContainText('This storage will be removed. Its files are left where they are.')
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await expect(confirm.getByRole('alert')).toHaveText('1 file exists only on this storage.')
  await confirm.getByRole('button', { name: 'Cancel' }).click()

  await page.evaluate(() => (globalThis as unknown as { __release: () => void }).__release())
  await expect(storageRow(page, 'FKN Storage')).toContainText('Up to date', { timeout: 20_000 })
  await storageMenu(page, 'Solo', 'Remove')
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(storageRow(page, 'Solo')).toHaveCount(0)
  await go(page, 'Files')
  await opensImage(page, 'red.png')
})

test('Remove copies on FKN, once S3 is the default and holds everything, empties FKN and keeps every file', async ({ page }) => {
  const prefix = `main-${runTag()}`
  await shell(page)
  await uploaded(page, 'red.png', png(4, 3, [200, 0, 0]))
  await uploaded(page, 'green.png', png(5, 3, [0, 200, 0]))
  expect(await fake(page, 'objectUrls')).toHaveLength(2)

  await go(page, 'Storage')
  await addS3(page, { name: 'Main', prefix })
  await storageMenu(page, 'Main', 'Make default')
  await expect(storageRow(page, 'Main')).toContainText('Up to date', { timeout: 20_000 })
  expect(await paths(bucket(prefix))).toHaveLength(2)

  await storageMenu(page, 'FKN Storage', 'Remove copies')
  const confirm = page.getByRole('dialog', { name: 'Remove copies' })
  await expect(confirm).toContainText('Copies on this storage will be deleted. Files that exist only here are kept.')
  await confirm.getByRole('button', { name: 'Remove copies' }).click()
  await expect(storageRow(page, 'FKN Storage')).toContainText('2 removed, 0 kept.', { timeout: 15_000 })
  await expect.poll(() => fake(page, 'objectUrls')).toEqual([])

  await go(page, 'Files')
  await opensImage(page, 'red.png')
  await opensImage(page, 'green.png')
})
