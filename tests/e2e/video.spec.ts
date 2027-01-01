// A video plays in the hosted media player, loaded lazily without bundled player assets, and runs under the built policy.
import type { Locator } from '@playwright/test'

import { diskFile, expect, row, shell, test, upload, uploadRow } from './fixture'
import { allowPlayer, CLIP, PLAYER, playing } from './video-helpers'

// Uploading a video loads libav to make its pictures, but never the player wrapper chunk itself.
const PLAYER_CHUNK = /^\/assets\/own-player-[\w-]+\.js$/
const BUNDLED_ASSETS = /jassub|noto-sans-jp/i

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

const expectGlowActive = async (player: Locator) => {
  await expect(player.locator('video')).toHaveCount(1)
  await expect(player.locator('[data-ambient-glow][data-active="true"]')).toHaveCount(1)
  await expect(player.locator('[data-ambient-bars][data-active="true"]')).toHaveCount(1)
  await expect.poll(() => canvasPainted(player.locator('[data-ambient-glow] canvas')), { timeout: 10_000 }).toBe(true)
  await expect.poll(() => canvasPainted(player.locator('[data-ambient-bars] canvas')), { timeout: 10_000 }).toBe(true)
}

test('a video plays with its subtitles in the hosted player, fetched only when it opens, and a direct link autoplays', async ({ browserName, page, context }) => {
  await allowPlayer(context)
  const requested: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin === new URL(page.url()).origin && PLAYER.test(url.pathname)) requested.push(url.pathname)
  })
  await shell(page)
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done')
  expect(requested.filter(path => PLAYER_CHUNK.test(path))).toEqual([])
  expect(requested.filter(path => BUNDLED_ASSETS.test(path))).toEqual([])

  await row(page, 'clip.mkv').dblclick()
  const player = page.getByRole('dialog', { name: 'clip.mkv' }).frameLocator('iframe').locator('body')
  const video = player.locator('video')
  await playing(video)
  expect(await video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(64)
  expect(await video.evaluate((element: HTMLVideoElement) => element.error)).toBeNull()
  expect(requested).toEqual(expect.arrayContaining(['/player/libav-worker.js', expect.stringMatching(PLAYER_CHUNK)]))
  expect(requested.filter(path => BUNDLED_ASSETS.test(path))).toEqual([])
  await video.evaluate((element: HTMLVideoElement) => element.pause())
  // The worker starts independently of playback. Wait for its surface before seeking so the seek redraws the paused frame.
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
  // The hosted player tries to play and mutes only on NotAllowedError; Firefox and WebKit allow silent clips unmuted.
  expect(start).toMatch(/^playing muted=(true|false)$/)
  if (browserName === 'chromium') expect(start).toBe('playing muted=true')
})

test('the arrows stay with the hosted player when the button that was pressed in it goes away', async ({ page, context }) => {
  await allowPlayer(context)
  await shell(page)
  await upload(page, [diskFile('a.mkv', CLIP), diskFile('b.mkv', CLIP)])
  await expect(uploadRow(page, 'b.mkv')).toContainText('Done', { timeout: 20_000 })
  await row(page, 'a.mkv').dblclick()
  const dialog = page.getByRole('dialog', { name: 'a.mkv' })
  const player = dialog.frameLocator('iframe').locator('body')
  const video = player.locator('video')
  await playing(video)
  await video.evaluate((element: HTMLVideoElement) => {
    element.pause()
    element.currentTime = 0.5
  })
  const time = () => video.evaluate((element: HTMLVideoElement) => element.currentTime)
  await expect.poll(time).toBeCloseTo(0.5, 1)

  // As with "Skip Opening": it had the focus, and leaves it to the page.
  await player.getByRole('button', { name: 'Settings' }).evaluate((button: HTMLElement) => {
    button.focus()
    button.blur()
  })
  await page.keyboard.press('ArrowRight')
  await expect.poll(time).toBeGreaterThan(1.5)
  await expect(dialog).toBeVisible()
})

test('ambient mode renders inside the hosted player and honors reduced motion', async ({ page, context }) => {
  await allowPlayer(context)
  await shell(page)
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done', { timeout: 20_000 })
  await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()

  await row(page, 'clip.mkv').dblclick()
  const dialog = page.getByRole('dialog', { name: 'clip.mkv' })
  const player = dialog.frameLocator('iframe').locator('body')
  await playing(player.locator('video'))

  await expect(player.locator('[data-ambient-glow]')).toHaveCount(0)
  await expect(player.locator('[data-ambient-bars]')).toHaveCount(0)

  const toggle = await ambientSwitch(player)
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expectGlowActive(player)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(player.locator('[data-ambient-glow]')).toHaveAttribute('data-active', 'false')
  await expect(player.locator('[data-ambient-bars]')).toHaveAttribute('data-active', 'false')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expectGlowActive(player)
})
