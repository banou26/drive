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
  await expect(page.getByText('a random value that Drive uses in the names of some files on storage you add')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Storage in another service', level: 2 })).toBeVisible()
  for (const sentence of [
    'If you add storage inside another service, Drive opens pages of that service in a frame and stores your files through them, in the session you signed in to there.',
    'Google Drive and OneDrive are the services Drive can use this way today.',
    'For Google Drive the frame holds empty pages at drive.google.com and drive.usercontent.google.com. Nothing of Google\'s web app is loaded in them. For OneDrive the frame holds an empty page at onedrive.live.com and briefly loads OneDrive there when its short-lived token needs refreshing.',
    'It is not your browser\'s own session: signing in to that service in a browser tab does not sign Drive in.',
    'That service is reached through FKN\'s servers, so it sees an FKN address and not yours. What you upload and download there counts toward a daily volume: a free FKN account moves 5 GB a day at full speed and is slowed after that until the next day (UTC).',
    'With encryption off, they pass through FKN\'s servers readable.',
    'What Drive stored in Google Drive or OneDrive is deleted there for good and does not go to that service\'s trash or recycle bin. A file that was there before Drive does. On Google Drive the older copy also goes for good when a file is stored again; on OneDrive an overwritten copy can stay in its recycle bin or version history.',
  ]) await expect(page.getByText(sentence), sentence).toBeVisible()
  await expect(page.getByText('Without the extension')).toHaveCount(0)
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
  await expect(field('Kind').locator('option')).toHaveText(['S3', 'WebDAV', 'Memory Files', 'Google Drive', 'OneDrive'])
  await field('Name').fill('Example')
  await field('Endpoint').fill('http://example.com')
  for (const label of ['Endpoint', 'Region', 'Bucket', 'Access key ID', 'Secret access key', 'Folder (optional)']) {
    await expect(field(label)).toHaveAttribute('autocomplete', 'off')
    await expect(field(label)).toHaveAttribute('spellcheck', 'false')
    await expect(field(label)).toHaveAttribute('autocapitalize', /^(off|none)$/)
  }
  await expect(field('Secret access key')).toHaveAttribute('type', 'password')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Enter an https address.')
  await expect(field('Endpoint')).toHaveAttribute('aria-invalid', 'true')
  await field('Encrypt files').uncheck()
  await expect(dialog).toContainText('File contents, names and folders will be readable on this storage.')
})

test('on a phone the storage warning and encryption setting stay clear of Save', async ({ page }) => {
  await storage(page)
  await page.setViewportSize({ width: 390, height: 800 })
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  const encryption = dialog.getByLabel('Encrypt files')
  await expect(encryption).toBeChecked()
  await encryption.uncheck()
  const warning = dialog.getByText('File contents, names and folders will be readable on this storage.')
  await expect(warning).toBeVisible()
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    const box = await warning.boundingBox()
    const save = await dialog.getByRole('button', { name: 'Save' }).boundingBox()
    expect(box).not.toBeNull()
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(save?.y ?? 0)
    expect(await warning.evaluate(el => {
      const rect = el.getBoundingClientRect()
      return [rect.top + 2, rect.bottom - 2].every(y => el.contains(document.elementFromPoint(rect.left + 8, y)))
    })).toBe(true)
    await expect(encryption).toBeInViewport({ ratio: 1 })
    await dialog.getByLabel('Secret access key').focus()
    for (const label of ['Folder (optional)', 'Path-style addresses']) {
      await page.keyboard.press('Tab')
      const field = dialog.getByLabel(label, { exact: true })
      await expect(field).toBeFocused()
      await expect.poll(() => field.evaluate(element => {
        const rect = element.getBoundingClientRect()
        return document.elementFromPoint(rect.x + 4, rect.y + rect.height / 2) === element
      }), { message: label, timeout: 2_000 }).toBe(true)
    }
  }
  await encryption.check()
  await expect(warning).toHaveCount(0)
})
