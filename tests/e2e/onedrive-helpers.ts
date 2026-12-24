// Adding OneDrive storage in the dialog, and signing in to it through the window that its row opens.
import type { Locator, Page } from '@playwright/test'

import { field, go, storageRow } from '../e2e-storage/rig'
import { expect } from './fixture'

/** Adds OneDrive storage named `name` in the Add dialog, which saves it without a test. */
export const addOnedrive = async (page: Page, name: string, change: (dialog: Locator) => Promise<void> = async () => {}) => {
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  await field(page, 'Kind').selectOption({ label: 'OneDrive' })
  await field(page, 'Name').fill(name)
  await expect(field(page, 'Folder')).toHaveValue('FKN Drive')
  await change(dialog)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(storageRow(page, name)).toBeVisible()
}

/**
 * Presses the row's sign-in button, and in the window it opens clicks Sign in on Microsoft's sign-in page; the window
 * closes once OneDrive's page shows the signed-in container.
 */
export const signInOnedrive = async (page: Page, name: string, label = 'Sign in') => {
  const row = storageRow(page, name)
  const popup = page.waitForEvent('popup', { timeout: 10_000 })
  await row.getByRole('button', { name: label, exact: true }).click()
  const opened = await popup
  const closed = opened.waitForEvent('close', { timeout: 15_000 })
  // A new window can count as loaded before it has an address.
  await opened.waitForURL(/^https:/, { waitUntil: 'domcontentloaded' })
  const button = opened.getByRole('button', { name: 'Sign in' })
  if (new URL(opened.url()).host === 'login.live.com' && await button.isVisible().catch(() => false)) await button.click()
  await closed
  await expect(row.getByRole('button', { name: /^Sign/ })).toHaveCount(0, { timeout: 15_000 })
  await expect(row).not.toContainText('Not signed in on this device')
}
