// The uploads panel and the Move dialog draw a window of rows, so a folder upload of thousands of files or a library
// of thousands of folders stays fast.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { diskFile, expect, fake, row, rowMenu, shell, test, upload, uploadRow } from './fixture'

test('2,000 queued uploads draw fewer than 80 rows', async ({ page }) => {
  test.setTimeout(120_000)
  await shell(page)
  await fake(page, 'hold', 'objects.put')
  const dir = mkdtempSync(join(tmpdir(), 'drive-e2e-many-'))
  const paths = Array.from({ length: 2_000 }, (_, index) => {
    const path = join(dir, `tiny-${String(index).padStart(4, '0')}.txt`)
    writeFileSync(path, String(index))
    return path
  })
  await upload(page, paths)
  const panel = page.getByRole('region', { name: 'Uploads' })
  await expect(panel).toContainText('0 of 2000', { timeout: 30_000 })
  await expect(uploadRow(page, 'tiny-0000.txt')).toBeVisible()
  expect(await panel.getByRole('listitem').count()).toBeLessThan(80)
})

test('the Move dialog on 3,000 folders draws fewer than 120 rows, expands a folder and moves into it', async ({ page }) => {
  test.setTimeout(120_000)
  await shell(page)
  await fake(page, 'seedFolders', 30, 99)
  await shell(page)
  await upload(page, [diskFile('move-me.txt', 'moving')])
  await expect(uploadRow(page, 'move-me.txt')).toContainText('Done')

  await page.getByRole('searchbox', { name: 'Search' }).fill('move-me')
  await rowMenu(page, 'move-me.txt', 'Move')
  const dialog = page.getByRole('dialog', { name: 'Move to' })
  await expect(dialog.getByRole('radio', { name: 'folder-0001' })).toBeVisible()
  expect(await dialog.locator('li').count()).toBeLessThan(120)
  await expect(dialog.getByRole('radio', { name: 'inner-0002-001' })).toHaveCount(0)

  await dialog.getByRole('button', { name: 'Expand folder-0002' }).click()
  await dialog.getByRole('radio', { name: 'inner-0002-001' }).click()
  expect(await dialog.locator('li').count()).toBeLessThan(120)
  await dialog.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(row(page, 'move-me.txt')).toContainText('Files / folder-0002 / inner-0002-001')
})
