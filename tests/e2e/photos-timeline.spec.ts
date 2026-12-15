// The timeline is the Photos home: it has to stay fast at thousands of photos, show them by the day they were taken
// through the media route, and come back the same after a reload.
import { expect, shell, test, within } from './fixture'
import { daysFrom, dayHeader, drawn, photos, seeded, stored, thumbnails, tile } from './photo-helpers'

test('5,000 photos over three years: few tiles drawn, thumbnails through the media route, the end and the scrubber', async ({ page }) => {
  test.setTimeout(180_000)
  const days = daysFrom('2025-12-31', 1_095)
  await seeded(page, 5_000, { days })
  await expect(dayHeader(page, 'Dec 31, 2025')).toBeVisible()
  await expect(dayHeader(page, 'Dec 30, 2025')).toBeVisible()
  await expect(tile(page, 'photo-00001.png')).toBeVisible()
  expect(await page.getByRole('gridcell').count()).toBeLessThan(250)
  await expect.poll(async () => (await thumbnails(page)).filter(image => image.width > 0).length, { timeout: 20_000 }).toBeGreaterThan(5)
  const sources = (await thumbnails(page)).map(image => image.src)
  expect(sources.length).toBeGreaterThan(5)
  for (const src of sources) expect(src).toMatch(/^\/__media\//)

  await within(photos(page).evaluate(element => {
    element.scrollTop = element.scrollHeight
  }), 'scroll to the end')
  await expect(dayHeader(page, 'Jan 2, 2023')).toBeVisible()
  await expect(tile(page, 'photo-05000.png')).toBeVisible()
  expect(await page.getByRole('gridcell').count()).toBeLessThan(250)

  const slider = page.getByRole('slider', { name: 'Timeline' })
  const label = slider.getByText('2024', { exact: true })
  const [box, mark] = await Promise.all([slider.boundingBox(), label.boundingBox()])
  await slider.hover({ position: { x: 20, y: (mark?.y ?? 0) - (box?.y ?? 0) + 3 } })
  await expect(page.getByRole('status').filter({ hasText: /^Dec 2024$/ })).toBeVisible()
  await slider.click({ position: { x: 20, y: (mark?.y ?? 0) - (box?.y ?? 0) + 3 } })
  await expect(dayHeader(page, ', 2024').first()).toBeVisible()
  await expect(slider).toHaveAttribute('aria-valuetext', /2024$/)
  expect(await page.getByRole('gridcell').count()).toBeLessThan(250)
})

test('search in Photos finds by part of a name, a year, a month name and a camera', async ({ page }) => {
  await seeded(page, 30, { days: ['2025-11-20', '2024-03-05', '2023-07-14'] })
  const search = page.getByRole('searchbox', { name: 'Search' })
  for (const [query, count, first] of [
    ['photo-0001', 10, 'photo-00010.png'],
    ['2024', 10, 'photo-00011.png'],
    ['july', 10, 'photo-00021.png'],
    ['pixel', 10, 'photo-00001.png'],
    ['pixel 2023', 3, 'photo-00022.png'],
  ] as const) {
    await search.fill(query)
    await expect(page).toHaveURL(new RegExp(`/photos\\?q=${encodeURIComponent(query).replace('%20', '(%20|\\+)')}$`))
    await expect(tile(page, first)).toBeVisible()
    await expect(page.getByRole('gridcell')).toHaveCount(count)
  }
  await search.fill('nothing like this')
  await expect(photos(page)).toContainText('Nothing found')
})

test('the photos site lands on Photos with its own rail and install identity, and Drive keeps its own', async ({ page }) => {
  await shell(page, '/?site=photos')
  await expect(page).toHaveURL(/\/photos$/)
  const rail = page.getByRole('navigation', { name: 'Sections' }).getByRole('link')
  const labels = await rail.allTextContents()
  expect(labels.slice(0, 2)).toEqual(['Photos', 'Albums'])
  expect(labels).toContain('Files')
  expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/photos.webmanifest')
  expect(await page.locator('link[rel="icon"]').getAttribute('href')).toBe('/photos.svg')
  const manifest = await within(page.evaluate(() => fetch('/photos.webmanifest').then(response => response.json())), 'manifest')
  expect(manifest).toMatchObject({ name: 'Photos', short_name: 'Photos', icons: [{ src: 'icons/photos-192.png' }, { src: 'icons/photos-512.png' }, { src: 'photos.svg' }] })
  await expect(page.getByRole('grid', { name: 'Photos' })).toContainText('No photos yet')
})

test('a plain load is Drive', async ({ page }) => {
  await shell(page, '/')
  await expect(page).toHaveURL(/\/files$/)
  expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/drive.webmanifest')
  expect(await page.locator('link[rel="icon"]').getAttribute('href')).toBe('/drive.svg')
  const labels = await page.getByRole('navigation', { name: 'Sections' }).getByRole('link').allTextContents()
  expect(labels.slice(0, 5)).toEqual(['Files', 'Recent', 'Starred', 'Photos', 'Albums'])
})

test('the keyboard moves through the grid, picks with Space, opens with Enter and clears with Escape', async ({ page }) => {
  await seeded(page, 12, { days: ['2025-06-02', '2025-06-01'] })
  const grid = photos(page)
  await grid.focus()
  const active = () => grid.getAttribute('aria-activedescendant')
  await page.keyboard.press('ArrowRight')
  await expect.poll(active).toBe('tile-seed-photo-1')
  await page.keyboard.press('ArrowRight')
  await expect.poll(active).toBe('tile-seed-photo-2')
  await page.keyboard.press('ArrowLeft')
  await expect.poll(active).toBe('tile-seed-photo-1')
  await page.keyboard.press('ArrowDown')
  const below = await active()
  expect(below).not.toBe('tile-seed-photo-1')
  const top = await page.locator(`#${below}`).boundingBox()
  const first = await tile(page, 'photo-00001.png').boundingBox()
  expect(top?.y).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0) - 1)
  await page.keyboard.press('ArrowUp')
  await expect.poll(active).toBe('tile-seed-photo-1')

  await page.keyboard.press(' ')
  await expect(page.getByRole('toolbar', { name: 'Selection' })).toContainText('1 selected')
  await expect(tile(page, 'photo-00001.png')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ControlOrMeta+a')
  await expect(page.getByRole('toolbar', { name: 'Selection' })).toContainText('12 selected')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('toolbar', { name: 'Selection' })).toHaveCount(0)

  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'photo-00002.png' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a reload shows the same timeline and albums', async ({ page }) => {
  await seeded(page, 20, { days: ['2025-05-04', '2025-05-03'] })
  await tile(page, 'photo-00003.png').getByRole('checkbox').click()
  await tile(page, 'photo-00004.png').click()
  await page.getByRole('button', { name: 'Add to album' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add to album' })
  await dialog.getByRole('textbox', { name: 'New album' }).fill('Weekend')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toHaveCount(0)
  await stored(page)
  const before = await drawn(page)

  await page.reload({ timeout: 15_000 })
  await expect(tile(page, 'photo-00001.png')).toBeVisible({ timeout: 15_000 })
  expect(await drawn(page)).toEqual(before)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Albums' }).click()
  await expect(page.getByRole('list', { name: 'Albums' })).toContainText('Weekend')
  await expect(page.getByRole('list', { name: 'Albums' })).toContainText('2 items')
})

test('at phone width the scrubber keeps its mark inside the track and clear of the first year label', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await seeded(page, 300, { days: [...daysFrom('2025-12-31', 30), ...daysFrom('2023-06-30', 30)] })
  const slider = page.getByRole('slider', { name: 'Timeline' })
  await expect(slider.getByText('2025', { exact: true })).toBeVisible()
  const boxes = await within(slider.evaluate(element => {
    const spans = [...element.querySelectorAll('span')]
    const mark = spans.find(span => span.textContent === '')?.getBoundingClientRect()
    const year = spans.find(span => span.textContent !== '')?.getBoundingClientRect()
    const box = element.getBoundingClientRect()
    if (!mark || !year) return null
    return {
      intersects: mark.top < year.bottom && year.top < mark.bottom && mark.left < year.right && year.left < mark.right,
      above: mark.top - box.top,
    }
  }), 'scrubber boxes')
  expect(boxes).toEqual({ intersects: false, above: expect.any(Number) })
  expect(boxes?.above).toBeGreaterThanOrEqual(8)
})
