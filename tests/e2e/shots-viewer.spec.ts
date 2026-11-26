// Screenshots of the viewer, sharing and the share page for a design review, in both themes and at desktop and phone
// width. Runs only on request.
import type { Page } from '@playwright/test'

import { boot, diskFile, expect, fake, row, rowMenu, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'

const OUT = process.env.DRIVE_SHOTS ?? ''

test.skip(OUT === '', 'set DRIVE_SHOTS to a directory to take screenshots')

const shoot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled', timeout: 10_000 })

const NOTES = [
  '# Trip planning',
  '',
  'Flights',
  '\tOut: Friday 08:40',
  '\tBack: Monday 19:15',
  '',
  'Packing',
  '\t- passport',
  '\t- chargers',
  '\t- rain jacket',
].join('\n')

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[1280, 800], [390, 800]] as const) {
    test(`viewer and sharing in ${theme} at ${width}`, async ({ page, context }) => {
      test.setTimeout(120_000)
      const tag = `${theme}-${width}`
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      await shell(page)
      await upload(page, [
        diskFile('harbour.png', png(960, 600, [46, 104, 150])),
        diskFile('trip notes.txt', NOTES),
        diskFile('tax return 2025.pdf', Buffer.alloc(180_000, 7)),
      ])
      for (const name of ['harbour.png', 'trip notes.txt', 'tax return 2025.pdf']) await expect(uploadRow(page, name)).toContainText('Done')
      await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()

      await row(page, 'harbour.png').dblclick()
      const image = page.getByRole('dialog', { name: 'harbour.png' }).getByRole('img', { name: 'harbour.png' })
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(960)
      await shoot(page, `viewer-image-${tag}`)

      await page.getByRole('dialog', { name: 'harbour.png' }).getByRole('button', { name: 'Next' }).click()
      await expect(page.getByRole('dialog', { name: 'tax return 2025.pdf' })).toContainText('No preview for this file.')
      await shoot(page, `viewer-none-${tag}`)
      await page.getByRole('dialog', { name: 'tax return 2025.pdf' }).getByRole('button', { name: 'Next' }).click()
      await expect(page.getByRole('dialog', { name: 'trip notes.txt' }).locator('pre')).toContainText('Trip planning')
      await shoot(page, `viewer-text-${tag}`)
      await page.keyboard.press('Escape')

      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
      await rowMenu(page, 'harbour.png', 'Share')
      const share = page.getByRole('dialog', { name: 'Share' })
      await expect(share.getByRole('button', { name: 'Create link' })).toBeVisible()
      await shoot(page, `share-dialog-new-${tag}`)
      await share.getByRole('button', { name: 'Create link' }).click()
      await expect(share.getByRole('textbox', { name: 'Link' })).toBeVisible()
      await share.getByRole('button', { name: 'Copy' }).click()
      await shoot(page, `share-dialog-shared-${tag}`)
      const link = await page.evaluate(() => navigator.clipboard.readText())
      await page.keyboard.press('Escape')

      const menu = page.getByRole('button', { name: 'Menu' })
      if (await menu.isVisible()) await menu.click()
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Shared', exact: true }).last().click()
      await expect(row(page, 'harbour.png')).toBeVisible()
      await shoot(page, `shared-${tag}`)

      await fake(page, 'signOut')
      const other = await context.newPage()
      await other.setViewportSize({ width, height })
      await other.emulateMedia({ colorScheme: theme })
      await boot(other, link)
      await expect.poll(() => other.getByRole('img', { name: 'harbour.png' }).evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(960)
      await shoot(other, `share-page-${tag}`)
      await other.goto(`/s/${crypto.randomUUID()}#${'A'.repeat(43)}`, { timeout: 15_000 })
      await expect(other.getByText('This file is no longer available.')).toBeVisible()
      await shoot(other, `share-page-gone-${tag}`)
    })
  }
}
