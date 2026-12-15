// On a phone the selection bar keeps the toolbar's height, so the list never moves under a double click, and puts its
// actions behind one "Actions" menu where every label shows in full.
import type { Page } from '@playwright/test'

import { expect, fake, grid, newFolder, row, shell, test, within } from './fixture'
import { photos, seeded, tile } from './photo-helpers'

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })

const topOf = async (page: Page, list: ReturnType<typeof grid>) => (await list.boundingBox())?.y ?? -1

/** The visible buttons of the bar that do not show whole inside it. */
const cutInBar = (page: Page) =>
  within(bar(page).evaluate(element => {
    const box = element.getBoundingClientRect()
    return [...element.querySelectorAll('button')].filter(button => button.getClientRects().length > 0).filter(button => {
      const at = button.getBoundingClientRect()
      return at.left < box.left || at.right > box.right || at.top < box.top || at.bottom > box.bottom || button.scrollWidth > button.clientWidth
    }).map(button => button.textContent || button.getAttribute('aria-label'))
  }), 'cut labels')

/** Opens "Actions" and answers its items, each checked to show in full inside the window. */
const actions = async (page: Page) => {
  await bar(page).getByRole('button', { name: 'Actions' }).click()
  const menu = page.getByRole('menu', { name: 'Actions' })
  await expect(menu).toBeVisible()
  return within(menu.evaluate(element => [...element.querySelectorAll('[role="menuitem"]')].map(item => {
    const at = item.getBoundingClientRect()
    const whole = at.left >= 0 && at.right <= innerWidth && item.scrollWidth <= item.clientWidth
    return whole ? item.textContent : `cut: ${item.textContent}`
  })), 'menu items')
}

test.use({ viewport: { width: 390, height: 800 } })

test('Files at phone width: the list stays put, Actions lists every label in full, Move to trash works, a double click opens a folder', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', 3)
  await shell(page)
  await newFolder(page, 'Docs')
  const top = await topOf(page, grid(page))
  await grid(page).getByText('file-00001.txt', { exact: true }).click()
  await grid(page).getByText('file-00002.txt', { exact: true }).click({ modifiers: ['ControlOrMeta'] })
  await expect(bar(page)).toContainText('2 selected')
  expect(await topOf(page, grid(page))).toBe(top)
  expect(await cutInBar(page)).toEqual([])
  expect(await actions(page)).toEqual(['Download', 'Move', 'Star', 'Move to trash'])
  await page.getByRole('menuitem', { name: 'Move to trash' }).click()
  await expect(row(page, 'file-00001.txt')).toHaveCount(0)
  await expect(row(page, 'file-00002.txt')).toHaveCount(0)
  await expect(bar(page)).toHaveCount(0)

  await row(page, 'Docs').getByText('Docs', { exact: true }).dblclick()
  await expect(page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Docs' })).toBeVisible()
})

test('Photos at phone width: the grid stays put, Actions lists every label in full, and Move to trash works', async ({ page }) => {
  await seeded(page, 6, { days: ['2025-06-03'] })
  const top = await topOf(page, photos(page))
  await tile(page, 'photo-00001.png').getByRole('checkbox').click()
  await tile(page, 'photo-00002.png').click()
  await expect(bar(page)).toContainText('2 selected')
  expect(await topOf(page, photos(page))).toBe(top)
  expect(await cutInBar(page)).toEqual([])
  expect(await actions(page)).toEqual(['Add to album', 'Favorite', 'Download', 'Move to trash'])
  await page.getByRole('menuitem', { name: 'Move to trash' }).click()
  await expect(tile(page, 'photo-00001.png')).toHaveCount(0)
  await expect(tile(page, 'photo-00002.png')).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, 'photo-00001.png')).toBeVisible()
  await expect(tile(page, 'photo-00002.png')).toBeVisible()
})
