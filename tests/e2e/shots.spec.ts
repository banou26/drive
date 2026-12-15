// Screenshots of every screen for a design review, in both themes and at desktop and phone width. Runs only on request.
import type { Page } from '@playwright/test'

import { diskFile, expect, fake, newFolder, row, rowMenu, shell, test, upload, uploadRow } from './fixture'

const OUT = process.env.DRIVE_SHOTS ?? ''

test.skip(OUT === '', 'set DRIVE_SHOTS to a directory to take screenshots')

const shoot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled', timeout: 10_000 })

/** Follows a rail link inside the app, through the drawer on a narrow screen, so nothing waiting to be stored is lost. */
const go = async (page: Page, label: string) => {
  const menu = page.getByRole('button', { name: 'Menu' })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).last().click()
}

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[1280, 800], [390, 800]] as const) {
    test(`screens in ${theme} at ${width}`, async ({ page }) => {
      test.setTimeout(120_000)
      const tag = `${theme}-${width}`
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      await shell(page)
      await shoot(page, `empty-${tag}`)
      for (const name of ['Documents', 'Photos 2026', 'Taxes']) await newFolder(page, name)
      const files = [
        diskFile('Quarterly report.pdf', Buffer.alloc(2_400_000, 1)),
        diskFile('budget-2026.xlsx', Buffer.alloc(48_000, 2)),
        diskFile('notes.txt', 'Meeting notes'),
        diskFile('IMG_0412.jpg', Buffer.alloc(3_100_000, 3)),
        diskFile('contract signed.docx', Buffer.alloc(210_000, 4)),
      ]
      await upload(page, files)
      for (const name of ['Quarterly report.pdf', 'IMG_0412.jpg', 'notes.txt']) {
        await expect(uploadRow(page, name)).toContainText('Done')
      }
      await rowMenu(page, 'budget-2026.xlsx', 'Star')
      await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()

      await page.getByRole('button', { name: 'Clear selection' }).click()
      await page.mouse.move(0, 0)
      await shoot(page, `files-${tag}`)
      await page.getByRole('button', { name: 'Grid view' }).click()
      await shoot(page, `cards-${tag}`)
      await page.getByRole('button', { name: 'List view' }).click()
      await row(page, 'Quarterly report.pdf').click()
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      await shoot(page, `details-${tag}`)
      if (width === 390) await page.keyboard.press('Escape')
      else await page.getByRole('button', { name: 'Close details' }).click()
      await row(page, 'Photos 2026').click()
      await row(page, 'notes.txt').click({ modifiers: ['ControlOrMeta'] })
      await shoot(page, `files-selection-${tag}`)
      await page.getByRole('button', { name: 'Clear selection' }).click()

      await row(page, 'Quarterly report.pdf').click({ button: 'right', position: { x: 120, y: 20 } })
      await expect(page.getByRole('menu')).toBeVisible()
      await shoot(page, `row-menu-${tag}`)
      await page.keyboard.press('Escape')

      await rowMenu(page, 'contract signed.docx', 'Move')
      await expect(page.getByRole('dialog', { name: 'Move to' })).toBeVisible()
      await page.getByRole('dialog', { name: 'Move to' }).getByRole('radio', { name: 'Documents' }).click()
      await shoot(page, `move-dialog-${tag}`)
      await page.keyboard.press('Escape')

      await rowMenu(page, 'notes.txt', 'Move to trash')
      await rowMenu(page, 'Taxes', 'Move to trash')
      await go(page, 'Trash')
      await expect(row(page, 'notes.txt')).toBeVisible()
      await shoot(page, `trash-${tag}`)

      await go(page, 'Storage')
      await expect(page.getByText(/ used$/)).toBeVisible()
      await shoot(page, `storage-${tag}`)

      await go(page, 'Files')
      await expect(row(page, 'IMG_0412.jpg')).toBeVisible()
      await fake(page, 'setQuotaLimit', 6_000_000)
      await upload(page, [diskFile('holiday video.mp4', Buffer.alloc(4_000_000, 5))])
      await expect(page.getByText('Storage is full.')).toBeVisible()
      await shoot(page, `uploads-paused-${tag}`)
      await fake(page, 'setQuotaLimit', 1_000_000_000)

      await go(page, 'Privacy')
      await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible()
      await shoot(page, `privacy-${tag}`)

      await page.getByRole('banner').getByRole('link', { name: 'Drive' }).click()
      await expect(page.getByRole('grid')).toBeVisible()
      await fake(page, 'signOut')
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
      await shoot(page, `signed-out-${tag}`)
    })
  }
}
