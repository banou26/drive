// The viewer shows a file by what its bytes are, never by its name or declared type, and never runs what it shows:
// markup is text, and a document named like an image gets no preview at all.
import type { Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { diskFile, expect, fake, row, shell, test, upload, uploadRow, within } from './fixture'
import { png, wav, zip } from './make-media'

const viewer = (page: Page, name: string) => page.getByRole('dialog', { name })

const uploaded = async (page: Page, files: Array<[string, string | Buffer]>) => {
  await upload(page, files.map(([name, content]) => diskFile(name, content)))
  for (const [name] of files) await expect(uploadRow(page, name)).toContainText('Done')
  await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()
}

const loaded = (page: Page, name: string) =>
  expect.poll(() => viewer(page, name).getByRole('img', { name }).evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 10_000 })

test('images open in order, the arrows step through them, and Escape and Back close the viewer', async ({ page }) => {
  await shell(page)
  await uploaded(page, [['a.png', png(4, 3, [200, 0, 0])], ['b.png', png(5, 3, [0, 200, 0])], ['c.png', png(6, 3, [0, 0, 200])]])

  await row(page, 'b.png').dblclick()
  await loaded(page, 'b.png').toBeGreaterThan(0)
  await expect(page).toHaveURL(/[?&]item=/)
  await expect(viewer(page, 'b.png')).toContainText('2 of 3')

  await page.keyboard.press('ArrowRight')
  await expect(viewer(page, 'c.png')).toContainText('3 of 3')
  await loaded(page, 'c.png').toBe(6)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer(page, 'a.png')).toContainText('1 of 3')
  await loaded(page, 'a.png').toBe(4)

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).not.toHaveURL(/item=/)

  await row(page, 'a.png').dblclick()
  await expect(viewer(page, 'a.png')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).not.toHaveURL(/item=/)
})

test('reloading a search result keeps the viewer on the matching files', async ({ page }) => {
  await shell(page)
  await uploaded(page, [['a-trip.txt', 'first'], ['b.txt', 'unrelated'], ['c-trip.txt', 'last']])
  await page.getByRole('searchbox', { name: 'Search' }).fill('trip')
  await expect(page).toHaveURL(/\?q=trip$/)
  await row(page, 'a-trip.txt').dblclick()
  await expect(viewer(page, 'a-trip.txt')).toContainText('1 of 2')
  await page.reload()
  await expect(viewer(page, 'a-trip.txt')).toContainText('1 of 2')
  await page.keyboard.press('ArrowRight')
  await expect(viewer(page, 'c-trip.txt')).toContainText('2 of 2')
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/\?q=trip$/)
  await expect(row(page, 'b.txt')).toHaveCount(0)
})

test('the keys still work after the button that was pressed went grey at the last file', async ({ page }) => {
  await shell(page)
  await uploaded(page, [['a.png', png(4, 3, [200, 0, 0])], ['b.png', png(5, 3, [0, 200, 0])]])
  await row(page, 'a.png').dblclick()
  await loaded(page, 'a.png').toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  await loaded(page, 'b.png').toBeGreaterThan(0)
  await page.keyboard.press('ArrowLeft')
  await loaded(page, 'a.png').toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()

  // Making a link takes its button away in the same way, in a dialog that has the keys to itself.
  await viewer(page, 'b.png').getByRole('button', { name: 'Share' }).click()
  const share = page.getByRole('dialog', { name: 'Share' })
  await share.getByRole('button', { name: 'Create link' }).click()
  await expect(share.getByRole('textbox', { name: 'Link' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(share).toHaveCount(0)
  await expect(viewer(page, 'b.png')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a card of FKN over the viewer can be pressed, and the list behind it cannot be reached', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('a.txt', 'one'), diskFile('b.txt', 'two')])
  await expect(uploadRow(page, 'b.txt')).toContainText('Done')
  await row(page, 'a.txt').click()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'a.txt' })
  await expect(dialog).toBeVisible()

  await page.evaluate(() => {
    const card = Object.assign(document.createElement('button'), { textContent: 'Allow', onclick: () => card.remove() })
    card.style.cssText = 'position: fixed; right: 0; bottom: 0; z-index: 2147483647'
    document.documentElement.append(card)
  })
  await page.getByRole('button', { name: 'Allow' }).click()
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0)

  await dialog.getByText('one').click()
  for (let press = 0; press < 12; press++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('#drive-root'))).toBe(false)
  }
  await dialog.getByText('one').click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('grid')).toBeFocused()
})

test('markup is shown as text, a document named like an image gets no preview, and nothing of it runs', async ({ page }) => {
  const media: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/__media/')) media.push(request.url())
  })
  await shell(page)
  const html = '<!doctype html><title>page</title><script>window.__ran = 1</script><p>hello</p>'
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__ran = 2</script><circle r="4"/></svg>'
  await uploaded(page, [['page.html', html], ['logo.svg', svg], ['photo.png', '<html><body><script>window.__ran = 3</script></body></html>']])

  const ran = () => Promise.all(page.frames().map(frame => frame.evaluate(() => (window as unknown as { __ran?: number }).__ran)))
  const embedded = (name: string) => viewer(page, name).locator('iframe, object, embed')

  for (const [name, text] of [['page.html', html], ['logo.svg', svg]] as const) {
    await row(page, name).dblclick()
    await expect(viewer(page, name).locator('pre')).toHaveText(text)
    expect(await embedded(name).count()).toBe(0)
    await page.keyboard.press('Escape')
  }

  await row(page, 'photo.png').dblclick()
  await expect(viewer(page, 'photo.png')).toContainText('No preview for this file.')
  expect(await viewer(page, 'photo.png').locator('pre, img').count()).toBe(0)
  expect(await embedded('photo.png').count()).toBe(0)

  expect(await ran()).toEqual(page.frames().map(() => undefined))
  expect(media).toEqual([])
})

test('a WAV plays as audio and seeks', async ({ page }) => {
  await shell(page)
  await uploaded(page, [['tone.wav', wav(1)]])
  await row(page, 'tone.wav').dblclick()
  const audio = viewer(page, 'tone.wav').locator('audio')
  await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.duration), { timeout: 10_000 }).toBeCloseTo(1, 1)
  const seeked = await within(audio.evaluate((element: HTMLAudioElement) => new Promise<number>(resolve => {
    element.addEventListener('seeked', () => resolve(element.currentTime), { once: true })
    element.currentTime = 0.5
  })), 'the seek', 10_000)
  expect(seeked).toBeCloseTo(0.5, 1)
})

test('a small text file shows its content, and one over 2 MiB gets no preview', async ({ page }) => {
  await shell(page)
  const text = Array.from({ length: 40 }, (_, index) => `line ${index}\tvalue ${'x'.repeat(10)}`).join('\n')
  await uploaded(page, [['notes.txt', text]])
  await fake(page, 'seedSynthetic', 'big.txt', 3 * 1_048_576, Buffer.from('plain text\n'.repeat(400)).toString('hex'))
  await shell(page)

  await row(page, 'notes.txt').dblclick()
  await expect(viewer(page, 'notes.txt').locator('pre')).toHaveText(text)
  await page.keyboard.press('Escape')

  await row(page, 'big.txt').dblclick()
  await expect(viewer(page, 'big.txt')).toContainText('No preview for this file.')
  expect(await viewer(page, 'big.txt').locator('pre').count()).toBe(0)
})

test('an unknown type gets no preview, and its Download saves the exact bytes', async ({ page }) => {
  await shell(page)
  const bytes = zip('inside.bin', Buffer.from(Array.from({ length: 3_000 }, (_, index) => (index * 13) % 256)))
  await uploaded(page, [['bundle.zip', bytes]])
  await row(page, 'bundle.zip').dblclick()
  const body = viewer(page, 'bundle.zip')
  await expect(body).toContainText('No preview for this file.')
  const saved = page.waitForEvent('download', { timeout: 15_000 })
  await body.getByRole('button', { name: 'Download', exact: true }).last().click()
  const file = await saved
  expect(file.suggestedFilename()).toBe('bundle.zip')
  expect(readFileSync(await file.path())).toEqual(bytes)
})
