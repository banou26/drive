// Downloads stream through the service worker, one file as itself and a selection as a zip of its paths.
import { readFileSync } from 'node:fs'

import { diskFile, expect, newFolder, row, rowMenu, shell, test, upload, uploadRow, zipNames } from './fixture'

test('a file downloads as its own bytes and a selection as a zip of its paths', async ({ page }) => {
  await shell(page)
  const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, index) => (index * 7) % 256))
  await upload(page, [diskFile('data.bin', bytes)])
  await expect(uploadRow(page, 'data.bin')).toContainText('Done')

  const single = page.waitForEvent('download', { timeout: 15_000 })
  await rowMenu(page, 'data.bin', 'Download')
  const file = await single
  expect(file.suggestedFilename()).toBe('data.bin')
  expect(readFileSync(await file.path())).toEqual(bytes)

  await newFolder(page, 'Docs')
  await row(page, 'Docs').dblclick()
  await upload(page, [diskFile('inner.txt', 'inner')])
  await expect(uploadRow(page, 'inner.txt')).toContainText('Done')
  await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Files' }).click()

  await row(page, 'Docs').click()
  await row(page, 'data.bin').click({ modifiers: ['ControlOrMeta'] })
  const zipped = page.waitForEvent('download', { timeout: 15_000 })
  await page.getByRole('toolbar', { name: 'Selection' }).getByRole('button', { name: 'Download' }).click()
  const zip = await zipped
  expect(zip.suggestedFilename()).toBe('Drive.zip')
  expect(zipNames(readFileSync(await zip.path())).sort()).toEqual(['Docs/inner.txt', 'data.bin'])
})
