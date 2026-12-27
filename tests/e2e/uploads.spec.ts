// Uploads survive a reload through the journal, with a file handle where the platform gives one, and pause on a full account.
import type { App } from '../../src/app/app'

import { diskFile, expect, fake, row, shell, test, upload, uploadRow } from './fixture'

test('after a reload an upload needs its file, and only the same file completes it', async ({ page }) => {
  await shell(page)
  await fake(page, 'hold', 'objects.put')
  const original = diskFile('big.txt', 'x'.repeat(5_000))
  await upload(page, [original])
  await expect(uploadRow(page, 'big.txt')).toContainText('0%')

  await page.reload()
  await expect(uploadRow(page, 'big.txt')).toContainText('Needs file')

  const choose = async (path: string) => {
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 })
    await uploadRow(page, 'big.txt').getByRole('button', { name: 'Choose file' }).click()
    await (await chooser).setFiles(path, { timeout: 10_000 })
  }
  await choose(diskFile('big.txt', 'y'.repeat(4_000)))
  await expect(uploadRow(page, 'big.txt')).toContainText('Needs file')
  await expect(row(page, 'big.txt')).toHaveCount(0)

  await choose(original)
  await expect(uploadRow(page, 'big.txt')).toContainText('Done')
  await expect(row(page, 'big.txt')).toBeVisible()
})

test.describe('with the platform picker', () => {
  test.use({ nativePicker: true })
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium hands a page a file it can open again')

  test('an upload with a stored handle resumes after a reload with no picker', async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window, {
        showOpenFilePicker: async () => [await (await navigator.storage.getDirectory()).getFileHandle('handle.txt')],
      })
    })
    await shell(page)
    await page.evaluate(async () => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('handle.txt', { create: true })
      const writable = await handle.createWritable()
      await writable.write('from a handle')
      await writable.close()
    }, undefined)
    let chooser = false
    page.on('filechooser', () => {
      chooser = true
    })
    await fake(page, 'hold', 'objects.put')
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.getByRole('menuitem', { name: 'File upload' }).click()
    await expect(uploadRow(page, 'handle.txt')).toContainText('0%')

    await page.reload()
    await expect(uploadRow(page, 'handle.txt')).toContainText('Done')
    await expect(row(page, 'handle.txt')).toBeVisible()
    expect(chooser).toBe(false)
  })
})

test('an upload goes on without Resume when the space has already come back', async ({ page }) => {
  await shell(page)
  await fake(page, 'setQuotaLimit', 2_000)
  await page.evaluate(() => (window as unknown as { __driveApp: App }).__driveApp.state().session!.quota.refresh())
  await fake(page, 'setQuotaLimit', 1_000_000_000)
  await upload(page, [diskFile('fits.txt', 'z'.repeat(10_000))])
  await expect(uploadRow(page, 'fits.txt')).toContainText('Done')
  await expect(row(page, 'fits.txt')).toHaveCount(1)
  expect(await fake(page, 'objectUrls')).toHaveLength(1)
})

test('a full account pauses uploads, and Resume finishes them once there is room', async ({ page }) => {
  await shell(page)
  await fake(page, 'setQuotaLimit', 2_000)
  await upload(page, [diskFile('large.txt', 'z'.repeat(10_000))])
  const panel = page.getByRole('region', { name: 'Uploads' })
  await expect(panel.getByText('Storage is full.')).toBeVisible()
  await expect(uploadRow(page, 'large.txt')).toContainText('Waiting')

  await fake(page, 'setQuotaLimit', 1_000_000_000)
  await panel.getByRole('button', { name: 'Resume' }).click()
  await expect(uploadRow(page, 'large.txt')).toContainText('Done')
  await expect(panel.getByText('Storage is full.')).toHaveCount(0)
  await expect(row(page, 'large.txt')).toBeVisible()
})
