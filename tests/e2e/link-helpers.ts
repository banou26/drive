import type { BrowserContext, Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { diskFile, expect, fake, newFolder, row, upload, uploadRow, within } from './fixture'

export const LINK = /^http:\/\/127\.0\.0\.1:\d+\/s\/([0-9a-f-]{36})#([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]*\.[da]$/

export const linkDialog = (page: Page) => page.getByRole('dialog', { name: 'Share' })

/** Makes the link from the open Share dialog of a folder or an album, copies it, and answers it. */
export const createLink = async (page: Page, context: BrowserContext, what: 'folder' | 'album') => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
  const dialog = linkDialog(page)
  await expect(dialog).toContainText(`Anyone with the link can open this ${what}.`)
  await dialog.getByRole('button', { name: 'Create link' }).click()
  await dialog.getByRole('button', { name: 'Copy' }).click({ timeout: 20_000 })
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible()
  const link = await within(page.evaluate(() => navigator.clipboard.readText()), 'clipboard')
  await expect(dialog.getByRole('textbox', { name: 'Link' })).toHaveValue(link)
  expect(link).toMatch(LINK)
  return link
}

/** A second page of the same context once the account is signed out, where a link is opened as anyone would. */
export const signedOut = async (page: Page, context: BrowserContext) => {
  await fake(page, 'signOut')
  return context.newPage()
}

/** The address of every object the library's links name: each manifest, each pack and each listed copy. */
export const linkObjects = (page: Page) =>
  within(page.evaluate(() => {
    type Share = { manifest: { locator: string }, pack: { locator: string } | null, exposed: [string, string][] }
    type App = { state: () => { session: { library: { view: () => { shares: Map<string, Share> } } } } }
    const view = (globalThis as unknown as { __driveApp: App }).__driveApp.state().session.library.view()
    return [...view.shares.values()].flatMap(share => [share.manifest.locator, ...share.pack ? [share.pack.locator] : [], ...share.exposed.map(pair => pair[1])])
  }), 'link objects')

/** Makes folder `name` where the list is, opens it, and uploads `files` into it. */
export const folderWith = async (page: Page, name: string, files: Array<[string, string | Buffer]>) => {
  await newFolder(page, name)
  await row(page, name).getByText(name, { exact: true }).dblclick()
  await expect(page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name })).toBeVisible()
  if (files.length === 0) return
  await upload(page, files.map(([file, content]) => diskFile(file, content)))
  for (const [file] of files) await expect(uploadRow(page, file)).toContainText('Done', { timeout: 20_000 })
}

export const crumb = (page: Page, name: string) => page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name, exact: true })

/** The names a link's list shows, in order. */
export const listed = (page: Page) => page.getByRole('table').getByRole('rowgroup').getByRole('button')

/** What `click` downloads: its name and bytes. */
export const saved = async (page: Page, click: () => Promise<void>) => {
  const download = page.waitForEvent('download', { timeout: 20_000 })
  await click()
  const file = await download
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) }
}
