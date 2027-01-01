// PDF, Office, and Markdown files open lazily through Hitch's read-only viewers under the built policy, and share links use the same preview.
import type { FrameLocator, Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { diskFile, expect, row, rowMenu, shell, test, upload, uploadRow } from './fixture'
import { copyLink, createLink, crumb, folderWith, linkDialog, listed, signedOut } from './link-helpers'
import { png } from './make-media'

const GUIDE_PDF = readFileSync(new URL('./media/guide.pdf', import.meta.url))
const CLUB_XLSX = readFileSync(new URL('./media/club.xlsx', import.meta.url))
const RIVER_DOCX = readFileSync(new URL('./media/river.docx', import.meta.url))
const CLUB_PPTX = readFileSync(new URL('./media/club.pptx', import.meta.url))
const OLD_XLS = readFileSync(new URL('./media/old.xls', import.meta.url))
const MARKDOWN = '# Trip Plan\n\n- Pack boots\n- Bring map\n\n```js\nconsole.log(42)\n```\n\n[Drive](https://drive.fkn.app)\n\n<script>window.__mdRan = true</script>\n'

const viewer = (page: Page, name: string) => page.getByRole('dialog', { name })

const uploaded = async (page: Page, files: Array<[string, string | Buffer]>) => {
  await upload(page, files.map(([name, content]) => diskFile(name, content)))
  for (const [name] of files) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
  await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()
}

const viewerFrame = (dialog: ReturnType<Page['getByRole']>): FrameLocator => dialog.frameLocator('iframe')

test('/viewers/* allows same-origin framing while / keeps DENY', async ({ page }) => {
  const home = await page.request.get('/')
  expect(home.headers()['x-frame-options']).toBe('DENY')
  expect(home.headers()['content-security-policy']).toContain("frame-ancestors 'none'")

  const frame = await page.request.get('/viewers/frame.html')
  expect(frame.status()).toBe(200)
  expect(frame.headers()['x-frame-options']).toBe('SAMEORIGIN')
  expect(frame.headers()['content-security-policy']).toContain("frame-ancestors 'self'")
})

test('opening Drive and a PNG loads nothing from /viewers/ or document chunks', async ({ page }) => {
  const requested: string[] = []
  page.on('request', request => {
    requested.push(new URL(request.url()).pathname)
  })
  await shell(page)
  await uploaded(page, [['pic.png', png(4, 3, [200, 0, 0])]])
  await row(page, 'pic.png').dblclick()
  await expect.poll(() => viewer(page, 'pic.png').getByRole('img', { name: 'pic.png' }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(4)
  expect(requested.filter(path => path.startsWith('/viewers/') || /document-preview|markdown-preview/.test(path))).toEqual([])
})

test('PDF opens in the read-only viewer and Escape inside the iframe closes Drive viewer', async ({ page }) => {
  await shell(page)
  await uploaded(page, [['guide.pdf', GUIDE_PDF], ['note.txt', 'after']])
  await row(page, 'guide.pdf').dblclick()
  const dialog = viewer(page, 'guide.pdf')
  const frame = viewerFrame(dialog)
  const pageButton = frame.getByRole('button', { name: '1 / 14', exact: true })
  await expect(pageButton).toBeVisible({ timeout: 30_000 })
  await pageButton.focus()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('Office files open in the read-only viewer', async ({ page }) => {
  test.setTimeout(120_000)
  await shell(page)
  await uploaded(page, [
    ['club.xlsx', CLUB_XLSX],
    ['river.docx', RIVER_DOCX],
    ['club.pptx', CLUB_PPTX],
    ['old.xls', OLD_XLS],
  ])

  await row(page, 'club.xlsx').dblclick()
  await expect(viewerFrame(viewer(page, 'club.xlsx')).getByRole('grid', { name: 'Boats worksheet grid' })).toBeVisible({ timeout: 30_000 })
  await viewer(page, 'club.xlsx').getByRole('button', { name: 'Close' }).click()

  await row(page, 'river.docx').dblclick()
  const docx = viewerFrame(viewer(page, 'river.docx'))
  await expect(docx.locator('.paper canvas').first()).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await docx.locator('[data-ooxml-selection-run]').allTextContents()).join('')).toContain('River club')
  await viewer(page, 'river.docx').getByRole('button', { name: 'Close' }).click()

  await row(page, 'club.pptx').dblclick()
  const pptx = viewerFrame(viewer(page, 'club.pptx'))
  await expect(pptx.locator('.paper canvas').first()).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await pptx.locator('[data-ooxml-selection-run]').allTextContents()).join('')).toContain('River club')
  await viewer(page, 'club.pptx').getByRole('button', { name: 'Close' }).click()

  await row(page, 'old.xls').dblclick()
  await expect(viewerFrame(viewer(page, 'old.xls')).getByRole('grid').first()).toBeVisible({ timeout: 30_000 })
  await viewer(page, 'old.xls').getByRole('button', { name: 'Close' }).click()
})

test('bytes decide document previews: extensionless PDF opens and spoofed files get no preview', async ({ page }) => {
  const requested: string[] = []
  page.on('request', request => {
    requested.push(new URL(request.url()).pathname)
  })
  await shell(page)
  await uploaded(page, [
    ['fake.pdf', '<!doctype html><script>window.__pdfRan = true</script>'],
    ['fake.docx', '<!doctype html><script>window.__docxRan = true</script>'],
    ['scan.bin', GUIDE_PDF],
  ])

  await row(page, 'fake.pdf').dblclick()
  await expect(viewer(page, 'fake.pdf')).toContainText('No preview for this file.')
  await viewer(page, 'fake.pdf').getByRole('button', { name: 'Close' }).click()

  await row(page, 'fake.docx').dblclick()
  await expect(viewer(page, 'fake.docx')).toContainText('No preview for this file.')
  await viewer(page, 'fake.docx').getByRole('button', { name: 'Close' }).click()
  expect(requested.filter(path => path.startsWith('/viewers/'))).toEqual([])
  expect(await page.evaluate(() => '__pdfRan' in window || '__docxRan' in window)).toBe(false)

  await row(page, 'scan.bin').dblclick()
  await expect(viewerFrame(viewer(page, 'scan.bin')).getByRole('button', { name: '1 / 14', exact: true })).toBeVisible({ timeout: 30_000 })
  await viewer(page, 'scan.bin').getByRole('button', { name: 'Close' }).click()
})

test('Markdown renders safely with Hitch and keeps Arrow and Escape navigation', async ({ page }) => {
  await shell(page)
  await uploaded(page, [['notes.md', MARKDOWN], ['z-next.txt', 'second']])
  await row(page, 'notes.md').dblclick()
  const dialog = viewer(page, 'notes.md')
  const md = dialog.locator('[data-markdown-viewer]')
  await expect(md.getByRole('heading', { name: 'Trip Plan', level: 1 })).toBeVisible()
  await expect(md.getByRole('listitem').filter({ hasText: 'Pack boots' })).toBeVisible()
  await expect(md.locator('pre code')).toContainText('console.log(42)')
  await expect(md.getByRole('link', { name: 'Drive' })).toHaveAttribute('href', 'https://drive.fkn.app')
  expect(await page.evaluate(() => '__mdRan' in window)).toBe(false)

  await page.keyboard.press('ArrowRight')
  await expect(viewer(page, 'z-next.txt')).toContainText('second')
  await page.keyboard.press('ArrowLeft')
  await expect(md.getByRole('heading', { name: 'Trip Plan', level: 1 })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('single-file and folder share links preview PDF and Markdown signed out', async ({ page, context }) => {
  test.setTimeout(120_000)
  await shell(page)
  await folderWith(page, 'Docs', [['guide.pdf', GUIDE_PDF], ['notes.md', MARKDOWN]])
  await rowMenu(page, 'guide.pdf', 'Share')
  const share = linkDialog(page)
  await share.getByRole('button', { name: 'Create link' }).click()
  const fileLink = await copyLink(share)
  await share.getByRole('button', { name: 'Close' }).click()

  await crumb(page, 'Files').click()
  await rowMenu(page, 'Docs', 'Share')
  const folderLink = await createLink(page, 'folder')

  const other = await signedOut(page, context)
  await other.goto(fileLink, { timeout: 15_000 })
  await expect(other.frameLocator('iframe').getByRole('button', { name: '1 / 14', exact: true })).toBeVisible({ timeout: 30_000 })

  await other.goto(folderLink, { timeout: 15_000 })
  await listed(other).filter({ hasText: 'guide.pdf' }).click()
  await expect(other.getByRole('dialog', { name: 'guide.pdf' }).frameLocator('iframe').getByRole('button', { name: '1 / 14', exact: true })).toBeVisible({ timeout: 30_000 })
  await other.getByRole('dialog', { name: 'guide.pdf' }).getByRole('button', { name: 'Next' }).click()
  await expect(other.getByRole('dialog', { name: 'notes.md' }).getByRole('heading', { name: 'Trip Plan', level: 1 })).toBeVisible()
  await other.close()
})
