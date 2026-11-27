// The Storage screen and the privacy page without any server of their own: the storage journeys against real servers
// are in tests/e2e-storage, run by `npm run test:e2e:storage`.
import { boot, expect, shell, test } from './fixture'

const storage = async (page: Parameters<typeof shell>[0]) => {
  await shell(page)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Storage', exact: true }).last().click()
  await expect(page.getByRole('heading', { name: 'Storage', level: 1 })).toBeVisible()
}

test('the privacy page says what is kept of storage a person adds', async ({ page }) => {
  await boot(page, '/privacy')
  await expect(page.getByRole('heading', { name: 'Storage you add', level: 2 })).toBeVisible()
  await expect(page.getByText('If you add storage of your own (an S3 bucket, a WebDAV server or a folder on this device), its address and credentials are kept in your encrypted library and nowhere else.')).toBeVisible()
  await expect(page.getByText('a file read this way passes through the FKN relay unencrypted')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Storage in another service', level: 2 })).toBeVisible()
  await expect(page.getByText('If you add storage inside another service, Drive opens that service\'s own web app in a frame and stores your files through it, in the session you signed in to there.')).toBeVisible()
  await expect(page.getByText('Google Drive is the service Drive can use this way today.')).toBeVisible()
  await expect(page.getByText('Without the extension, that service is reached through FKN\'s servers, so it sees an FKN address and not yours. What you upload and download there counts toward a daily volume: a free FKN account moves 5 GB a day at full speed and is slowed after that until the next day (UTC). Files there are encrypted in your browser unless you turn encryption off for that storage. With encryption off, they pass through FKN\'s servers readable.')).toBeVisible()
  await expect(page.getByText('daily relay volume')).toHaveCount(0)
})

test('the Storage screen lists FKN Storage as the default', async ({ page }) => {
  await storage(page)
  const fkn = page.getByRole('listitem', { name: 'FKN Storage', exact: true })
  await expect(fkn).toContainText('FKN · Default · Encrypted')
  await expect(fkn).toContainText('Up to date')
  await expect(fkn.getByRole('meter', { name: 'Storage used' })).toBeVisible()
})

test('the Add dialog refuses an http endpoint, hides its secret, and offers no folder without a folder picker', async ({ page }) => {
  await storage(page)
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  const field = (label: string) => dialog.getByLabel(label, { exact: true })
  await expect(field('Kind').locator('option')).toHaveText(['S3', 'WebDAV', 'Memory Files', 'Google Drive'])
  await field('Name').fill('Example')
  await field('Endpoint').fill('http://example.com')
  for (const label of ['Endpoint', 'Region', 'Bucket', 'Access key ID', 'Secret access key', 'Folder (optional)']) {
    await expect(field(label)).toHaveAttribute('autocomplete', 'off')
    await expect(field(label)).toHaveAttribute('spellcheck', 'false')
    await expect(field(label)).toHaveAttribute('autocapitalize', 'off')
  }
  await expect(field('Secret access key')).toHaveAttribute('type', 'password')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Enter an https address.')
  await expect(field('Endpoint')).toHaveAttribute('aria-invalid', 'true')
  await field('Encrypt files').uncheck()
  await expect(dialog).toContainText('File contents, names and folders will be readable on this storage.')
})
