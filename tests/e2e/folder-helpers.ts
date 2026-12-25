import type { Page } from '@playwright/test'

import { go, storageRow } from '../e2e-storage/rig'
import { expect } from './fixture'

export const folderRow = (page: Page) => storageRow(page, 'My files')

/** Adds the folder in Storage, up to the question about what is in it. */
export const addFolder = async (page: Page) => {
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Kind').selectOption({ label: 'Folder on this device' })
  await dialog.getByLabel('Name', { exact: true }).fill('My files')
  await dialog.getByRole('button', { name: 'Choose folder' }).click()
  await expect(dialog.getByLabel('Sync both ways')).toHaveCount(0)
  await dialog.getByLabel('Encrypt files').uncheck()
  await dialog.getByLabel('Sync both ways').check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  return page.getByRole('dialog', { name: 'Sync both ways' })
}
