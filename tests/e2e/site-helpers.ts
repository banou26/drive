// What the site storage journeys share: the fake service's controls, adding and signing in to the storage, and reading
// a file back whole through the app.
import type { Locator, Page } from '@playwright/test'

import { field, go, storageRow } from '../e2e-storage/rig'
import { expect, within } from './fixture'

export const SITE = 'Memory'

export type ServiceState = {
  files: string[]
  writes: number
  writing: number
  uploads: number
  reads: Array<{ path: string, start: number, end: number, served: number }>
  refused: number | null
  listing: number
  listRefused: number | null
}

/** Calls one of the fake service's controls under /__site/control/. */
export const control = async (page: Page, name: 'sign-out' | 'forget' | 'hold' | 'release' | 'refuse-commits' | 'hold-list' | 'release-list' | 'refuse-list' | 'allow-list') => {
  const response = await page.request.post(`/__site/control/${name}`, { timeout: 10_000 })
  expect(response.ok()).toBe(true)
}

export const serviceState = async (page: Page): Promise<ServiceState> =>
  (await page.request.get('/__site/control/state', { timeout: 10_000 })).json()

/** Adds the storage in the Add dialog, which saves it without a test. */
export const addSite = async (page: Page, name = SITE, change: (dialog: Locator) => Promise<void> = async () => {}) => {
  await go(page, 'Storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add storage' })
  await field(page, 'Kind').selectOption({ label: 'Memory Files' })
  await field(page, 'Name').fill(name)
  await expect(field(page, 'Folder')).toHaveValue('FKN Drive')
  await expect(dialog.getByRole('button', { name: 'Test' })).toHaveCount(0)
  await change(dialog)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(storageRow(page, name)).toBeVisible()
}

/** Presses the row's sign-in button, then the service's own button in the window it opens, which closes it. */
export const signIn = async (page: Page, label = 'Sign in', name = SITE) => {
  const row = storageRow(page, name)
  const popup = page.waitForEvent('popup', { timeout: 10_000 })
  await row.getByRole('button', { name: label, exact: true }).click()
  const opened = await popup
  await expect(row.getByRole('button', { name: 'Signing in' })).toBeDisabled()
  const closed = opened.waitForEvent('close', { timeout: 10_000 })
  await opened.getByRole('button', { name: 'Sign in' }).click()
  await closed
  await expect(row.getByRole('button', { name: /^Sign/ })).toHaveCount(0)
  await expect(row).not.toContainText('Not signed in on this device')
}

/** Adds the storage, signs in and makes it the default. */
export const connected = async (page: Page) => {
  await addSite(page)
  await signIn(page)
  await storageRow(page, SITE).getByRole('button', { name: 'More' }).click()
  await page.getByRole('menu', { name: SITE }).getByRole('menuitem', { name: 'Make default', exact: true }).click()
  await expect(storageRow(page, SITE)).toContainText('Memory Files · Default · Encrypted')
}

/** The SHA-256 of the file named `name`, read whole through the app. */
export const digest = (page: Page, name: string) =>
  within(page.evaluate(async fileName => {
    type Session = {
      library: { view: () => { nodes: Map<string, { id: string, name: string }> } }
      open: (id: string) => Promise<{ size: number, read: (start: number, end: number) => ReadableStream<Uint8Array> }>
    }
    const session = (globalThis as unknown as { __driveApp: { state: () => { session: Session } } }).__driveApp.state().session
    const node = [...session.library.view().nodes.values()].find(each => each.name === fileName)
    if (!node) throw new Error(`No file named ${fileName}`)
    const source = await session.open(node.id)
    const bytes = await new Response(source.read(0, source.size)).arrayBuffer()
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('')
  }, name), `digest of ${name}`, 60_000)

/** Every button in `scope` lies inside the viewport, no text in it is cut, and the page does not scroll sideways. */
export const fits = async (page: Page, scope: Locator) => {
  const viewport = page.viewportSize() ?? { width: 0, height: 0 }
  const buttons = await scope.getByRole('button').all()
  expect(buttons.length).toBeGreaterThan(0)
  for (const button of buttons) {
    const box = await button.boundingBox({ timeout: 5_000 })
    expect(box).not.toBe(null)
    const { x, y, width, height } = box ?? { x: -1, y: -1, width: 0, height: 0 }
    expect([x >= 0, y >= 0, x + width <= viewport.width, y + height <= viewport.height]).toEqual([true, true, true, true])
  }
  const cut = await scope.evaluate(root => [...root.querySelectorAll('button, label, strong, span, p')]
    .filter(element => element.scrollWidth > element.clientWidth + 1)
    .map(element => element.textContent))
  expect(cut).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true)
}
