// A video plays in the media player, which is fetched only once a video is opened and runs under the built policy.
import type { Locator, Page } from '@playwright/test'

import { diskFile, expect, row, rowMenu, shell, test, upload, uploadRow } from './fixture'
import { tile } from './photo-helpers'
import { CLIP, libavWorkers, PLAYER, playing, seekFrames } from './video-helpers'

// Uploading a video loads libav to make its pictures, but never the player itself.
const PLAYER_CHUNK = /^\/assets\/(own-player|video)-(?!frames-)[\w-]+\.js$/

// Through a copy, since a canvas that a worker draws has no context here.
const canvasPainted = (canvas: Locator) =>
  canvas.evaluate((element: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(element.width, element.height).getContext('2d')
    copy?.drawImage(element, 0, 0)
    return copy?.getImageData(0, 0, element.width, element.height).data.some(value => value !== 0) ?? false
  }).catch(() => false)

const ambientSwitch = async (player: Locator) => {
  await player.hover()
  await player.getByRole('button', { name: 'Settings' }).click()
  return player.getByRole('switch', { name: 'Ambient mode' })
}

const expectGlowOutsidePlayer = async (player: Locator, dialog: Locator) => {
  await expect(player.locator('video')).toHaveCount(1)
  await expect(player.locator('[data-ambient-glow][data-active="true"]')).toHaveCount(1)
  await expect(player.locator('[data-ambient-bars][data-active="true"]')).toHaveCount(1)
  await expect.poll(() => canvasPainted(player.locator('[data-ambient-glow] canvas')), { timeout: 10_000 }).toBe(true)
  await expect.poll(() => canvasPainted(player.locator('[data-ambient-bars] canvas')), { timeout: 10_000 }).toBe(true)

  const layout = await player.evaluate((root: HTMLElement) => {
    const glow = root.querySelector('[data-ambient-glow]')?.getBoundingClientRect()
    const box = root.getBoundingClientRect()
    const inner = root.firstElementChild as HTMLElement | null
    return {
      overflow: getComputedStyle(root).overflow,
      innerOverflow: inner ? getComputedStyle(inner).overflow : null,
      glowLeft: glow?.left ?? 0,
      glowRight: glow?.right ?? 0,
      glowTop: glow?.top ?? 0,
      boxLeft: box.left,
      boxRight: box.right,
      boxTop: box.top,
    }
  })
  expect(layout.overflow).toBe('visible')
  expect(layout.innerOverflow).toBe('visible')
  expect(layout.glowLeft).toBeLessThan(layout.boxLeft)
  expect(layout.glowRight).toBeGreaterThan(layout.boxRight)
  expect(layout.glowTop).toBeLessThan(layout.boxTop)

  const scroll = await dialog.evaluate((element: HTMLElement) => {
    element.scrollTo(50, 50)
    return {
      overflow: getComputedStyle(element).overflow,
      left: element.scrollLeft,
      top: element.scrollTop,
    }
  })
  expect(scroll).toEqual({ overflow: 'clip', left: 0, top: 0 })
}

const waitPlay = async (scope: Locator | Page) => {
  const video = scope.locator('[data-player] video')
  await playing(video)
  return video
}

test('a video plays with its subtitles in the player, fetched only when it opens, and a direct link autoplays it muted', async ({ browserName, page, context }) => {
  const requested: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (PLAYER.test(pathname)) requested.push(pathname)
  })
  await shell(page)
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done')
  expect(requested.filter(path => PLAYER_CHUNK.test(path))).toEqual([])

  await row(page, 'clip.mkv').dblclick()
  const player = page.getByRole('dialog', { name: 'clip.mkv' }).locator('[data-player]')
  const video = player.locator('video')
  await playing(video)
  expect(await video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(64)
  expect(await video.evaluate((element: HTMLVideoElement) => element.error)).toBeNull()
  expect(requested).toEqual(expect.arrayContaining(['/player/libav-worker.js', expect.stringMatching(PLAYER_CHUNK)]))
  await video.evaluate((element: HTMLVideoElement) => element.pause())
  // The worker starts independently of playback. In Firefox a copy during startup can block for ten seconds.
  // Wait for its surface before seeking so the seek also requests a redraw of the paused frame.
  const subtitles = player.locator('.subtitles canvas:not([data-pending])')
  await expect(subtitles).toBeVisible()
  await video.evaluate((element: HTMLVideoElement) => {
    element.currentTime = 1
  })
  await expect(video).toHaveJSProperty('seeking', false)
  await expect.poll(() => canvasPainted(subtitles), { message: 'the subtitle is painted on the paused frame', timeout: 10_000 }).toBe(true)

  // Any evaluate grants the page a user activation, so the direct link is opened and watched without one.
  await context.addInitScript(() => document.addEventListener('playing', event => {
    console.log(`playing muted=${(event.target as HTMLMediaElement).muted}`)
  }, true))
  const other = await context.newPage()
  const played = other.waitForEvent('console', { predicate: message => message.text().startsWith('playing'), timeout: 20_000 })
  await other.goto(page.url(), { timeout: 15_000 })
  const start = (await played).text()
  // WebKit on Linux lets some pages start with their sound.
  if (browserName !== 'webkit' || process.platform !== 'linux') expect(start).toBe('playing muted=true')
})

test('the arrows stay with the player when the button that was pressed in it goes away', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('a.mkv', CLIP), diskFile('b.mkv', CLIP)])
  await expect(uploadRow(page, 'b.mkv')).toContainText('Done', { timeout: 20_000 })
  await row(page, 'a.mkv').dblclick()
  const dialog = page.getByRole('dialog', { name: 'a.mkv' })
  const video = await waitPlay(dialog)
  await video.evaluate((element: HTMLVideoElement) => {
    element.pause()
    element.currentTime = 0.5
  })
  const time = () => video.evaluate((element: HTMLVideoElement) => element.currentTime)
  await expect.poll(time).toBeCloseTo(0.5, 1)

  // As with "Skip Opening": it had the focus, and leaves it to the page.
  await dialog.locator('[data-player]').getByRole('button', { name: 'Settings' }).evaluate((button: HTMLElement) => {
    button.focus()
    button.blur()
  })
  await page.keyboard.press('ArrowRight')
  await expect.poll(time).toBeGreaterThan(1.5)
  await expect(dialog).toBeVisible()
})

test('shared ambient mode renders outer glow and matte bars with a single worker, honors reduced motion, and persists', async ({ page, context }) => {
  const workers = libavWorkers(page)
  await shell(page)
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done', { timeout: 20_000 })
  await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()

  // The upload has a worker of its own, which makes the previews.
  await expect.poll(() => seekFrames(page, 'clip.mkv'), { timeout: 20_000 }).toBeGreaterThan(0)
  const beforeOpen = workers.count()
  await row(page, 'clip.mkv').dblclick()
  const dialog = page.getByRole('dialog', { name: 'clip.mkv' })
  await waitPlay(dialog)
  const player = dialog.locator('[data-player]')
  const playbackWorkers = workers.count() - beforeOpen
  expect(playbackWorkers).toBe(1)

  // Default state stays off until toggled on.
  await expect(player.locator('[data-ambient-glow]')).toHaveCount(0)
  await expect(player.locator('[data-ambient-bars]')).toHaveCount(0)

  const toggle = await ambientSwitch(player)
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(await page.evaluate(() => localStorage.getItem('drive:ambient-mode'))).toBe('1')

  await expectGlowOutsidePlayer(player, dialog)
  expect(workers.count() - beforeOpen).toBe(playbackWorkers)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(player.locator('[data-ambient-glow]')).toHaveAttribute('data-active', 'false')
  await expect(player.locator('[data-ambient-bars]')).toHaveAttribute('data-active', 'false')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expectGlowOutsidePlayer(player, dialog)

  // Once for the player's menu, which still takes the key for a moment after it has gone, and once for the viewer.
  await page.keyboard.press('Escape')
  await expect(toggle).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await expect(async () => {
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1_000 })
  }).toPass({ timeout: 10_000 })

  // Public single-file share page reuses the persisted setting without adding horizontal page overflow.
  await rowMenu(page, 'clip.mkv', 'Share')
  const shareDialog = page.getByRole('dialog', { name: 'Share' })
  await shareDialog.getByRole('button', { name: 'Create link' }).click()
  const link = await shareDialog.getByRole('textbox', { name: 'Link' }).inputValue()
  await page.keyboard.press('Escape')

  const sharePage = await context.newPage()
  await sharePage.setViewportSize({ width: 390, height: 800 })
  await sharePage.goto(link, { timeout: 15_000 })
  await waitPlay(sharePage)
  const sharePlayer = sharePage.locator('[data-player]')
  await expect(sharePlayer.locator('[data-ambient-glow][data-active="true"]')).toHaveCount(1)
  await expect(sharePlayer.locator('[data-ambient-bars][data-active="true"]')).toHaveCount(1)
  // The box around the preview, which cuts off everything else.
  expect(await sharePlayer.evaluate(element => getComputedStyle(element.parentElement?.parentElement as HTMLElement).overflow)).toBe('visible')
  const shareScrollOk = await sharePage.evaluate(() => {
    const scrollBox = document.querySelector('#drive-root > div')
    return Boolean(scrollBox && scrollBox.scrollWidth <= scrollBox.clientWidth && document.documentElement.scrollWidth <= window.innerWidth)
  })
  expect(shareScrollOk).toBe(true)
  await sharePage.close()

  // Photos dark viewer also preserves the setting and keeps glow unclipped inside the dark dialog.
  await shell(page, '/photos')
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done', { timeout: 20_000 })
  await tile(page, 'clip.mkv').click()
  const photosDialog = page.getByRole('dialog', { name: 'clip.mkv' })
  await waitPlay(photosDialog)
  const photosPlayer = photosDialog.locator('[data-player]')
  await expectGlowOutsidePlayer(photosPlayer, photosDialog)

  const photosToggle = await ambientSwitch(photosPlayer)
  await expect(photosToggle).toHaveAttribute('aria-checked', 'true')
  await photosToggle.click()
  await expect(photosToggle).toHaveAttribute('aria-checked', 'false')
  expect(await page.evaluate(() => localStorage.getItem('drive:ambient-mode'))).toBeNull()
  await expect(photosPlayer.locator('[data-ambient-glow]')).toHaveAttribute('data-active', 'false')
  await expect(photosPlayer.locator('[data-ambient-bars]')).toHaveAttribute('data-active', 'false')
})
