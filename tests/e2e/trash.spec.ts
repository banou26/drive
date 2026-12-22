// What sat in the trash for 30 days by this device's clock is deleted for good, bytes included, when the library opens.
import { diskFile, expect, fake, rowMenu, shell, test, upload, uploadRow } from './fixture'

const DAY = 24 * 60 * 60 * 1_000

test('without a connection nothing is deleted for good, and the dialog says so', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('kept.txt', 'kept')])
  await expect(uploadRow(page, 'kept.txt')).toContainText('Done')
  await rowMenu(page, 'kept.txt', 'Move to trash')
  await page.getByRole('link', { name: 'Trash' }).click()
  await page.getByRole('button', { name: 'Empty trash' }).click()
  const confirm = page.getByRole('dialog', { name: 'Empty trash' })
  await fake(page, 'failNext', 'files.list', 'unavailable')
  await confirm.getByRole('button', { name: 'Empty trash' }).click()
  await expect(confirm.getByRole('alert')).toHaveText('That did not work. Try again.')
  await expect(page.getByRole('grid').getByRole('row').filter({ hasText: 'kept.txt' })).toBeVisible()
  await confirm.getByRole('button', { name: 'Empty trash' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText('Trash is empty')).toBeVisible()
})

// Closing it would look like a way to stop that, and nothing does.
test('the dialog stays while the trash is being emptied', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('old.txt', 'old')])
  await expect(uploadRow(page, 'old.txt')).toContainText('Done')
  await rowMenu(page, 'old.txt', 'Move to trash')
  await page.getByRole('link', { name: 'Trash' }).click()
  await page.getByRole('button', { name: 'Empty trash' }).click()
  const confirm = page.getByRole('dialog', { name: 'Empty trash' })
  await page.evaluate(() => {
    const driveFake = (globalThis as unknown as { __driveFake: { hold: (member: string) => () => void } }).__driveFake
    Object.assign(globalThis, { __release: driveFake.hold('files.list') })
  })
  await confirm.getByRole('button', { name: 'Empty trash' }).click()
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await confirm.getByRole('button', { name: 'Close' }).click()
  await page.keyboard.press('Escape')
  await expect(confirm).toBeVisible()
  await page.evaluate(() => (globalThis as unknown as { __release: () => void }).__release())
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText('Trash is empty')).toBeVisible()
})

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
