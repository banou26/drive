// Files that lie on added storage and that Drive only lists: what is done to them happens there, and those that get a
// star, a link or a folder of Drive become files of Drive.
import type { Page } from '@playwright/test'

import { go } from '../e2e-storage/rig'
import { barAction, expect, fake, grid, newFolder, rename, row, rowMenu, shell, test } from './fixture'
import { addSite, digest, serviceState, SITE, signIn } from './site-helpers'

const seed = async (page: Page, files: Record<string, string>) => {
  for (const [path, body] of Object.entries(files)) {
    expect((await page.request.post('/__site/control/seed', { data: { path, body }, timeout: 10_000 })).ok()).toBe(true)
  }
}

const onService = async (page: Page) => (await serviceState(page)).files

const notice = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text })

const listed = async (page: Page, files: Record<string, string>) => {
  await shell(page)
  await seed(page, files)
  await addSite(page)
  await signIn(page)
  await go(page, 'Files')
}

test('a file is renamed, copied, moved and deleted on its own storage', async ({ page }) => {
  await listed(page, { 'letter.txt': 'Dear Ada', 'trip/plan.txt': 'Go north', 'trip/day 1/map.txt': 'x' })
  await row(page, 'letter.txt').click({ button: 'right' })
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Open', 'Download', 'Rename', 'Share', 'Send to Social', 'Move', 'Make a copy', 'Star', 'Providers', 'Show in folder', 'Details', 'Move to trash',
  ])
  await page.keyboard.press('Escape')

  await expect(await rename(page, 'letter.txt', 'note.txt')).toHaveCount(0)
  await expect(row(page, 'note.txt')).toBeVisible()
  await rowMenu(page, 'note.txt', 'Make a copy')
  await expect(row(page, 'note (copy).txt')).toBeVisible()
  const refused = await rename(page, 'note (copy).txt', 'note.txt')
  await expect(refused.getByRole('alert')).toHaveText('"note.txt" is already there.')
  await refused.getByRole('button', { name: 'Cancel' }).click()
  expect(await onService(page)).toEqual(['note (copy).txt', 'note.txt', 'trip/day 1/map.txt', 'trip/plan.txt'])

  await rowMenu(page, 'note.txt', 'Move')
  const move = page.getByRole('dialog', { name: 'Move to' })
  await move.getByRole('button', { name: 'Expand trip' }).click()
  await move.getByRole('radio', { name: 'day 1' }).click()
  await expect(move.getByRole('button', { name: 'New folder' })).toBeDisabled()
  await move.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(notice(page, '1 item moved to day 1')).toBeVisible()
  await expect(row(page, 'note.txt')).toHaveCount(0)
  expect(await onService(page)).toContain('trip/day 1/note.txt')
  await notice(page, 'moved to day 1').getByRole('button', { name: 'Undo' }).click()
  await expect(row(page, 'note.txt')).toBeVisible()
  expect(await onService(page)).toContain('note.txt')

  await row(page, 'note.txt').getByText('note.txt').dragTo(row(page, 'trip'))
  await expect(row(page, 'note.txt')).toHaveCount(0)
  await expect.poll(() => onService(page)).toContain('trip/note.txt')

  await row(page, 'note (copy).txt').click()
  await grid(page).press('Delete')
  await expect(notice(page, `1 item moved to the trash of ${SITE}`)).toBeVisible()
  await expect(row(page, 'note (copy).txt')).toHaveCount(0)

  await expect(await rename(page, 'trip', 'journey')).toHaveCount(0)
  await expect(row(page, 'journey')).toBeVisible()
  expect(await onService(page)).toEqual(['journey/day 1/map.txt', 'journey/note.txt', 'journey/plan.txt'])
  expect(await fake(page, 'objectUrls')).toEqual([])
})

test('a file with a star or a link becomes one of Drive, and lies where it did', async ({ page }) => {
  await listed(page, { 'trip/plan.txt': 'Go north', 'trip/map.txt': 'A map' })
  await row(page, 'trip').dblclick()
  await expect(page).toHaveURL(/\/files\?path=trip$/)
  await rowMenu(page, 'plan.txt', 'Star')
  await expect(page).toHaveURL(/\/files\/[0-9a-f-]{36}$/)
  await expect(row(page, 'plan.txt').getByRole('button', { name: 'Unstar' })).toBeVisible()
  await expect(row(page, 'map.txt').getByRole('button', { name: 'Star', exact: true })).toBeVisible()
  expect([await onService(page), await fake(page, 'objectUrls')]).toEqual([['trip/map.txt', 'trip/plan.txt'], []])

  await rowMenu(page, 'map.txt', 'Share')
  const share = page.getByRole('dialog', { name: 'Share' })
  await share.getByRole('button', { name: 'Create link' }).click()
  await expect(share.getByRole('button', { name: 'Stop sharing' })).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await expect(row(page, 'map.txt').getByLabel('Shared')).toBeVisible()
  expect(await fake(page, 'objectUrls')).toHaveLength(1)
  expect(await onService(page)).toEqual(['trip/map.txt', 'trip/plan.txt'])

  await page.getByRole('link', { name: 'Starred' }).click()
  await expect(row(page, 'plan.txt')).toContainText('Files / trip')
})

test('files moved into a folder of Drive leave their storage once Drive has a copy', async ({ page }) => {
  await listed(page, { 'a.txt': 'one', 'b.txt': 'two', 'trip/c.txt': 'three' })
  await newFolder(page, 'Mine')
  const told = await page.evaluate(async () => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('three')))].map(byte => byte.toString(16).padStart(2, '0')).join(''))
  await row(page, 'a.txt').click()
  await row(page, 'trip').click({ modifiers: ['ControlOrMeta'] })
  await barAction(page, 'Move')
  const move = page.getByRole('dialog', { name: 'Move to' })
  await move.getByRole('radio', { name: 'Mine' }).click()
  await move.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(notice(page, '2 items moved to Mine')).toBeVisible()
  await expect(row(page, 'trip')).toHaveCount(0)
  await expect.poll(() => onService(page), { timeout: 30_000 }).toEqual(['b.txt'])
  expect(await fake(page, 'objectUrls')).toHaveLength(2)
  expect(await digest(page, 'c.txt')).toBe(told)
  await row(page, 'Mine').dblclick()
  await expect(row(page, 'a.txt')).toBeVisible()
  await expect(row(page, 'trip')).toBeVisible()
})

test('shows Syncing files while a first crawl runs and reveals files without clicking Sync', async ({ page }) => {
  await shell(page)
  await seed(page, { 'hello.txt': 'world' })
  await addSite(page)
  let release: () => void = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let paused = false
  await page.route('**/__site/api/children**', async route => {
    if (!paused) {
      paused = true
      await held
    }
    await route.continue()
  })
  await signIn(page)
  await go(page, 'Files')
  await expect(page.getByText('Syncing files')).toBeVisible()
  await expect(page.getByText('This folder is empty')).toHaveCount(0)
  release()
  await expect(row(page, 'hello.txt')).toBeVisible({ timeout: 20_000 })
})

test('shows a crawl error alert with a Retry button that recovers when clicked', async ({ page }) => {
  await shell(page)
  await seed(page, { 'recovered.txt': 'back' })
  await addSite(page)
  let fail = true
  let failures = 0
  await page.route('**/__site/api/children**', async route => {
    if (fail) {
      failures++
      return route.abort('internetdisconnected')
    }
    await route.continue()
  })
  await signIn(page)
  await go(page, 'Files')
  await expect.poll(() => failures, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
  const alert = page.getByRole('alert')
  await expect(alert).toBeVisible({ timeout: 20_000 })
  await expect(alert).toContainText(SITE)
  await expect(page.getByRole('button', { name: 'Sync', exact: true })).toBeVisible()
  fail = false
  await alert.getByRole('button', { name: 'Retry' }).click()
  await expect(row(page, 'recovered.txt')).toBeVisible({ timeout: 20_000 })
  await expect(alert).toHaveCount(0)
})
