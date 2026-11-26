// Two tabs of one account share the library through the broadcast channel, while uploads stay with the tab that started them.
import { diskFile, expect, row, rowMenu, shell, test, upload, uploadRow } from './fixture'

test('a rename in one tab shows in the other, and an upload is listed only where it started', async ({ context, page }) => {
  await shell(page)
  await upload(page, [diskFile('shared.txt', 'shared')])
  await expect(uploadRow(page, 'shared.txt')).toContainText('Done')

  const other = await context.newPage()
  await shell(other)
  await expect(row(other, 'shared.txt')).toBeVisible()

  await rowMenu(page, 'shared.txt', 'Rename')
  const rename = page.getByRole('dialog', { name: 'Rename' })
  await rename.getByRole('textbox', { name: 'Name' }).fill('renamed.txt')
  await rename.getByRole('button', { name: 'Rename' }).click()
  await expect(rename).toHaveCount(0)
  await expect(row(other, 'renamed.txt')).toBeVisible()

  await upload(page, [diskFile('mine.txt', 'mine')])
  await expect(uploadRow(page, 'mine.txt')).toContainText('Done')
  await expect(row(other, 'mine.txt')).toBeVisible()
  await expect(other.getByRole('region', { name: 'Uploads' })).toHaveCount(0)
  await expect(other.getByRole('button', { name: /^Uploads/ })).toHaveCount(0)
})
