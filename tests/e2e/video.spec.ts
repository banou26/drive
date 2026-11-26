// A video plays in the media player, which is fetched only once a video is opened and runs under the built policy.
import { readFileSync } from 'node:fs'

import { diskFile, expect, row, shell, test, upload, uploadRow } from './fixture'

// H.264 in Matroska, 64x64, 2 s at 10 fps with no B-frames, which libav remuxes without a timestamp warning.
const CLIP = readFileSync(new URL('./media/clip.mkv', import.meta.url))

const PLAYER = /^\/(assets\/(video|worker|jassub-worker(-modern)?|default|noto-sans-jp)-[\w-]+\.\w+|player\/.*)$/

test('a video plays in the player, fetched only when the video opens, and a direct link autoplays it muted', async ({ page, context }) => {
  const requested: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (PLAYER.test(pathname)) requested.push(pathname)
  })
  await shell(page)
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done')
  expect(requested).toEqual([])

  await row(page, 'clip.mkv').dblclick()
  const video = page.getByRole('dialog', { name: 'clip.mkv' }).locator('[data-player] video')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.2)
  expect(await video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(64)
  expect(await video.evaluate((element: HTMLVideoElement) => element.error)).toBeNull()
  expect(requested).toEqual(expect.arrayContaining(['/player/libav-worker.js', expect.stringMatching(/^\/assets\/video-/)]))

  // Any evaluate grants the page a user activation, so the direct link is opened and watched without one.
  await context.addInitScript(() => document.addEventListener('playing', event => {
    console.log(`playing muted=${(event.target as HTMLMediaElement).muted}`)
  }, true))
  const other = await context.newPage()
  const played = other.waitForEvent('console', { predicate: message => message.text().startsWith('playing'), timeout: 20_000 })
  await other.goto(page.url(), { timeout: 15_000 })
  expect((await played).text()).toBe('playing muted=true')
})
