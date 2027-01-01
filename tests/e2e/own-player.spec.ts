// A video plays in the person's own player: the page that FKN runs from the player's package, here its real files on an
// origin of their own, in the frame and under the policy that Drive gives it. Without it Drive falls back to a native
// `<video>` element streamed over `/__media/`.
import type { Locator, Page } from '@playwright/test'

import { diskFile, expect, row, rowMenu, shell, test, upload, uploadRow } from './fixture'
import { albumFromSelection, crumb, folderWith, linkDialog, listed, signedOut } from './link-helpers'
import { tile } from './photo-helpers'
import { allowPlayer, CLIP, dropThumbs, HOST, hostedWorkers, hoverSeekBar, LONGER, MP4, playing, previewPainted, seekFrames } from './video-helpers'

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

const added = async (page: Page, files: Record<string, Buffer>) => {
  await upload(page, Object.entries(files).map(([name, content]) => diskFile(name, content)))
  for (const name of Object.keys(files)) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
}

const at = (video: Locator) => video.evaluate((element: HTMLVideoElement) => element.currentTime)

/** Waits until the film of `seconds` plays in `video`. */
const playingFor = async (video: Locator, seconds: number) => {
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.duration).catch(() => null), { timeout: 20_000 }).toBeCloseTo(seconds, 1)
  await playing(video)
}

/** Makes the link from the open Share dialog and closes it. */
const linkOf = async (page: Page) => {
  const dialog = linkDialog(page)
  await dialog.getByRole('button', { name: 'Create link' }).click()
  const link = await dialog.getByRole('textbox', { name: 'Link' }).inputValue({ timeout: 20_000 })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  return link
}

test('a video plays in the person\'s own player, which stays from one file to the next', async ({ page, context }) => {
  await allowPlayer(context)
  const workers = hostedWorkers(page)
  await shell(page)
  await added(page, { 'a.mkv': CLIP, 'b.png': PIXEL, 'c.mkv': LONGER })
  for (const name of ['a.mkv', 'c.mkv']) await expect.poll(() => seekFrames(page, name), { timeout: 20_000 }).toBeGreaterThan(0)
  await dropThumbs(page, 'c.mkv')

  await row(page, 'a.mkv').dblclick()
  const frame = page.frameLocator('dialog iframe')
  const video = frame.locator('video')
  await playingFor(video, 2)
  await expect(page.locator('video')).toHaveCount(0)
  await frame.locator('body').evaluate(body => {
    body.dataset.first = 'a.mkv'
  })
  await hoverSeekBar(page, frame.locator('body'))
  await expect.poll(() => previewPainted(frame.locator('body')), { timeout: 10_000 }).toBe(true)

  const next = page.getByRole('button', { name: 'Next', exact: true })
  await next.click()
  await expect(page.getByRole('dialog', { name: 'b.png' }).getByRole('img', { name: 'b.png' })).toBeVisible()
  await expect(page.locator('dialog iframe')).toBeHidden()
  await expect.poll(() => video.evaluateAll(elements => elements.every(element => (element as HTMLVideoElement).readyState === 0))).toBe(true)

  const before = workers.count()
  await next.click()
  await expect(page.getByRole('dialog', { name: 'c.mkv' })).toBeVisible()
  await playingFor(video, 3)
  await expect(page.locator('dialog iframe')).toHaveCount(1)
  expect(await frame.locator('body').evaluate(body => body.dataset.first)).toBe('a.mkv')

  // No pictures are stored for this one: a second worker would be reading the whole film to make them.
  await hoverSeekBar(page, frame.locator('body'))
  await expect(frame.locator('.progress-bar .cursor-time')).toBeVisible()
  expect(workers.count() - before).toBe(1)

  // The arrows seek while the player has the focus, and Escape goes through it.
  await video.click()
  await video.evaluate((element: HTMLVideoElement) => {
    element.pause()
    element.currentTime = 2
  })
  await expect.poll(() => at(video)).toBeCloseTo(2, 1)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => at(video)).toBeLessThan(1)
  await expect(page.getByRole('dialog', { name: 'c.mkv' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('dialog iframe')).toHaveCount(0)
})

test('links to a file and to a folder play in it too, signed out', async ({ page, context }) => {
  await allowPlayer(context)
  await shell(page)
  await folderWith(page, 'Trip', [['a.mkv', CLIP]])
  await rowMenu(page, 'a.mkv', 'Share')
  const fileLink = await linkOf(page)
  await crumb(page, 'Files').click()
  await rowMenu(page, 'Trip', 'Share')
  const folderLink = await linkOf(page)

  const other = await signedOut(page, context)
  await other.goto(fileLink)
  await playing(other.frameLocator('iframe').locator('video'))
  await other.goto('about:blank')
  await other.goto(folderLink)
  await listed(other).filter({ hasText: 'a.mkv' }).click()
  await playing(other.frameLocator('dialog iframe').locator('video'))
})

test('a video in a shared album plays in the viewer\'s player, signed in and signed out', async ({ page, context }) => {
  await allowPlayer(context)
  await shell(page, '/photos')
  await added(page, { 'a.mkv': CLIP })
  await tile(page, 'a.mkv').getByRole('checkbox').click()
  await albumFromSelection(page, 'Films')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const link = await linkOf(page)

  const visit = async (visitor: Page) => {
    await visitor.goto(link)
    await tile(visitor, 'a.mkv').click()
    await playingFor(visitor.frameLocator('dialog iframe').locator('video'), 2)
    await visitor.close()
  }
  await visit(await context.newPage())
  await visit(await signedOut(page, context))
})

test('Escape closes the viewer after a click on a player that is still opening', async ({ page, context }) => {
  await allowPlayer(context, false)
  await shell(page)
  await added(page, { 'a.mkv': CLIP })
  await row(page, 'a.mkv').dblclick()
  const frame = page.locator('dialog iframe')
  await expect.poll(() => page.frames().some(each => each.url() === `${HOST}/`)).toBe(true)
  // Hit the picture away from the spinner, even while the frame is inert.
  await frame.click({ force: true, position: { x: 80, y: 80 } })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a player that never answers falls back to native video over /__media/, and retries after thirty seconds', async ({ page, context }) => {
  await allowPlayer(context, false)
  await shell(page)
  await added(page, { 'a.mp4': MP4, 'b.mp4': MP4 })
  const frames = page.locator('dialog iframe')
  await row(page, 'a.mp4').dblclick()
  await expect(frames).toHaveCount(1)
  const video = page.getByRole('dialog', { name: 'a.mp4' }).locator('[data-player] video')
  await playingFor(video, 2)
  expect(await video.getAttribute('src')).toMatch(/^\/__media\//)
  await expect(frames).toHaveCount(0)

  await page.keyboard.press('Escape')
  await row(page, 'b.mp4').dblclick()
  const second = page.getByRole('dialog', { name: 'b.mp4' }).locator('[data-player] video')
  await expect(second).toHaveCount(1, { timeout: 5_000 })
  expect(await second.getAttribute('src')).toMatch(/^\/__media\//)
  await expect(frames).toHaveCount(0)

  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const now = Date.now
    Date.now = () => now() + 30_000
  })
  await row(page, 'a.mp4').dblclick()
  await expect(frames).toHaveCount(1)
})

test('coming back online clears the player fallback pause right away', async ({ page }) => {
  await shell(page)
  await added(page, { 'a.mp4': MP4, 'b.mp4': MP4 })
  const frames = page.locator('dialog iframe')
  await row(page, 'a.mp4').dblclick()
  const video = page.getByRole('dialog', { name: 'a.mp4' }).locator('[data-player] video')
  await playingFor(video, 2)
  expect(await video.getAttribute('src')).toMatch(/^\/__media\//)
  await expect(frames).toHaveCount(0)

  await page.keyboard.press('Escape')
  await row(page, 'b.mp4').dblclick()
  await expect(page.getByRole('dialog', { name: 'b.mp4' }).locator('[data-player] video')).toHaveCount(1, { timeout: 5_000 })
  await expect(frames).toHaveCount(0)

  await page.keyboard.press('Escape')
  await page.evaluate(host => {
    Object.assign(globalThis, { __driveWidget: `${host}/` })
    window.dispatchEvent(new Event('online'))
  }, HOST)
  await row(page, 'a.mp4').dblclick()
  await expect(frames).toHaveCount(1)
})

test('online startup prepares the hosted player widget, while /background and offline boot skip it', async ({ page, context }) => {
  await allowPlayer(context)
  await shell(page)
  await expect.poll(() => page.evaluate(() => (globalThis as { __drivePreparedWidgets?: unknown[] }).__drivePreparedWidgets ?? [])).toEqual([
    { uri: 'npm:@banou/media-player', widget: 'player', protocol: 'fkn-video-player@1' },
  ])

  const bg = await context.newPage()
  await bg.goto('/background')
  await bg.waitForLoadState('load')
  await expect(bg).toHaveURL(/\/background$/)
  expect(await bg.evaluate(() => (globalThis as { __drivePreparedWidgets?: unknown[] }).__drivePreparedWidgets ?? [])).toEqual([])
  await bg.close()

  const offline = await context.newPage()
  await offline.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => false })
  })
  await shell(offline)
  expect(await offline.evaluate(() => (globalThis as { __drivePreparedWidgets?: unknown[] }).__drivePreparedWidgets ?? [])).toEqual([])
  await offline.close()
})

for (const code of ['denied', 'unavailable', 'invalid'] as const) {
  test(`prepareWidget ${code} rejection is ignored quietly during boot`, async ({ page, context }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await allowPlayer(context)
    await page.addInitScript(value => {
      Object.assign(globalThis, { __drivePrepareWidgetError: value })
    }, code)
    await shell(page)
    await expect.poll(() => page.evaluate(() => (globalThis as { __drivePreparedWidgets?: unknown[] }).__drivePreparedWidgets ?? [])).toEqual([
      { uri: 'npm:@banou/media-player', widget: 'player', protocol: 'fkn-video-player@1' },
    ])
    expect(errors).toEqual([])
  })
}
