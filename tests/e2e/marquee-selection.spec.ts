import type { Page } from '@playwright/test'

import { expect, fake, grid, newFolder, row, shell, test } from './fixture'

const boxOf = async (locator: ReturnType<typeof row>) => {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  if (!box) throw new Error('Missing bounding box')
  return box
}

const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })
/** Turns the wheel by `rows` of that height, a few at a time: Firefox goes a page at most with each turn. */
const turnWheel = async (page: Page, rows: number, height: number) => {
  for (let turned = 0; turned < Math.abs(rows); turned += 5) await page.mouse.wheel(0, Math.sign(rows) * 5 * height)
}
const gridCard = (page: Page, name: string) => grid(page).getByRole('gridcell', { name, exact: true })

test('list view drag selection selects, shrinks live, keeps selection on mouseup, and chains into keyboard navigation', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', 6)
  await shell(page)

  const b2 = await boxOf(row(page, 'file-00002.txt'))
  const b3 = await boxOf(row(page, 'file-00003.txt'))
  const b4 = await boxOf(row(page, 'file-00004.txt'))
  const dragX = b2.x + b2.width * 0.45

  await page.mouse.move(dragX, b2.y + 8)
  await page.mouse.down()
  await page.mouse.move(dragX, b4.y + b4.height - 6, { steps: 8 })
  await expect(grid(page).locator('[data-marquee]')).toBeVisible()
  await expect(row(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00003.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00004.txt')).toHaveAttribute('aria-selected', 'true')

  await page.mouse.move(dragX, b3.y + b3.height - 6, { steps: 6 })
  await expect(row(page, 'file-00004.txt')).toHaveAttribute('aria-selected', 'false')
  await expect(row(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00003.txt')).toHaveAttribute('aria-selected', 'true')

  await page.mouse.up()
  await expect(grid(page).locator('[data-marquee]')).toHaveCount(0)
  await expect(toolbar(page)).toContainText('2 selected')
  await expect(row(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00003.txt')).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Shift+ArrowDown')
  await expect(toolbar(page)).toContainText('3 selected')
  await expect(row(page, 'file-00004.txt')).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Escape')
  await expect(toolbar(page)).toHaveCount(0)
})

test('list view supports Shift+drag, Ctrl/Meta+drag, star buttons, and double-click folders', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', 4)
  await shell(page)
  await newFolder(page, 'Docs')

  await row(page, 'file-00001.txt').click()
  await expect(toolbar(page)).toContainText('1 selected')

  const b2 = await boxOf(row(page, 'file-00002.txt'))
  const b3 = await boxOf(row(page, 'file-00003.txt'))
  const b4 = await boxOf(row(page, 'file-00004.txt'))
  const dragX = b2.x + b2.width * 0.45

  await page.keyboard.down('Shift')
  await page.mouse.move(dragX, b3.y + 8)
  await page.mouse.down()
  await page.mouse.move(dragX, b4.y + b4.height - 6, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Shift')

  await expect(toolbar(page)).toContainText('3 selected')
  await expect(row(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00003.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00004.txt')).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.down('ControlOrMeta')
  await page.mouse.move(dragX, b2.y + 8)
  await page.mouse.down()
  await page.mouse.move(dragX, b3.y + b3.height - 6, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('ControlOrMeta')

  await expect(toolbar(page)).toContainText('3 selected')
  await expect(row(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00003.txt')).toHaveAttribute('aria-selected', 'false')
  await expect(row(page, 'file-00004.txt')).toHaveAttribute('aria-selected', 'true')

  await row(page, 'file-00001.txt').getByRole('button', { name: 'Star' }).click()
  await expect(row(page, 'file-00001.txt').getByRole('button', { name: 'Unstar' })).toBeVisible()

  await row(page, 'Docs').dblclick()
  await expect(page.getByRole('navigation', { name: 'Folder path' })).toContainText('Docs')
})

test('virtualized list view keeps off-screen top rows selected when scrolling mid-drag', async ({ browserName, page }) => {
  test.skip(browserName === 'webkit' && process.platform === 'linux', 'WebKit on Linux scrolls nothing while a button is held')
  await shell(page)
  await fake(page, 'seed', 60)
  await shell(page)

  const b2 = await boxOf(row(page, 'file-00002.txt'))
  const dragX = b2.x + b2.width * 0.45

  await page.mouse.move(dragX, b2.y + 8)
  await page.mouse.down()
  await page.mouse.move(dragX, b2.y + b2.height - 4, { steps: 5 })
  await expect(row(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')

  // Keep the release row clear of the edge auto-scroll zone at any row height.
  await turnWheel(page, 30, b2.height)
  await expect.poll(() => grid(page).evaluate(element => element.scrollTop)).toBeGreaterThan(800)
  await expect(row(page, 'file-00035.txt')).toBeVisible()
  const b35 = await boxOf(row(page, 'file-00035.txt'))
  await page.mouse.move(dragX, b35.y + b35.height - 8, { steps: 4 })
  await page.mouse.up()

  await expect(toolbar(page)).toContainText('34 selected')
  await expect(row(page, 'file-00035.txt')).toHaveAttribute('aria-selected', 'true')

  await grid(page).evaluate(element => {
    element.scrollTop = 0
  })
  await expect.poll(() => grid(page).evaluate(element => element.scrollTop)).toBe(0)
  await expect(row(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'false')
  await expect(row(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
})

test('grid view 2D rectangular drag selects across rows and columns, supports Shift+drag, and background click clears', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', 8)
  await shell(page)
  await page.getByRole('button', { name: 'Grid view', exact: true }).click()

  const cards = await grid(page).locator('[data-item-id]').all()
  expect(cards.length).toBeGreaterThanOrEqual(8)
  const c1 = await boxOf(gridCard(page, 'file-00001.txt'))
  const c2 = await boxOf(gridCard(page, 'file-00002.txt'))
  const secondRowBox = await grid(page).evaluate(() => {
    const cardEls = [...document.querySelectorAll<HTMLElement>('[data-item-id]')]
    const first = cardEls[0]?.getBoundingClientRect()
    const second = cardEls[1]?.getBoundingClientRect()
    if (!first || !second) return null
    const below = cardEls.find(el => {
      const b = el.getBoundingClientRect()
      return b.top > first.bottom && Math.abs(b.left - second.left) < 4
    })
    if (!below) return null
    const box = below.getBoundingClientRect()
    return {
      name: below.getAttribute('aria-label'),
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
    }
  })
  expect(secondRowBox).not.toBeNull()
  if (!secondRowBox || !secondRowBox.name) throw new Error('Expected second grid row')

  await page.mouse.move(c2.x + c2.width * 0.5, c2.y + 6)
  await page.mouse.down()
  await page.mouse.move(secondRowBox.left + secondRowBox.width * 0.5, secondRowBox.top + 30, { steps: 8 })
  await expect(grid(page).locator('[data-marquee]')).toBeVisible()
  await expect(gridCard(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(gridCard(page, secondRowBox.name)).toHaveAttribute('aria-selected', 'true')
  await expect(gridCard(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'false')

  await page.mouse.move(c2.x + c2.width * 0.5, c2.y + 40, { steps: 6 })
  await expect(gridCard(page, secondRowBox.name)).toHaveAttribute('aria-selected', 'false')
  await expect(gridCard(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
  await page.mouse.up()

  await expect(toolbar(page)).toContainText('1 selected')

  await page.keyboard.down('Shift')
  await page.mouse.move(c1.x + c1.width * 0.4, c1.y + 8)
  await page.mouse.down()
  await page.mouse.move(c1.x + c1.width * 0.6, c1.y + 40, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Shift')

  await expect(toolbar(page)).toContainText('2 selected')
  await expect(gridCard(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(gridCard(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')

  const wrapBox = await boxOf(grid(page))
  await page.mouse.click(wrapBox.x + wrapBox.width * 0.5, wrapBox.y + wrapBox.height - 20)
  await expect(toolbar(page)).toHaveCount(0)
})

test('upward drag keeps scroll position, sets active to topmost hit, and Escape cancels mid-drag', async ({ browserName, page }) => {
  test.skip(browserName === 'webkit' && process.platform === 'linux', 'WebKit on Linux scrolls nothing while a button is held')
  await shell(page)
  await fake(page, 'seed', 60)
  await shell(page)

  const rowHeight = (await boxOf(row(page, 'file-00001.txt'))).height
  await grid(page).evaluate((element, height) => {
    element.scrollTop = 29 * height
  }, rowHeight)
  await expect.poll(() => grid(page).evaluate(element => element.scrollTop)).toBeGreaterThanOrEqual(800)
  await expect(row(page, 'file-00035.txt')).toBeVisible()

  const b35 = await boxOf(row(page, 'file-00035.txt'))
  const dragX = b35.x + b35.width * 0.45

  await page.mouse.move(dragX, b35.y + 20)
  await page.mouse.down()
  await page.mouse.move(dragX, b35.y - 8, { steps: 4 })
  await expect(grid(page).locator('[data-marquee]')).toBeVisible()

  await turnWheel(page, -15, rowHeight)
  await expect.poll(() => grid(page).evaluate(element => element.scrollTop)).toBeLessThanOrEqual(15 * rowHeight)
  await expect(row(page, 'file-00020.txt')).toBeVisible()
  await expect(row(page, 'file-00035.txt')).toHaveCount(0)

  const b20 = await boxOf(row(page, 'file-00020.txt'))
  await page.mouse.move(dragX, b20.y + 8, { steps: 4 })
  const scrollBeforeRelease = await grid(page).evaluate(element => element.scrollTop)
  const topRowId = await row(page, 'file-00020.txt').getAttribute('id')
  expect(topRowId).not.toBeNull()

  await page.mouse.up()
  await expect(grid(page).locator('[data-marquee]')).toHaveCount(0)
  const scrollAfterRelease = await grid(page).evaluate(element => element.scrollTop)
  expect(Math.abs(scrollAfterRelease - scrollBeforeRelease)).toBeLessThanOrEqual(1)

  await expect(toolbar(page)).toContainText('16 selected')
  if (topRowId) await expect(grid(page)).toHaveAttribute('aria-activedescendant', topRowId)
  await expect(row(page, 'file-00020.txt')).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Shift+ArrowDown')
  await expect(toolbar(page)).toContainText('15 selected')
  await expect(row(page, 'file-00020.txt')).toHaveAttribute('aria-selected', 'false')
  await expect(row(page, 'file-00021.txt')).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Home')
  await expect(toolbar(page)).toContainText('1 selected')
  await expect(row(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => grid(page).evaluate(element => element.scrollTop)).toBe(0)

  const b3 = await boxOf(row(page, 'file-00003.txt'))
  const b4 = await boxOf(row(page, 'file-00004.txt'))
  await page.mouse.move(dragX, b3.y + 8)
  await page.mouse.down()
  await page.mouse.move(dragX, b4.y + b4.height - 6, { steps: 6 })
  await expect(grid(page).locator('[data-marquee]')).toBeVisible()
  await expect(toolbar(page)).toContainText('2 selected')

  await page.keyboard.press('Escape')
  await expect(grid(page).locator('[data-marquee]')).toHaveCount(0)
  await expect(toolbar(page)).toContainText('1 selected')
  await expect(row(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00003.txt')).toHaveAttribute('aria-selected', 'false')

  await page.mouse.up()
  await expect(toolbar(page)).toContainText('1 selected')
  await expect(row(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'true')

  await row(page, 'file-00002.txt').click()
  await expect(row(page, 'file-00002.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row(page, 'file-00001.txt')).toHaveAttribute('aria-selected', 'false')
})

const alphaOf = (color: string) => {
  const slash = color.match(/\/\s*([\d.]+)\s*\)/)
  if (slash) return Number(slash[1])
  const rgba = color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/)
  if (rgba) return Number(rgba[1])
  if (color.startsWith('rgb(')) return 1
  return Number.NaN
}

test('drag selection overlay stays translucent over rows in light and dark themes', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', 4)
  await shell(page)

  const b2 = await boxOf(row(page, 'file-00002.txt'))
  const b4 = await boxOf(row(page, 'file-00004.txt'))
  const dragX = b2.x + b2.width * 0.45
  const overlay = grid(page).locator('[data-marquee]')

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await page.mouse.move(dragX, b2.y + 8)
    await page.mouse.down()
    await page.mouse.move(dragX, b4.y + b4.height - 6, { steps: 8 })
    await expect(overlay).toBeVisible()

    const styles = await overlay.evaluate(el => {
      const s = getComputedStyle(el)
      return {
        backgroundColor: s.backgroundColor,
        opacity: s.opacity,
        pointerEvents: s.pointerEvents,
      }
    })
    const alpha = alphaOf(styles.backgroundColor)
    expect(alpha).toBeGreaterThan(0)
    expect(alpha).toBeLessThanOrEqual(0.3)
    expect(Number(styles.opacity)).toBe(1)
    expect(styles.pointerEvents).toBe('none')

    await page.mouse.up()
    await expect(overlay).toHaveCount(0)
    await page.keyboard.press('Escape')
  }
})
