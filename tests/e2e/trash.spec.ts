// What sat in the trash for 30 days by this device's clock is deleted for good, bytes included, when the library opens.
import { diskFile, expect, fake, rowMenu, shell, test, upload, uploadRow } from './fixture'

const DAY = 24 * 60 * 60 * 1_000

test('a file trashed 31 days ago is gone from the trash and its bytes are deleted', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('old.txt', 'old')])
  await expect(uploadRow(page, 'old.txt')).toContainText('Done')
  await rowMenu(page, 'old.txt', 'Move to trash')
  await page.getByRole('link', { name: 'Trash' }).click()
  await expect(page.getByRole('grid').getByRole('row').filter({ hasText: 'old.txt' })).toBeVisible()
  await expect.poll(async () => (await fake(page, 'filePaths')).filter(path => path.startsWith('v2/log/')).length).toBeGreaterThan(1)
  expect(await fake(page, 'objectUrls')).toHaveLength(1)

  await page.clock.install({ time: Date.now() + 31 * DAY })
  await page.reload()
  await expect(page.getByText('Trash is empty')).toBeVisible()
  await expect.poll(() => fake(page, 'objectUrls')).toEqual([])
})
