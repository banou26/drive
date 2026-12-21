// Screenshots of the Storage screen, its menu, the Add dialog, a storage inside another service and the privacy section
// for a design review, in both themes and at desktop and phone width. Runs only on request.
import type { Page } from '@playwright/test'

import { expect, shell, test, within } from '../e2e/fixture'
import { addSite, control, signIn, SITE } from '../e2e/site-helpers'
import { createBucket, field, fillS3, go, seaweed, runTag, save, storageRow, uploaded } from './rig'

const OUT = process.env.DRIVE_SHOTS ?? ''

test.skip(OUT === '', 'set DRIVE_SHOTS to a directory to take screenshots')

test.beforeAll(createBucket)

const shoot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled', timeout: 10_000 })

/** Lets the first `count` copies through to the bucket and holds every later one, so a mirror stays part way. */
const holdCopiesAfter = async (page: Page, count: number) => {
  let seen = 0
  await page.route(`${seaweed().endpoint}/**`, route => {
    const copy = route.request().method() === 'PUT' && route.request().url().includes('/objects/')
    if (copy && ++seen > count) return
    return route.continue()
  })
}

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[1280, 800], [390, 800]] as const) {
    test(`storage screens in ${theme} at ${width}`, async ({ page }) => {
      test.setTimeout(120_000)
      const tag = `${theme}-${width}`
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      await shell(page)
      for (const name of ['report.pdf', 'notes.txt', 'budget.xlsx', 'photo.jpg', 'contract.docx']) await uploaded(page, name, `${name} body`)
      await holdCopiesAfter(page, 2)

      await go(page, 'Storage')
      await fillS3(page, { name: 'Office NAS', prefix: `shots-${runTag()}` })
      await save(page)
      await storageRow(page, 'Office NAS').getByRole('button', { name: 'More' }).click()
      await page.getByRole('menu').getByRole('menuitem', { name: 'Keep a copy here' }).click()
      await within(page.evaluate(() => (globalThis as unknown as { __driveApp: { state: () => { session: { storage: { add: (config: object) => Promise<string> } } } } })
        .__driveApp.state().session.storage.add({ kind: 'local', name: 'Laptop folder', encrypted: true, mirror: false })), 'add a folder')
      await expect(storageRow(page, 'Office NAS')).toContainText('2 of 5 files', { timeout: 20_000 })
      await expect(storageRow(page, 'Laptop folder')).toContainText('No folder chosen on this device')
      await shoot(page, `storage-${tag}`)

      await storageRow(page, 'Office NAS').getByRole('button', { name: 'More' }).click()
      await expect(page.getByRole('menu')).toBeVisible()
      await shoot(page, `row-menu-${tag}`)
      await page.keyboard.press('Escape')

      await fillS3(page, { name: 'Archive', prefix: 'archive', secret: 'not-the-secret' })
      await page.getByRole('dialog').getByRole('button', { name: 'Test' }).click()
      await expect(page.getByRole('dialog').getByRole('status')).toHaveText('The credentials were refused.', { timeout: 15_000 })
      await shoot(page, `add-failed-${tag}`)
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

      await page.getByRole('button', { name: 'Add storage' }).click()
      await field(page, 'Name').fill('Shared drive')
      await field(page, 'Encrypt files').uncheck()
      await expect(page.getByRole('dialog')).toContainText('will be readable on this storage.')
      await shoot(page, `add-readable-${tag}`)
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

      await go(page, 'Privacy')
      const heading = page.getByRole('heading', { name: 'Storage you add' })
      await heading.evaluate(element => element.scrollIntoView({ block: 'start' }))
      await shoot(page, `privacy-storage-${tag}`)
    })

    test(`site storage screens in ${theme} at ${width}`, async ({ page }) => {
      const tag = `${theme}-${width}`
      await control(page, 'reset')
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      await shell(page)
      await go(page, 'Storage')
      await page.getByRole('button', { name: 'Add storage' }).click()
      await field(page, 'Kind').selectOption({ label: 'Memory Files' })
      await field(page, 'Name').fill('Family files')
      await field(page, 'Encrypt files').uncheck()
      await expect(page.getByRole('dialog')).toContainText('will be readable on this storage.')
      await shoot(page, `site-add-${tag}`)
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

      await addSite(page)
      await expect(storageRow(page, SITE)).toContainText('Not signed in on this device')
      await shoot(page, `site-signed-out-${tag}`)
      await signIn(page)
      await storageRow(page, SITE).getByRole('button', { name: 'More' }).click()
      await page.getByRole('menu').getByRole('menuitem', { name: 'Make default' }).click()
      await expect(storageRow(page, SITE)).toContainText('Up to date')
      await shoot(page, `site-ready-${tag}`)
    })
  }
}
