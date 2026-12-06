// In Auto-hide the folded FKN bar keeps a handle over the top centre of the page and takes the clicks there; @fkn/lib
// says how far down it reaches in --fkn-cover-height on <html>. No control of a bar at the top may sit under it, and
// with the variable unset every bar keeps its own height.
import type { Page } from '@playwright/test'

import { expect, fake, row, rowMenu, shell, test } from './fixture'
import { createLink, crumb, folderWith, signedOut } from './link-helpers'

const PHONE = { width: 390, height: 844, cover: 24, handle: 56 }
const DESKTOP = { width: 1440, height: 900, cover: 16, handle: 44 }

const setCover = (page: Page, px: number | null) =>
  page.evaluate(value => document.documentElement.style.setProperty('--fkn-cover-height', value), px === null ? '' : `${px}px`)

/** The visible controls, of the open dialog when there is one, that reach into the handle at the top centre. */
const underHandle = (page: Page, { width, cover, handle }: typeof PHONE) =>
  page.evaluate(([left, right, bottom]) => [...(document.querySelector('dialog[open]') ?? document).querySelectorAll('button, a[href], input')]
    .filter(element => element.getClientRects().length > 0)
    .filter(element => {
      const box = element.getBoundingClientRect()
      return box.right > left && box.left < right && box.top < bottom && box.bottom > 0
    })
    .map(element => element.getAttribute('aria-label') || element.textContent?.trim()), [(width - handle) / 2, (width + handle) / 2, cover] as const)

const topBarHeight = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => element.getBoundingClientRect().height)

for (const size of [PHONE, DESKTOP]) {
  test(`at ${size.width} px the top bar and the viewer keep their controls out of the handle`, async ({ page }) => {
    await page.setViewportSize(size)
    await shell(page)
    await fake(page, 'seed', 3)
    await shell(page)
    expect(await topBarHeight(page, 'header')).toBe(56)

    await setCover(page, size.cover)
    expect(await topBarHeight(page, 'header')).toBe(56 + size.cover)
    expect(await underHandle(page, size)).toEqual([])

    await row(page, 'file-00001.txt').dblclick()
    const viewer = page.getByRole('dialog', { name: 'file-00001.txt' })
    await expect(viewer).toBeVisible()
    expect(await underHandle(page, size)).toEqual([])

    await setCover(page, null)
    expect(await topBarHeight(page, 'dialog[open] header')).toBe(56)
  })

  test(`at ${size.width} px a link page keeps its links out of the handle`, async ({ page, context }) => {
    await shell(page)
    await folderWith(page, 'Trip', [['notes.txt', 'packing list']])
    await crumb(page, 'Files').click()
    await rowMenu(page, 'Trip', 'Share')
    const link = await createLink(page, context, 'folder')
    const other = await signedOut(page, context)
    await other.setViewportSize(size)
    await other.goto(link)
    await expect(other.getByRole('heading', { name: 'Trip' })).toBeVisible({ timeout: 15_000 })
    expect(await topBarHeight(other, 'header')).toBe(56)

    await setCover(other, size.cover)
    expect(await topBarHeight(other, 'header')).toBe(56 + size.cover)
    expect(await underHandle(other, size)).toEqual([])
  })
}
