// What a person sees instead of their files when there is no account, a locked or reset key, and which product this is.
import { boot, cutFkn, expect, fake, grid, shell, test, within } from './fixture'

test('signed out shows Sign in, and signing in opens the files', async ({ page }) => {
  await shell(page)
  await fake(page, 'signOut')
  await expect(page.getByRole('heading', { name: 'Drive' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Privacy' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/banou26/drive')
  await expect(page.getByRole('link', { name: 'The Orange Room on Discord' })).toHaveAttribute('href', 'https://discord.gg/ng6MtBRjUV')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(grid(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'tester' })).toBeVisible()
})

test('a page opened while FKN cannot be reached says so, and opens the files once it can', async ({ page }) => {
  const back = await cutFkn(page)
  await boot(page)
  await expect(page.getByText('FKN cannot be reached.')).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(0)
  await back()
  await expect(grid(page)).toBeVisible()
})

test('locked storage shows Unlock, which opens the files', async ({ page }) => {
  await shell(page)
  await fake(page, 'setLocked', true)
  await page.reload()
  await expect(page.getByText('Your storage is locked.')).toBeVisible()
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(grid(page)).toBeVisible()
})

test('a sync that fails after the files were shown keeps them on screen with one line', async ({ page }) => {
  await shell(page)
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('menuitem', { name: 'New folder' }).click()
  await page.getByRole('textbox').fill('Kept')
  await page.getByRole('button', { name: 'Create' }).click()
  await expect(grid(page).getByText('Kept')).toBeVisible()
  await fake(page, 'failNext', 'files.list', 'unavailable')
  await within(page.evaluate(() => void window.dispatchEvent(new Event('online'))), 'online event')
  await expect(page.getByText('Storage cannot be reached.')).toBeVisible()
  await expect(grid(page).getByText('Kept')).toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('Storage cannot be reached.')).toBeHidden()
  await expect(grid(page).getByText('Kept')).toBeVisible()
})

test('a library under a reset key shows the retired screen', async ({ page }) => {
  await shell(page)
  await fake(page, 'setRetired', 'v2/root')
  await page.reload()
  await expect(page.getByText('These files were encrypted with a key that has been reset and can no longer be opened.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
})

test('the privacy page opens signed out', async ({ page }) => {
  await shell(page)
  await fake(page, 'signOut')
  await page.getByRole('link', { name: 'Privacy' }).click()
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible()
  await expect(page).toHaveTitle('Privacy - Drive')
  await expect(page.getByRole('link', { name: 'admin@horionsoftware.com' })).toHaveAttribute('href', 'mailto:admin@horionsoftware.com')
})

test('?site=photos names the product Photos and keeps it across a reload of /', async ({ page }) => {
  await shell(page, '/?site=photos')
  const rail = page.getByRole('navigation', { name: 'Sections' })
  await expect(rail.getByText('Photos', { exact: true }).first()).toBeVisible()
  await expect(page).toHaveTitle('Photos - Photos')
  await shell(page, '/')
  await expect(page).toHaveTitle('Photos - Photos')
  await expect(page).toHaveURL(/\/photos$/)
})

test('a plain load names the product Drive', async ({ page }) => {
  await boot(page)
  const rail = page.getByRole('navigation', { name: 'Sections' })
  await expect(rail.getByText('Drive', { exact: true })).toBeVisible()
  await expect(rail.getByRole('link')).toHaveText(['Files', 'Recent', 'Starred', 'Photos', 'Albums', 'Shared', 'Trash', 'Storage', /of/, 'Privacy', '', ''])
  await expect(rail.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/banou26/drive')
  await expect(rail.getByRole('link', { name: 'The Orange Room on Discord' })).toHaveAttribute('href', 'https://discord.gg/ng6MtBRjUV')
  await expect(page).toHaveTitle('Files - Drive')
})
