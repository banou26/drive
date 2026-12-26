// Unified Files view across providers: separate v2/crawl/ index, grid + badges + filter strip, and right-click
// Providers backup checklist with remote replica deletion and last-provider guard.
import type { Locator, Page } from '@playwright/test'

import { go, stored, uploaded } from '../e2e-storage/rig'
import { expect, fake, grid, row, shell, test } from './fixture'
import { addSite, control, serviceState, signIn } from './site-helpers'

const seedSite = async (page: Page, path: string, body: string) => {
  const response = await page.request.post('/__site/control/seed', { data: { path, body }, timeout: 10_000 })
  expect(response.ok()).toBe(true)
}

const gridCard = (page: Page, name: string) => grid(page).getByRole('gridcell', { name, exact: true })

const openProvidersMenu = async (page: Page, target: Locator, name: string) => {
  await target.click({ button: 'right' })
  const menu = page.getByRole('menu', { name })
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Providers', exact: true }).click()
  const submenu = page.getByRole('menu', { name: 'Providers' })
  await expect(submenu).toBeVisible()
  return submenu
}

const closeMenus = async (page: Page) => {
  await page.keyboard.press('Escape')
  if (await page.getByRole('menu').count() > 0) await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
}

test('shows uploaded and separately crawled files in grid view and manages replicas from the Providers menu', async ({ page }) => {
  await shell(page)
  await seedSite(page, 'external.txt', 'external text')
  await seedSite(page, 'Taxes/2025.txt', 'tax 2025 return')

  await addSite(page)
  await signIn(page)

  await go(page, 'Files')
  await uploaded(page, 'uploaded.txt', 'uploaded to fkn')

  // Crawled external files stay indexed separately under v2/crawl/ rather than inside v2/log/.
  await expect.poll(async () => (await fake(page, 'filePaths')).filter(path => path.startsWith('v2/crawl/'))).toHaveLength(1)
  expect((await fake(page, 'filePaths')).some(path => path.startsWith('v2/log/'))).toBe(true)

  // List view shows both FKN uploads and crawled site items with inline provider badges.
  await expect(row(page, 'uploaded.txt').locator('[data-provider-tag="fkn"]')).toBeVisible()
  await expect(row(page, 'external.txt').locator('[data-provider-tag="memory"]')).toBeVisible()
  await expect(row(page, 'Taxes').locator('[data-provider-tag="memory"]')).toBeVisible()

  // Switch to Grid view and verify provider badges appear on the icon tiles.
  await page.getByRole('button', { name: 'Grid view', exact: true }).click()
  await expect(gridCard(page, 'uploaded.txt').locator('[data-provider-tag="fkn"]')).toBeVisible()
  await expect(gridCard(page, 'external.txt').locator('[data-provider-tag="memory"]')).toBeVisible()
  await expect(gridCard(page, 'Taxes').locator('[data-provider-tag="memory"]')).toBeVisible()

  // Filter strip narrows files by provider without mixing providers.
  const bar = page.getByRole('navigation', { name: 'Providers' })
  await bar.getByRole('link', { name: /FKN Storage/ }).click()
  await expect(gridCard(page, 'uploaded.txt')).toBeVisible()
  await expect(gridCard(page, 'external.txt')).toHaveCount(0)
  await bar.getByRole('link', { name: /Memory/ }).click()
  await expect(gridCard(page, 'external.txt')).toBeVisible()
  await expect(gridCard(page, 'Taxes')).toBeVisible()
  await expect(gridCard(page, 'uploaded.txt')).toHaveCount(0)
  await bar.getByRole('link', { name: 'All', exact: true }).click()
  await expect(gridCard(page, 'uploaded.txt')).toBeVisible()

  // Crawled folders navigate by path and crawled files preview in the Viewer.
  await gridCard(page, 'Taxes').dblclick()
  await expect(page).toHaveURL(/\/files\?path=Taxes$/)
  await gridCard(page, '2025.txt').dblclick()
  const crawledViewer = page.getByRole('dialog', { name: '2025.txt' })
  await expect(crawledViewer.locator('pre')).toHaveText('tax 2025 return')
  await page.keyboard.press('Escape')
  await expect(crawledViewer).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Files', exact: true }).click()
  await expect(page).toHaveURL(/\/files$/)

  // A step from a crawled file to an uploaded one stays in the same viewer, which keeps its Info open.
  await gridCard(page, 'external.txt').dblclick()
  await page.getByRole('dialog', { name: 'external.txt' }).getByRole('button', { name: 'Info', exact: true }).click()
  await page.keyboard.press('ArrowRight')
  const uploadedViewer = page.getByRole('dialog', { name: 'uploaded.txt' })
  await expect(uploadedViewer.locator('pre')).toHaveText('uploaded to fkn')
  await expect(uploadedViewer.getByRole('button', { name: 'Info', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(uploadedViewer).toHaveCount(0)

  // Uploaded file: last-provider guard -> replicate to Memory -> uncheck FKN deletes remote FKN object and keeps omit across reloads.
  const submenu = await openProvidersMenu(page, gridCard(page, 'uploaded.txt'), 'uploaded.txt')
  const fknCheck = submenu.getByRole('menuitemcheckbox', { name: /FKN Storage/ })
  const memoryCheck = submenu.getByRole('menuitemcheckbox', { name: /Memory/ })
  await expect(fknCheck).toHaveAttribute('aria-checked', 'true')
  await expect(fknCheck).toBeDisabled()
  await expect(memoryCheck).toHaveAttribute('aria-checked', 'false')
  await expect(memoryCheck).toBeEnabled()

  await memoryCheck.click()
  await expect(memoryCheck).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 })
  await expect(fknCheck).toBeEnabled()
  await expect(gridCard(page, 'uploaded.txt').locator('[data-provider-tag="fkn"]')).toBeVisible()
  await expect(gridCard(page, 'uploaded.txt').locator('[data-provider-tag="memory"]')).toBeVisible()
  expect((await serviceState(page)).files.some(path => /^FKN Drive\/objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/.test(path))).toBe(true)

  await fknCheck.click()
  await expect(fknCheck).toHaveAttribute('aria-checked', 'false', { timeout: 15_000 })
  await expect(memoryCheck).toBeDisabled()
  await closeMenus(page)

  await expect.poll(() => fake(page, 'objectUrls')).toEqual([])
  await expect(gridCard(page, 'uploaded.txt').locator('[data-provider-tag="memory"]')).toBeVisible()
  await expect(gridCard(page, 'uploaded.txt').locator('[data-provider-tag="fkn"]')).toHaveCount(0)

  await stored(page)
  await page.reload({ timeout: 15_000 })
  await expect(gridCard(page, 'uploaded.txt')).toBeVisible({ timeout: 15_000 })
  await expect(gridCard(page, 'uploaded.txt').locator('[data-provider-tag="memory"]')).toBeVisible()
  await expect(gridCard(page, 'uploaded.txt').locator('[data-provider-tag="fkn"]')).toHaveCount(0)
  expect(await fake(page, 'objectUrls')).toEqual([])

  // Crawled file: replicate to FKN adopts seamlessly -> uncheck Memory deletes remote external file while FKN copy remains readable.
  const externalSubmenu = await openProvidersMenu(page, gridCard(page, 'external.txt'), 'external.txt')
  const extFknCheck = externalSubmenu.getByRole('menuitemcheckbox', { name: /FKN Storage/ })
  const extMemoryCheck = externalSubmenu.getByRole('menuitemcheckbox', { name: /Memory/ })
  await expect(extMemoryCheck).toHaveAttribute('aria-checked', 'true')
  await expect(extMemoryCheck).toBeDisabled()
  await expect(extFknCheck).toHaveAttribute('aria-checked', 'false')

  await extFknCheck.click()
  await expect(extFknCheck).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 })
  await expect(extMemoryCheck).toBeEnabled()
  await closeMenus(page)

  await expect(gridCard(page, 'external.txt')).toHaveCount(1)
  await expect(gridCard(page, 'external.txt').locator('[data-provider-tag="fkn"]')).toBeVisible()
  await expect(gridCard(page, 'external.txt').locator('[data-provider-tag="memory"]')).toBeVisible()
  await expect.poll(() => fake(page, 'objectUrls')).toHaveLength(1)

  const afterAdopt = await openProvidersMenu(page, gridCard(page, 'external.txt'), 'external.txt')
  await afterAdopt.getByRole('menuitemcheckbox', { name: /Memory/ }).click()
  await expect(afterAdopt.getByRole('menuitemcheckbox', { name: /Memory/ })).toHaveAttribute('aria-checked', 'false', { timeout: 15_000 })
  await expect(afterAdopt.getByRole('menuitemcheckbox', { name: /FKN Storage/ })).toBeDisabled()
  await closeMenus(page)

  await expect.poll(async () => (await serviceState(page)).files.includes('external.txt')).toBe(false)
  await gridCard(page, 'external.txt').dblclick()
  const migratedViewer = page.getByRole('dialog', { name: 'external.txt' })
  await expect(migratedViewer.locator('pre')).toHaveText('external text')
  await page.keyboard.press('Escape')
})

test('keeps showing updating state when the Providers menu is closed and reopened during a replica update', async ({ page }) => {
  await shell(page)
  await addSite(page)
  await signIn(page)
  await go(page, 'Files')
  await uploaded(page, 'uploaded.txt', 'uploaded to fkn')

  await control(page, 'hold')
  try {
    const submenu = await openProvidersMenu(page, row(page, 'uploaded.txt'), 'uploaded.txt')
    const memoryCheck = submenu.getByRole('menuitemcheckbox', { name: /Memory/ })
    await memoryCheck.click()
    await expect(submenu.getByRole('status')).toContainText('Updating replicas...')
    await expect(memoryCheck).toHaveAttribute('aria-disabled', 'true')

    await closeMenus(page)
    const updatingBar = page.getByRole('status', { name: 'Updating files' })
    await expect(updatingBar).toBeVisible()
    await expect(updatingBar).toContainText('uploaded.txt')
    await expect(updatingBar).toContainText('memory')
    await expect(row(page, 'uploaded.txt').locator('[data-updating="true"]')).toBeVisible()

    const reopened = await openProvidersMenu(page, row(page, 'uploaded.txt'), 'uploaded.txt')
    const reopenedMemory = reopened.getByRole('menuitemcheckbox', { name: /Memory/ })
    await expect(reopened.getByRole('status')).toContainText('Updating replicas...')
    await expect(reopenedMemory).toHaveAttribute('aria-disabled', 'true')
    await closeMenus(page)
    await page.getByRole('button', { name: 'Clear selection' }).click()
    await page.getByRole('button', { name: 'Grid view', exact: true }).click()
    await expect(updatingBar).toBeVisible()
    await expect(gridCard(page, 'uploaded.txt').locator('[data-updating="true"]')).toBeVisible()

    const gridReopened = await openProvidersMenu(page, gridCard(page, 'uploaded.txt'), 'uploaded.txt')
    const gridMemory = gridReopened.getByRole('menuitemcheckbox', { name: /Memory/ })
    await expect(gridReopened.getByRole('status')).toContainText('Updating replicas...')

    await control(page, 'release')
    await expect(gridMemory).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 })
    await expect(gridReopened.getByRole('status')).toHaveCount(0)
    await expect(gridMemory).not.toHaveAttribute('aria-disabled', 'true')
    await expect(updatingBar).toHaveCount(0)
    await expect(gridCard(page, 'uploaded.txt').locator('[data-updating="true"]')).toHaveCount(0)
  } finally {
    await control(page, 'release')
  }
})
